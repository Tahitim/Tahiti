import { createHash } from "node:crypto";
import type pg from "pg";
import { withTransaction } from "./db/pool.js";

// Serializes audit appends so the hash chain cannot interleave.
const AUDIT_LOCK_KEY = 4242;

export interface AuditEntry {
  actorId: string | null;
  action: string;
  entity: string;
  entityId: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
}

/**
 * Deterministic JSON with sorted keys. Needed because `before`/`after` round-trip through
 * jsonb, which does not preserve key order, and the hash must survive that round trip.
 */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  // Timestamps come back from jsonb as ISO strings, so hash them that way on the way in too.
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, item]) => [key, canonicalize(item)]),
    );
  }
  return value;
}

function computeEntryHash(entry: AuditEntry, at: string, prevHash: string | null): string {
  return createHash("sha256")
    .update(
      JSON.stringify(canonicalize({
        actorId: entry.actorId,
        action: entry.action,
        entity: entry.entity,
        entityId: entry.entityId,
        before: entry.before ?? null,
        after: entry.after ?? null,
        at,
        prevHash,
      })),
    )
    .digest("hex");
}

export async function recordAudit(entry: AuditEntry, client?: pg.PoolClient): Promise<void> {
  if (!client) {
    // Read-of-tail and append must share one transaction, otherwise the advisory lock is
    // released between them and concurrent writers can chain off the same entry.
    return withTransaction((txClient) => recordAudit(entry, txClient));
  }
  await client.query("SELECT pg_advisory_xact_lock($1)", [AUDIT_LOCK_KEY]);
  const previous = await client.query<{ entry_hash: string }>(
    "SELECT entry_hash FROM audit_log ORDER BY id DESC LIMIT 1",
  );
  const prevHash = previous.rows[0]?.entry_hash ?? null;
  const at = new Date().toISOString();
  const entryHash = computeEntryHash(entry, at, prevHash);

  await client.query(
    `INSERT INTO audit_log (actor_id, action, entity, entity_id, before, after, ip, at, prev_hash, entry_hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      entry.actorId,
      entry.action,
      entry.entity,
      entry.entityId,
      entry.before === undefined ? null : JSON.stringify(entry.before),
      entry.after === undefined ? null : JSON.stringify(entry.after),
      entry.ip ?? null,
      at,
      prevHash,
      entryHash,
    ],
  );
}

export interface AuditChainRow {
  id: string;
  at: Date;
  prev_hash: string | null;
  entry_hash: string;
  actor_id: string | null;
  action: string;
  entity: string;
  entity_id: string | null;
  before: unknown;
  after: unknown;
}

/** Recomputes the chain so tampering with, or removal of, any entry is detectable. */
export function verifyAuditChain(rows: AuditChainRow[]): { ok: boolean; brokenAtId?: string } {
  let prevHash: string | null = null;
  for (const row of rows) {
    const expected = computeEntryHash(
      {
        actorId: row.actor_id,
        action: row.action,
        entity: row.entity,
        entityId: row.entity_id,
        before: row.before,
        after: row.after,
      },
      row.at.toISOString(),
      prevHash,
    );
    if (row.prev_hash !== prevHash || row.entry_hash !== expected) {
      return { ok: false, brokenAtId: row.id };
    }
    prevHash = row.entry_hash;
  }
  return { ok: true };
}
