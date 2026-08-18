import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query } from "../db/pool.js";
import { authenticate, requireRole, requireUser } from "../auth/authenticate.js";
import { visibleRegionIds } from "../regions/scope.js";
import { recordAudit } from "../audit.js";

const createBody = z.object({
  parentId: z.string().uuid().nullable().optional(),
  level: z.enum(["country", "county", "constituency", "ward"]),
  code: z.string().min(1).max(32),
  name: z.string().min(1).max(200),
});

interface RegionRow {
  id: string;
  parent_id: string | null;
  level: string;
  code: string;
  name: string;
}

export async function regionRoutes(app: FastifyInstance): Promise<void> {
  app.get("/regions", { preHandler: authenticate }, async (request) => {
    const user = requireUser(request);
    const allowed = await visibleRegionIds(user);
    if (allowed === null) {
      return query<RegionRow>(
        "SELECT id, parent_id, level, code, name FROM regions ORDER BY level, name",
      );
    }
    if (allowed.length === 0) {
      return [];
    }
    return query<RegionRow>(
      `SELECT id, parent_id, level, code, name FROM regions
        WHERE id = ANY($1::uuid[]) ORDER BY level, name`,
      [allowed],
    );
  });

  app.post("/regions", { preHandler: requireRole("super_admin") }, async (request, reply) => {
    const parsed = createBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
    }
    const { parentId, level, code, name } = parsed.data;
    if (level !== "country" && !parentId) {
      return reply.code(400).send({ error: "parent_required" });
    }

    const existing = await query<{ id: string }>("SELECT id FROM regions WHERE code = $1", [code]);
    if (existing.length > 0) {
      return reply.code(409).send({ error: "code_taken" });
    }

    const rows = await query<RegionRow>(
      `INSERT INTO regions (parent_id, level, code, name) VALUES ($1, $2, $3, $4)
       RETURNING id, parent_id, level, code, name`,
      [parentId ?? null, level, code, name],
    );
    const region = rows[0];
    if (!region) {
      return reply.code(500).send({ error: "insert_failed" });
    }
    await recordAudit({
      actorId: requireUser(request).id,
      action: "region.create",
      entity: "region",
      entityId: region.id,
      after: region,
      ip: request.ip,
    });
    return reply.code(201).send(region);
  });
}
