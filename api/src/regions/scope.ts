import { query } from "../db/pool.js";
import type { AuthUser } from "../auth/roles.js";

/**
 * Region ids a user may act on: their own region plus everything below it.
 * Super admins and observers are national, so they get `null` (no restriction).
 */
export async function visibleRegionIds(user: AuthUser): Promise<string[] | null> {
  if (user.role === "super_admin" || user.role === "observer" || user.role === "auditor") {
    return null;
  }
  if (!user.regionId) {
    return [];
  }
  const rows = await query<{ id: string }>(
    `WITH RECURSIVE subtree AS (
       SELECT id FROM regions WHERE id = $1
       UNION ALL
       SELECT r.id FROM regions r JOIN subtree s ON r.parent_id = s.id
     )
     SELECT id FROM subtree`,
    [user.regionId],
  );
  return rows.map((row) => row.id);
}

export async function canAccessRegion(user: AuthUser, regionId: string): Promise<boolean> {
  const allowed = await visibleRegionIds(user);
  return allowed === null || allowed.includes(regionId);
}
