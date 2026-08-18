import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, withTransaction } from "../db/pool.js";
import { authenticate, requireRole, requireUser } from "../auth/authenticate.js";
import { canAccessRegion, visibleRegionIds } from "../regions/scope.js";
import { hashNationalId } from "../voters/nationalId.js";
import { parseVoterCsv } from "../voters/csv.js";
import { recordAudit } from "../audit.js";

const importBody = z.object({
  sourceName: z.string().min(1).max(200),
  csv: z.string().min(1),
});

interface VoterSummaryRow {
  polling_station_id: string | null;
  station_code: string | null;
  region_id: string;
  total: number;
  active: number;
  pending: number;
}

export async function voterRoutes(app: FastifyInstance): Promise<void> {
  // Aggregates only: the register is never exposed row-by-row over the API, and the
  // national id hash is never returned at all.
  app.get("/voters/summary", { preHandler: authenticate }, async (request) => {
    const allowed = await visibleRegionIds(requireUser(request));
    const scoped = allowed !== null;
    if (scoped && allowed.length === 0) {
      return [];
    }
    return query<VoterSummaryRow>(
      `SELECT v.polling_station_id,
              ps.code AS station_code,
              v.region_id,
              count(*)::int AS total,
              count(*) FILTER (WHERE v.status = 'active')::int AS active,
              count(*) FILTER (WHERE v.status = 'pending')::int AS pending
         FROM voters v
         LEFT JOIN polling_stations ps ON ps.id = v.polling_station_id
        WHERE $1::boolean IS FALSE OR v.region_id = ANY($2::uuid[])
        GROUP BY v.polling_station_id, ps.code, v.region_id
        ORDER BY ps.code NULLS LAST`,
      [scoped, scoped ? allowed : []],
    );
  });

  app.get("/voters/imports", { preHandler: authenticate }, async (request) => {
    const allowed = await visibleRegionIds(requireUser(request));
    const scoped = allowed !== null;
    if (scoped && allowed.length === 0) {
      return [];
    }
    return query(
      `SELECT id, region_id, source_name, row_count, inserted_count, duplicate_count,
              invalid_count, created_at
         FROM voter_imports
        WHERE $1::boolean IS FALSE OR region_id = ANY($2::uuid[])
        ORDER BY created_at DESC LIMIT 100`,
      [scoped, scoped ? allowed : []],
    );
  });

  app.post(
    "/voters/import",
    { preHandler: requireRole("super_admin", "regional_officer") },
    async (request, reply) => {
      const parsedBody = importBody.safeParse(request.body);
      if (!parsedBody.success) {
        return reply
          .code(400)
          .send({ error: "invalid_body", details: parsedBody.error.flatten() });
      }
      const user = requireUser(request);
      const { sourceName, csv } = parsedBody.data;
      const parsed = parseVoterCsv(csv);
      if (parsed.rows.length === 0) {
        return reply.code(400).send({ error: "no_valid_rows", invalid: parsed.invalid });
      }

      const stationCodes = [...new Set(parsed.rows.map((row) => row.stationCode))];
      const stations = await query<{ id: string; code: string; region_id: string }>(
        "SELECT id, code, region_id FROM polling_stations WHERE code = ANY($1::text[])",
        [stationCodes],
      );
      const byCode = new Map(stations.map((station) => [station.code, station]));
      const unknown = stationCodes.filter((code) => !byCode.has(code));
      if (unknown.length > 0) {
        return reply.code(400).send({ error: "unknown_station_codes", codes: unknown });
      }
      for (const station of stations) {
        if (!(await canAccessRegion(user, station.region_id))) {
          return reply.code(403).send({ error: "region_out_of_scope", stationCode: station.code });
        }
      }

      const counts = await withTransaction(async (client) => {
        let inserted = 0;
        let duplicate = 0;
        for (const row of parsed.rows) {
          const station = byCode.get(row.stationCode)!;
          // ON CONFLICT on the hash is the de-duplication: the same national id can only
          // be registered once nationally, even across separate uploads.
          const result = await client.query(
            `INSERT INTO voters (national_id_hash, full_name, date_of_birth, region_id,
                                 polling_station_id, status)
             VALUES ($1, $2, $3, $4, $5, 'active')
             ON CONFLICT (national_id_hash) DO NOTHING`,
            [
              hashNationalId(row.nationalId),
              row.fullName,
              row.dateOfBirth,
              station.region_id,
              station.id,
            ],
          );
          if (result.rowCount === 1) {
            inserted += 1;
          } else {
            duplicate += 1;
          }
        }

        const regionId = stations[0]!.region_id;
        const importRows = await client.query<{ id: string }>(
          `INSERT INTO voter_imports (region_id, imported_by, source_name, row_count,
                                      inserted_count, duplicate_count, invalid_count)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [
            regionId,
            user.id,
            sourceName,
            parsed.rows.length + parsed.invalid.length,
            inserted,
            duplicate,
            parsed.invalid.length,
          ],
        );
        return { importId: importRows.rows[0]!.id, inserted, duplicate };
      });

      await recordAudit({
        actorId: user.id,
        action: "voter.import",
        entity: "voter_import",
        entityId: counts.importId,
        // Deliberately records only counts and provenance, never voter identifiers.
        after: {
          sourceName,
          inserted: counts.inserted,
          duplicate: counts.duplicate,
          invalid: parsed.invalid.length,
        },
        ip: request.ip,
      });

      return reply.code(201).send({
        importId: counts.importId,
        inserted: counts.inserted,
        duplicate: counts.duplicate,
        invalid: parsed.invalid,
      });
    },
  );
}
