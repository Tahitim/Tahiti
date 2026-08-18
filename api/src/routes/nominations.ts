import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query, withTransaction } from "../db/pool.js";
import { authenticate, requireRole, requireUser } from "../auth/authenticate.js";
import { canAccessRegion, visibleRegionIds } from "../regions/scope.js";
import { recordAudit } from "../audit.js";

const createPartyBody = z.object({
  name: z.string().min(1).max(200),
  symbolUrl: z.string().url().optional(),
});

const nominateBody = z.object({
  contestId: z.string().uuid(),
  partyId: z.string().uuid().nullable().optional(),
  fullName: z.string().min(1).max(200),
});

const decisionBody = z.object({
  decision: z.enum(["approved", "rejected", "withdrawn"]),
  reason: z.string().max(500).optional(),
});

interface CandidateRow {
  id: string;
  contest_id: string;
  party_id: string | null;
  full_name: string;
  nomination_status: string;
}

interface CandidateListRow extends CandidateRow {
  party_name: string | null;
  position: string;
  region_code: string;
  ordinal: number | null;
  ballot_option_id: string | null;
}

export async function nominationRoutes(app: FastifyInstance): Promise<void> {
  app.get("/parties", { preHandler: authenticate }, async () =>
    query("SELECT id, name, symbol_url FROM parties ORDER BY name"),
  );

  app.post("/parties", { preHandler: requireRole("super_admin") }, async (request, reply) => {
    const parsed = createPartyBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
    }
    const existing = await query<{ id: string }>("SELECT id FROM parties WHERE name = $1", [
      parsed.data.name,
    ]);
    if (existing.length > 0) {
      return reply.code(409).send({ error: "name_taken" });
    }
    const rows = await query<{ id: string; name: string; symbol_url: string | null }>(
      "INSERT INTO parties (name, symbol_url) VALUES ($1, $2) RETURNING id, name, symbol_url",
      [parsed.data.name, parsed.data.symbolUrl ?? null],
    );
    const party = rows[0]!;
    await recordAudit({
      actorId: requireUser(request).id,
      action: "party.create",
      entity: "party",
      entityId: party.id,
      after: party,
      ip: request.ip,
    });
    return reply.code(201).send(party);
  });

  app.get("/candidates", { preHandler: authenticate }, async (request) => {
    const allowed = await visibleRegionIds(requireUser(request));
    const scoped = allowed !== null;
    if (scoped && allowed.length === 0) {
      return [];
    }
    const { contestId } = request.query as { contestId?: string };
    return query<CandidateListRow>(
      `SELECT cand.id, cand.contest_id, cand.party_id, cand.full_name, cand.nomination_status,
              p.name AS party_name, c.position, r.code AS region_code, bo.ordinal,
              bo.id AS ballot_option_id
         FROM candidates cand
         JOIN contests c ON c.id = cand.contest_id
         JOIN regions r ON r.id = c.region_id
         LEFT JOIN parties p ON p.id = cand.party_id
         LEFT JOIN ballot_options bo ON bo.candidate_id = cand.id
        WHERE ($1::boolean IS FALSE OR c.region_id = ANY($2::uuid[]))
          AND ($3::uuid IS NULL OR cand.contest_id = $3::uuid)
        ORDER BY r.code, c.position, bo.ordinal NULLS LAST, cand.full_name`,
      [scoped, scoped ? allowed : [], contestId ?? null],
    );
  });

  app.post(
    "/candidates",
    { preHandler: requireRole("super_admin", "regional_officer", "party_agent") },
    async (request, reply) => {
      const parsed = nominateBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
      }
      const user = requireUser(request);
      const { contestId, partyId, fullName } = parsed.data;
      const contest = (
        await query<{ region_id: string; status: string }>(
          `SELECT c.region_id, e.status FROM contests c
             JOIN elections e ON e.id = c.election_id WHERE c.id = $1`,
          [contestId],
        )
      )[0];
      if (!contest) {
        return reply.code(404).send({ error: "contest_not_found" });
      }
      if (!(await canAccessRegion(user, contest.region_id))) {
        return reply.code(403).send({ error: "region_out_of_scope" });
      }
      if (contest.status !== "nominations") {
        return reply
          .code(409)
          .send({ error: "nominations_closed", electionStatus: contest.status });
      }
      // A party may field only one candidate per contest.
      if (partyId) {
        const clash = await query<{ id: string }>(
          `SELECT id FROM candidates
            WHERE contest_id = $1 AND party_id = $2 AND nomination_status IN ('pending', 'approved')`,
          [contestId, partyId],
        );
        if (clash.length > 0) {
          return reply.code(409).send({ error: "party_already_nominated" });
        }
      }

      const rows = await query<CandidateRow>(
        `INSERT INTO candidates (contest_id, party_id, full_name) VALUES ($1, $2, $3)
         RETURNING id, contest_id, party_id, full_name, nomination_status`,
        [contestId, partyId ?? null, fullName],
      );
      const candidate = rows[0]!;
      await recordAudit({
        actorId: user.id,
        action: "candidate.nominate",
        entity: "candidate",
        entityId: candidate.id,
        after: candidate,
        ip: request.ip,
      });
      return reply.code(201).send(candidate);
    },
  );

  app.post(
    "/candidates/:id/decision",
    { preHandler: requireRole("super_admin", "regional_officer") },
    async (request, reply) => {
      const parsed = decisionBody.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
      }
      const user = requireUser(request);
      const { id } = request.params as { id: string };
      const candidate = (
        await query<CandidateRow & { region_id: string }>(
          `SELECT cand.id, cand.contest_id, cand.party_id, cand.full_name, cand.nomination_status,
                  c.region_id
             FROM candidates cand JOIN contests c ON c.id = cand.contest_id
            WHERE cand.id = $1`,
          [id],
        )
      )[0];
      if (!candidate) {
        return reply.code(404).send({ error: "not_found" });
      }
      if (!(await canAccessRegion(user, candidate.region_id))) {
        return reply.code(403).send({ error: "region_out_of_scope" });
      }
      if (candidate.nomination_status !== "pending") {
        return reply
          .code(409)
          .send({ error: "already_decided", status: candidate.nomination_status });
      }

      const updated = await withTransaction(async (client) => {
        const rows = await client.query<CandidateRow>(
          `UPDATE candidates SET nomination_status = $2::nomination_status WHERE id = $1
           RETURNING id, contest_id, party_id, full_name, nomination_status`,
          [id, parsed.data.decision],
        );
        // Approval is what puts a candidate on the ballot; the ordinal is append-only so
        // an already printed ballot ordering never shifts.
        if (parsed.data.decision === "approved") {
          await client.query(
            `INSERT INTO ballot_options (contest_id, candidate_id, ordinal)
             SELECT $1, $2, COALESCE(max(ordinal), 0) + 1 FROM ballot_options WHERE contest_id = $1`,
            [candidate.contest_id, id],
          );
        }
        return rows.rows[0]!;
      });

      await recordAudit({
        actorId: user.id,
        action: `candidate.${parsed.data.decision}`,
        entity: "candidate",
        entityId: id,
        before: candidate,
        after: { ...updated, reason: parsed.data.reason ?? null },
        ip: request.ip,
      });
      return updated;
    },
  );
}
