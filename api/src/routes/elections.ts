import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query } from "../db/pool.js";
import { authenticate, requireRole, requireUser } from "../auth/authenticate.js";
import { canAccessRegion, visibleRegionIds } from "../regions/scope.js";
import { recordAudit } from "../audit.js";

const ELECTION_STATUSES = ["draft", "nominations", "frozen", "open", "tallying", "published"] as const;

// Status only moves forward through the lifecycle; a published election is terminal.
const NEXT_STATUSES: Record<(typeof ELECTION_STATUSES)[number], string[]> = {
  draft: ["nominations"],
  nominations: ["frozen"],
  frozen: ["open"],
  open: ["tallying"],
  tallying: ["published"],
  published: [],
};

const createElectionBody = z.object({
  name: z.string().min(1).max(200),
  electionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const statusBody = z.object({ status: z.enum(ELECTION_STATUSES) });

const createContestBody = z.object({
  electionId: z.string().uuid(),
  regionId: z.string().uuid(),
  position: z.string().min(1).max(120),
});

interface ElectionRow {
  id: string;
  name: string;
  election_date: string;
  status: string;
}

interface ContestRow {
  id: string;
  election_id: string;
  region_id: string;
  position: string;
  region_code: string;
  region_name: string;
  candidate_count: number;
}

export async function electionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/elections", { preHandler: authenticate }, async () =>
    query<ElectionRow>(
      "SELECT id, name, election_date, status FROM elections ORDER BY election_date DESC",
    ),
  );

  app.post("/elections", { preHandler: requireRole("super_admin") }, async (request, reply) => {
    const parsed = createElectionBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
    }
    const rows = await query<ElectionRow>(
      `INSERT INTO elections (name, election_date) VALUES ($1, $2)
       RETURNING id, name, election_date, status`,
      [parsed.data.name, parsed.data.electionDate],
    );
    const election = rows[0];
    if (!election) {
      return reply.code(500).send({ error: "insert_failed" });
    }
    await recordAudit({
      actorId: requireUser(request).id,
      action: "election.create",
      entity: "election",
      entityId: election.id,
      after: election,
      ip: request.ip,
    });
    return reply.code(201).send(election);
  });

  app.post(
    "/elections/:id/status",
    { preHandler: requireRole("super_admin") },
    async (request, reply) => {
      const parsed = statusBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
      }
      const { id } = request.params as { id: string };
      const current = (
        await query<ElectionRow>(
          "SELECT id, name, election_date, status FROM elections WHERE id = $1",
          [id],
        )
      )[0];
      if (!current) {
        return reply.code(404).send({ error: "not_found" });
      }
      const allowedNext = NEXT_STATUSES[current.status as (typeof ELECTION_STATUSES)[number]] ?? [];
      if (!allowedNext.includes(parsed.data.status)) {
        return reply
          .code(409)
          .send({ error: "invalid_transition", from: current.status, allowed: allowedNext });
      }
      const updated = (
        await query<ElectionRow>(
          `UPDATE elections SET status = $2::election_status WHERE id = $1
           RETURNING id, name, election_date, status`,
          [id, parsed.data.status],
        )
      )[0]!;
      await recordAudit({
        actorId: requireUser(request).id,
        action: "election.status",
        entity: "election",
        entityId: id,
        before: current,
        after: updated,
        ip: request.ip,
      });
      return updated;
    },
  );

  app.get("/contests", { preHandler: authenticate }, async (request) => {
    const allowed = await visibleRegionIds(requireUser(request));
    const scoped = allowed !== null;
    if (scoped && allowed.length === 0) {
      return [];
    }
    const { electionId } = request.query as { electionId?: string };
    return query<ContestRow>(
      `SELECT c.id, c.election_id, c.region_id, c.position, r.code AS region_code,
              r.name AS region_name,
              count(cand.id) FILTER (WHERE cand.nomination_status = 'approved')::int AS candidate_count
         FROM contests c
         JOIN regions r ON r.id = c.region_id
         LEFT JOIN candidates cand ON cand.contest_id = c.id
        WHERE ($1::boolean IS FALSE OR c.region_id = ANY($2::uuid[]))
          AND ($3::uuid IS NULL OR c.election_id = $3::uuid)
        GROUP BY c.id, r.code, r.name
        ORDER BY r.code, c.position`,
      [scoped, scoped ? allowed : [], electionId ?? null],
    );
  });

  app.post("/contests", { preHandler: requireRole("super_admin") }, async (request, reply) => {
    const parsed = createContestBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
    }
    const user = requireUser(request);
    const { electionId, regionId, position } = parsed.data;
    if (!(await canAccessRegion(user, regionId))) {
      return reply.code(403).send({ error: "region_out_of_scope" });
    }
    const election = (
      await query<{ status: string }>("SELECT status FROM elections WHERE id = $1", [electionId])
    )[0];
    if (!election) {
      return reply.code(404).send({ error: "election_not_found" });
    }
    // Once nominations close the ballot structure is fixed.
    if (!["draft", "nominations"].includes(election.status)) {
      return reply.code(409).send({ error: "election_not_editable", status: election.status });
    }
    const duplicate = await query<{ id: string }>(
      "SELECT id FROM contests WHERE election_id = $1 AND region_id = $2 AND position = $3",
      [electionId, regionId, position],
    );
    if (duplicate.length > 0) {
      return reply.code(409).send({ error: "contest_exists" });
    }
    const rows = await query<{ id: string; election_id: string; region_id: string; position: string }>(
      `INSERT INTO contests (election_id, region_id, position) VALUES ($1, $2, $3)
       RETURNING id, election_id, region_id, position`,
      [electionId, regionId, position],
    );
    const contest = rows[0];
    if (!contest) {
      return reply.code(500).send({ error: "insert_failed" });
    }
    await recordAudit({
      actorId: user.id,
      action: "contest.create",
      entity: "contest",
      entityId: contest.id,
      after: contest,
      ip: request.ip,
    });
    return reply.code(201).send(contest);
  });
}
