import type { FastifyInstance } from "fastify";
import { query } from "../db/pool.js";
import { requireRole } from "../auth/authenticate.js";
import { verifyAuditChain, type AuditChainRow } from "../audit.js";

export async function auditRoutes(app: FastifyInstance): Promise<void> {
  app.get("/audit", { preHandler: requireRole("super_admin", "auditor") }, async () =>
    query<AuditChainRow>(
      `SELECT id::text, actor_id, action, entity, entity_id, before, after, at, prev_hash, entry_hash
         FROM audit_log ORDER BY audit_log.id DESC LIMIT 500`,
    ),
  );

  app.get("/audit/verify", { preHandler: requireRole("super_admin", "auditor") }, async () => {
    // `audit_log.id` is qualified so the sort uses the numeric column, not the text-cast alias.
    const rows = await query<AuditChainRow>(
      `SELECT id::text, actor_id, action, entity, entity_id, before, after, at, prev_hash, entry_hash
         FROM audit_log ORDER BY audit_log.id ASC`,
    );
    return { entries: rows.length, ...verifyAuditChain(rows) };
  });
}
