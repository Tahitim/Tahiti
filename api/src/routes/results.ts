import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, withTransaction } from "../db/pool.js";
import { requireRole, requireUser, authenticate } from "../auth/authenticate.js";
import { canAccessRegion, visibleRegionIds } from "../regions/scope.js";
import { recordAudit } from "../audit.js";

const submitBody = z.object({
  contestId: z.string().uuid(),
  pollingStationId: z.string().uuid(),
  registered: z.number().int().min(0),
  castTotal: z.number().int().min(0),
  rejected: z.number().int().min(0),
  votes: z
    .array(z.object({ ballotOptionId: z.string().uuid(), votes: z.number().int().min(0) }))
    .min(1),
  supersedesId: z.string().uuid().optional(),
  reason: z.string().max(500).optional(),
});

const verifyBody = z.object({
  decision: z.enum(["verified", "rejected"]),
  reason: z.string().max(500).optional(),
});

interface ResultRow {
  id: string;
  contest_id: string;
  polling_station_id: string;
  supersedes_id: string | null;
  status: string;
  registered: number;
  cast_total: number;
  rejected: number;
  submitted_by: string | null;
  submitted_at: string | null;
  verified_by: string | null;
  verified_at: string | null;
}

/** True when `regionId` is the station's own region or one of its ancestors. */
async function contestCoversStation(regionId: string, stationRegionId: string): Promise<boolean> {
  const rows = await query<{ id: string }>(
    `WITH RECURSIVE ancestors AS (
       SELECT id, parent_id FROM regions WHERE id = $1
       UNION ALL
       SELECT r.id, r.parent_id FROM regions r JOIN ancestors a ON r.id = a.parent_id
     )
     SELECT id FROM ancestors WHERE id = $2`,
    [stationRegionId, regionId],
  );
  return rows.length > 0;
}

