import { pool, query } from "./pool.js";
import { hashPassword } from "../auth/password.js";

/** Development-only seed: a country region, one county, and one user per staff role. */
async function seed(): Promise<void> {
  const country = await upsertRegion(null, "country", "KE", "Kenya");
  const county = await upsertRegion(country, "county", "KE-047", "Nairobi");
  const constituency = await upsertRegion(county, "constituency", "KE-047-001", "Westlands");

  await upsertUser("admin@example.org", "Commission Admin", "super_admin", null);
  await upsertUser("officer@example.org", "Nairobi Officer", "regional_officer", county);
  await upsertUser("clerk@example.org", "Station Clerk", "presiding_officer", constituency);
  await upsertUser("auditor@example.org", "Independent Auditor", "auditor", null);

  console.log("seeded regions and dev users (password: devpassword)");
}

async function upsertRegion(
  parentId: string | null,
  level: string,
  code: string,
  name: string,
): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO regions (parent_id, level, code, name)
     VALUES ($1, $2::region_level, $3, $4)
     ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [parentId, level, code, name],
  );
  const region = rows[0];
  if (!region) {
    throw new Error(`failed to upsert region ${code}`);
  }
  return region.id;
}

async function upsertUser(
  email: string,
  fullName: string,
  role: string,
  regionId: string | null,
): Promise<void> {
  const passwordHash = await hashPassword("devpassword");
  await query(
    `INSERT INTO users (email, password_hash, full_name, role, region_id)
     VALUES ($1, $2, $3, $4::user_role, $5)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash,
                                      full_name = EXCLUDED.full_name,
                                      role = EXCLUDED.role,
                                      region_id = EXCLUDED.region_id`,
    [email, passwordHash, fullName, role, regionId],
  );
}

await seed();
await pool.end();
