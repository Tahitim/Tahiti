import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query } from "../db/pool.js";
import { authenticate, requireRole, requireUser } from "../auth/authenticate.js";
import { canAccessRegion, visibleRegionIds } from "../regions/scope.js";
import { recordAudit } from "../audit.js";

const createBody = z.object({
  regionId: z.string().uuid(),
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(200),
  registeredVoterCount: z.number().int().min(0).default(0),
});

interface StationRow {
  id: string;
  region_id: string;
  code: string;
  name: string;
  registered_voter_count: number;
}

export async function pollingStationRoutes(app: FastifyInstance): Promise<void> {
  app.get("/polling-stations", { preHandler: authenticate }, async (request) => {
    const user = requireUser(request);
    const allowed = await visibleRegionIds(user);
    if (allowed === null) {
      return query<StationRow>(
        `SELECT id, region_id, code, name, registered_voter_count
           FROM polling_stations ORDER BY code`,
      );
    }
    if (allowed.length === 0) {
      return [];
    }
    return query<StationRow>(
      `SELECT id, region_id, code, name, registered_voter_count
         FROM polling_stations WHERE region_id = ANY($1::uuid[]) ORDER BY code`,
      [allowed],
    );
  });

  app.post(
    "/polling-stations",
    { preHandler: requireRole("super_admin", "regional_officer") },
    async (request, reply) => {
      const parsed = createBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
      }
      const user = requireUser(request);
      const { regionId, code, name, registeredVoterCount } = parsed.data;
      if (!(await canAccessRegion(user, regionId))) {
        return reply.code(403).send({ error: "region_out_of_scope" });
      }

      const existing = await query<{ id: string }>(
        "SELECT id FROM polling_stations WHERE code = $1",
        [code],
      );
      if (existing.length > 0) {
        return reply.code(409).send({ error: "code_taken" });
      }

      const rows = await query<StationRow>(
        `INSERT INTO polling_stations (region_id, code, name, registered_voter_count)
         VALUES ($1, $2, $3, $4)
         RETURNING id, region_id, code, name, registered_voter_count`,
        [regionId, code, name, registeredVoterCount],
      );
      const station = rows[0];
      if (!station) {
        return reply.code(500).send({ error: "insert_failed" });
      }
      await recordAudit({
        actorId: user.id,
        action: "polling_station.create",
        entity: "polling_station",
        entityId: station.id,
        after: station,
        ip: request.ip,
      });
      return reply.code(201).send(station);
    },
  );
}
