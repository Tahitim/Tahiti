import { pool, query } from "./pool.js";
import { hashPassword } from "../auth/password.js";

/**
 * Development-only seed: a region hierarchy, one user per staff role, and an open election
 * with two stations and an approved two-candidate ballot so result entry can be exercised.
 */
async function seed(): Promise<void> {
  const country = await upsertRegion(null, "country", "KE", "Kenya");
  const county = await upsertRegion(country, "county", "KE-047", "Nairobi");
  const constituency = await upsertRegion(county, "constituency", "KE-047-001", "Westlands");

  await upsertUser("admin@example.org", "Commission Admin", "super_admin", null);
  await upsertUser("officer@example.org", "Nairobi Officer", "regional_officer", county);
  await upsertUser("clerk@example.org", "Station Clerk", "presiding_officer", constituency);
  await upsertUser("agent@example.org", "Party Agent", "party_agent", county);
  await upsertUser("auditor@example.org", "Independent Auditor", "auditor", null);

  await upsertStation(constituency, "PS-001", "Westlands Primary School", 800);
  await upsertStation(constituency, "PS-002", "Westlands Social Hall", 650);

  const election = await upsertElection("General Election 2027", "2027-08-10", "open");
  const contest = await upsertContest(election, constituency, "Member of Parliament");
  const unity = await upsertParty("Unity Party");
  const reform = await upsertParty("Reform Alliance");
  await upsertApprovedCandidate(contest, unity, "Asha Mwangi");
  await upsertApprovedCandidate(contest, reform, "Brian Otieno");

  console.log("seeded regions, dev users, and an open election (password: devpassword)");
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

async function upsertStation(
  regionId: string,
  code: string,
  name: string,
  registered: number,
): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO polling_stations (region_id, code, name, registered_voter_count)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name,
                                     registered_voter_count = EXCLUDED.registered_voter_count
     RETURNING id`,
    [regionId, code, name, registered],
  );
  return rows[0]!.id;
}

async function upsertElection(name: string, date: string, status: string): Promise<string> {
  const existing = await query<{ id: string }>("SELECT id FROM elections WHERE name = $1", [name]);
  if (existing[0]) {
    return existing[0].id;
  }
  const rows = await query<{ id: string }>(
    `INSERT INTO elections (name, election_date, status)
     VALUES ($1, $2, $3::election_status) RETURNING id`,
    [name, date, status],
  );
  return rows[0]!.id;
}

async function upsertContest(
  electionId: string,
  regionId: string,
  position: string,
): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO contests (election_id, region_id, position) VALUES ($1, $2, $3)
     ON CONFLICT (election_id, region_id, position) DO UPDATE SET position = EXCLUDED.position
     RETURNING id`,
    [electionId, regionId, position],
  );
  return rows[0]!.id;
}

async function upsertParty(name: string): Promise<string> {
  const rows = await query<{ id: string }>(
    `INSERT INTO parties (name) VALUES ($1) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name
     RETURNING id`,
    [name],
  );
  return rows[0]!.id;
}

async function upsertApprovedCandidate(
  contestId: string,
  partyId: string,
  fullName: string,
): Promise<void> {
  const existing = await query<{ id: string }>(
    "SELECT id FROM candidates WHERE contest_id = $1 AND full_name = $2",
    [contestId, fullName],
  );
  if (existing[0]) {
    return;
  }
  const candidate = await query<{ id: string }>(
    `INSERT INTO candidates (contest_id, party_id, full_name, nomination_status)
     VALUES ($1, $2, $3, 'approved') RETURNING id`,
    [contestId, partyId, fullName],
  );
  await query(
    `INSERT INTO ballot_options (contest_id, candidate_id, ordinal)
     SELECT $1, $2, COALESCE(max(ordinal), 0) + 1 FROM ballot_options WHERE contest_id = $1`,
    [contestId, candidate[0]!.id],
  );
}

await seed();
await pool.end();