export async function resultRoutes(app: FastifyInstance): Promise<void> {
  app.get("/results", { preHandler: authenticate }, async (request) => {
    const allowed = await visibleRegionIds(requireUser(request));
    const scoped = allowed !== null;
    if (scoped && allowed.length === 0) {
      return [];
    }
    const { contestId } = request.query as { contestId?: string };
    return query(
      `SELECT sr.id, sr.contest_id, sr.polling_station_id, sr.supersedes_id, sr.status,
              sr.registered, sr.cast_total, sr.rejected, sr.submitted_at, sr.verified_at,
              ps.code AS station_code, ps.name AS station_name,
              superseded.id IS NOT NULL AS is_superseded,
              coalesce(
                jsonb_agg(jsonb_build_object('candidate', cand.full_name, 'votes', srv.votes)
                          ORDER BY bo.ordinal) FILTER (WHERE srv.ballot_option_id IS NOT NULL),
                '[]'::jsonb) AS votes
         FROM station_results sr
         JOIN polling_stations ps ON ps.id = sr.polling_station_id
         LEFT JOIN station_results superseded ON superseded.supersedes_id = sr.id
         LEFT JOIN station_result_votes srv ON srv.station_result_id = sr.id
         LEFT JOIN ballot_options bo ON bo.id = srv.ballot_option_id
         LEFT JOIN candidates cand ON cand.id = bo.candidate_id
        WHERE ($1::boolean IS FALSE OR ps.region_id = ANY($2::uuid[]))
          AND ($3::uuid IS NULL OR sr.contest_id = $3::uuid)
        GROUP BY sr.id, ps.code, ps.name, superseded.id
        ORDER BY ps.code, sr.submitted_at`,
      [scoped, scoped ? allowed : [], contestId ?? null],
    );
  });

  app.post(
    "/results",
    { preHandler: requireRole("super_admin", "regional_officer", "presiding_officer") },
    async (request, reply) => {
      const parsed = submitBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
      }
      const user = requireUser(request);
      const body = parsed.data;

      if (body.castTotal > body.registered) {
        return reply.code(400).send({ error: "turnout_exceeds_register" });
      }
      const voteTotal = body.votes.reduce((sum, entry) => sum + entry.votes, 0);
      if (voteTotal + body.rejected !== body.castTotal) {
        return reply
          .code(400)
          .send({ error: "totals_do_not_balance", voteTotal, rejected: body.rejected });
      }

      const station = (
        await query<{ region_id: string; code: string }>(
          "SELECT region_id, code FROM polling_stations WHERE id = $1",
          [body.pollingStationId],
        )
      )[0];
      if (!station) {
        return reply.code(404).send({ error: "station_not_found" });
      }
      if (!(await canAccessRegion(user, station.region_id))) {
        return reply.code(403).send({ error: "region_out_of_scope" });
      }

      const contest = (
        await query<{ region_id: string; status: string }>(
          `SELECT c.region_id, e.status FROM contests c JOIN elections e ON e.id = c.election_id
            WHERE c.id = $1`,
          [body.contestId],
        )
      )[0];
      if (!contest) {
        return reply.code(404).send({ error: "contest_not_found" });
      }
      if (!(await contestCoversStation(contest.region_id, station.region_id))) {
        return reply.code(400).send({ error: "contest_not_on_station_ballot" });
      }
      if (!["open", "tallying"].includes(contest.status)) {
        return reply.code(409).send({ error: "election_not_accepting_results", status: contest.status });
      }

      // Every approved option must be reported exactly once — a partial form would silently
      // under-count a candidate.
      const options = await query<{ id: string }>(
        "SELECT id FROM ballot_options WHERE contest_id = $1",
        [body.contestId],
      );
      const optionIds = new Set(options.map((option) => option.id));
      const reported = new Set(body.votes.map((entry) => entry.ballotOptionId));
      if (
        optionIds.size !== reported.size ||
        [...reported].some((optionId) => !optionIds.has(optionId))
      ) {
        return reply.code(400).send({
          error: "ballot_options_mismatch",
          expected: [...optionIds],
        });
      }

      // The current figure for a station is the row nothing has superseded, so a correction
      // must supersede the newest row rather than the original submission.
      const live = (
        await query<ResultRow>(
          `SELECT sr.id, sr.status FROM station_results sr
            WHERE sr.contest_id = $1 AND sr.polling_station_id = $2
              AND sr.status <> 'rejected'
              AND NOT EXISTS (
                SELECT 1 FROM station_results newer
                 WHERE newer.supersedes_id = sr.id AND newer.status <> 'rejected'
              )`,
          [body.contestId, body.pollingStationId],
        )
      )[0];
      if (body.supersedesId) {
        if (!live || live.id !== body.supersedesId) {
          return reply.code(409).send({ error: "supersedes_not_current", currentId: live?.id ?? null });
        }
      } else if (live) {
        return reply.code(409).send({ error: "result_exists", currentId: live.id });
      }

      const created = await withTransaction(async (client) => {
        const rows = await client.query<ResultRow>(
          `INSERT INTO station_results (contest_id, polling_station_id, supersedes_id, status,
                                        registered, cast_total, rejected, submitted_by, submitted_at)
           VALUES ($1, $2, $3, 'submitted', $4, $5, $6, $7, now())
           RETURNING id, contest_id, polling_station_id, supersedes_id, status, registered,
                     cast_total, rejected, submitted_by, submitted_at, verified_by, verified_at`,
          [
            body.contestId,
            body.pollingStationId,
            body.supersedesId ?? null,
            body.registered,
            body.castTotal,
            body.rejected,
            user.id,
          ],
        );
        const result = rows.rows[0]!;
        for (const entry of body.votes) {
          await client.query(
            "INSERT INTO station_result_votes (station_result_id, ballot_option_id, votes) VALUES ($1, $2, $3)",
            [result.id, entry.ballotOptionId, entry.votes],
          );
        }
        return result;
      });

      await recordAudit({
        actorId: user.id,
        action: body.supersedesId ? "result.correct" : "result.submit",
        entity: "station_result",
        entityId: created.id,
        after: { ...created, votes: body.votes, reason: body.reason ?? null },
        ip: request.ip,
      });
      return reply.code(201).send(created);
    },
  );

  app.post(
    "/results/:id/verify",
    { preHandler: requireRole("super_admin", "regional_officer") },
    async (request, reply) => {
      const parsed = verifyBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
      }
      const user = requireUser(request);
      const { id } = request.params as { id: string };
      const result = (
        await query<ResultRow & { region_id: string }>(
          `SELECT sr.id, sr.contest_id, sr.polling_station_id, sr.supersedes_id, sr.status,
                  sr.registered, sr.cast_total, sr.rejected, sr.submitted_by, sr.submitted_at,
                  sr.verified_by, sr.verified_at, ps.region_id
             FROM station_results sr JOIN polling_stations ps ON ps.id = sr.polling_station_id
            WHERE sr.id = $1`,
          [id],
        )
      )[0];
      if (!result) {
        return reply.code(404).send({ error: "not_found" });
      }
      if (!(await canAccessRegion(user, result.region_id))) {
        return reply.code(403).send({ error: "region_out_of_scope" });
      }
      if (result.status !== "submitted") {
        return reply.code(409).send({ error: "not_pending_verification", status: result.status });
      }
      // Four-eyes: the officer who filed a result cannot be the one who verifies it.
      if (result.submitted_by === user.id) {
        return reply.code(403).send({ error: "self_verification_forbidden" });
      }

      const updated = (
        await query<ResultRow>(
          `UPDATE station_results
              SET status = $2::result_status, verified_by = $3, verified_at = now()
            WHERE id = $1
            RETURNING id, contest_id, polling_station_id, supersedes_id, status, registered,
                      cast_total, rejected, submitted_by, submitted_at, verified_by, verified_at`,
          [id, parsed.data.decision, user.id],
        )
      )[0]!;

      await recordAudit({
        actorId: user.id,
        action: `result.${parsed.data.decision}`,
        entity: "station_result",
        entityId: id,
        before: result,
        after: { ...updated, reason: parsed.data.reason ?? null },
        ip: request.ip,
      });
      return updated;
    },
  );
}
