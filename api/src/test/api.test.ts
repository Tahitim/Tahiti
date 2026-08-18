import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.js";
import { migrate } from "../db/migrate.js";
import { pool, query } from "../db/pool.js";
import { hashPassword } from "../auth/password.js";

let app: FastifyInstance;
let countryId: string;
let countyId: string;
let otherCountyId: string;

async function login(email: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { email, password: "testpassword" },
  });
  expect(response.statusCode).toBe(200);
  return response.json().token as string;
}

beforeAll(async () => {
  await migrate();
  await query("TRUNCATE polling_stations, users, regions RESTART IDENTITY CASCADE");

  countryId = (
    await query<{ id: string }>(
      "INSERT INTO regions (level, code, name) VALUES ('country', 'T-C', 'Testland') RETURNING id",
    )
  )[0]!.id;
  countyId = (
    await query<{ id: string }>(
      "INSERT INTO regions (parent_id, level, code, name) VALUES ($1, 'county', 'T-1', 'County One') RETURNING id",
      [countryId],
    )
  )[0]!.id;
  otherCountyId = (
    await query<{ id: string }>(
      "INSERT INTO regions (parent_id, level, code, name) VALUES ($1, 'county', 'T-2', 'County Two') RETURNING id",
      [countryId],
    )
  )[0]!.id;

  const passwordHash = await hashPassword("testpassword");
  await query(
    `INSERT INTO users (email, password_hash, full_name, role, region_id) VALUES
       ('admin@test.org', $1, 'Admin', 'super_admin', NULL),
       ('officer@test.org', $1, 'Officer', 'regional_officer', $2),
       ('auditor@test.org', $1, 'Auditor', 'auditor', NULL)`,
    [passwordHash, countyId],
  );

  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("auth", () => {
  it("rejects bad credentials", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "admin@test.org", password: "wrong" },
    });
    expect(response.statusCode).toBe(401);
  });

  it("requires a token for protected routes", async () => {
    const response = await app.inject({ method: "GET", url: "/regions" });
    expect(response.statusCode).toBe(401);
  });
});

describe("authorization", () => {
  it("forbids non-admins from creating regions", async () => {
    const token = await login("officer@test.org");
    const response = await app.inject({
      method: "POST",
      url: "/regions",
      headers: { authorization: `Bearer ${token}` },
      payload: { parentId: countryId, level: "county", code: "T-9", name: "Nope" },
    });
    expect(response.statusCode).toBe(403);
  });

  it("scopes region listing to the officer's subtree", async () => {
    const token = await login("officer@test.org");
    const response = await app.inject({
      method: "GET",
      url: "/regions",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(response.statusCode).toBe(200);
    const codes = (response.json() as { code: string }[]).map((region) => region.code);
    expect(codes).toEqual(["T-1"]);
  });

  it("blocks creating a polling station outside the officer's region", async () => {
    const token = await login("officer@test.org");
    const response = await app.inject({
      method: "POST",
      url: "/polling-stations",
      headers: { authorization: `Bearer ${token}` },
      payload: { regionId: otherCountyId, code: "PS-OUT", name: "Out of scope" },
    });
    expect(response.statusCode).toBe(403);
  });

  it("allows creating a polling station inside the officer's region", async () => {
    const token = await login("officer@test.org");
    const response = await app.inject({
      method: "POST",
      url: "/polling-stations",
      headers: { authorization: `Bearer ${token}` },
      payload: { regionId: countyId, code: "PS-1", name: "School Hall", registeredVoterCount: 700 },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().code).toBe("PS-1");
  });

  it("rejects duplicate polling station codes", async () => {
    const token = await login("officer@test.org");
    const response = await app.inject({
      method: "POST",
      url: "/polling-stations",
      headers: { authorization: `Bearer ${token}` },
      payload: { regionId: countyId, code: "PS-1", name: "Duplicate" },
    });
    expect(response.statusCode).toBe(409);
  });
});

describe("audit log", () => {
  it("records mutations and verifies the hash chain", async () => {
    const token = await login("auditor@test.org");
    const entries = await app.inject({
      method: "GET",
      url: "/audit",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(entries.statusCode).toBe(200);
    const actions = (entries.json() as { action: string }[]).map((row) => row.action);
    expect(actions).toContain("polling_station.create");
    expect(actions).toContain("auth.login_failed");

    const verify = await app.inject({
      method: "GET",
      url: "/audit/verify",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(verify.statusCode).toBe(200);
    expect(verify.json().ok).toBe(true);
  });

  it("cannot be updated or deleted", async () => {
    await query("UPDATE audit_log SET action = 'tampered'");
    await query("DELETE FROM audit_log");
    const remaining = await query<{ count: string }>("SELECT count(*)::text AS count FROM audit_log");
    expect(Number(remaining[0]!.count)).toBeGreaterThan(0);
    const tampered = await query<{ count: string }>(
      "SELECT count(*)::text AS count FROM audit_log WHERE action = 'tampered'",
    );
    expect(Number(tampered[0]!.count)).toBe(0);
  });
});

describe("result integrity constraints", () => {
  it("rejects a station result where votes cast exceed registered voters", async () => {
    const electionId = (
      await query<{ id: string }>(
        "INSERT INTO elections (name, election_date) VALUES ('Test Election', '2027-08-10') RETURNING id",
      )
    )[0]!.id;
    const contestId = (
      await query<{ id: string }>(
        "INSERT INTO contests (election_id, region_id, position) VALUES ($1, $2, 'president') RETURNING id",
        [electionId, countryId],
      )
    )[0]!.id;
    const stationId = (
      await query<{ id: string }>("SELECT id FROM polling_stations WHERE code = 'PS-1'")
    )[0]!.id;

    await expect(
      query(
        `INSERT INTO station_results (contest_id, polling_station_id, registered, cast_total, rejected)
         VALUES ($1, $2, 700, 900, 0)`,
        [contestId, stationId],
      ),
    ).rejects.toThrow(/station_results_turnout/);
  });
});
