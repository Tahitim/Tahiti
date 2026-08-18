import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Response as InjectResponse } from "light-my-request";
import { buildApp } from "../app.js";
import { migrate } from "../db/migrate.js";
import { pool, query } from "../db/pool.js";
import { hashPassword } from "../auth/password.js";

let app: FastifyInstance;
let countryId: string;
let countyId: string;
let otherCountyId: string;
let constituencyId: string;
let stationAId: string;
let outsideStationId: string;
let electionId: string;
let contestId: string;
let partyId: string;
let otherPartyId: string;
let firstResultId: string;

const tokens: Record<string, string> = {};

async function login(email: string): Promise<string> {
  if (tokens[email]) {
    return tokens[email]!;
  }
  const response = await app.inject({
    method: "POST",
    url: "/auth/login",
    payload: { email, password: "testpassword" },
  });
  expect(response.statusCode).toBe(200);
  const token = response.json().token as string;
  tokens[email] = token;
  return token;
}

async function call(
  method: "GET" | "POST",
  url: string,
  email: string,
  payload?: Record<string, unknown>,
): Promise<InjectResponse> {
  const token = await login(email);
  return app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${token}` },
    ...(payload === undefined ? {} : { payload }),
  });
}

async function ballotOptionIds(): Promise<string[]> {
  const rows = await query<{ id: string }>(
    "SELECT id FROM ballot_options WHERE contest_id = $1 ORDER BY ordinal",
    [contestId],
  );
  return rows.map((row) => row.id);
}

beforeAll(async () => {
  await migrate();
  await query(
    `TRUNCATE voter_imports, voters, station_result_votes, station_results, ballot_options,
             candidates, parties, contests, elections, polling_stations, users, regions
     RESTART IDENTITY CASCADE`,
  );

  const region = async (parent: string | null, level: string, code: string, name: string) =>
    (
      await query<{ id: string }>(
        `INSERT INTO regions (parent_id, level, code, name) VALUES ($1, $2::region_level, $3, $4)
         RETURNING id`,
        [parent, level, code, name],
      )
    )[0]!.id;

  countryId = await region(null, "country", "P2-C", "Testland");
  countyId = await region(countryId, "county", "P2-1", "County One");
  constituencyId = await region(countyId, "constituency", "P2-1-1", "Constituency One");
  otherCountyId = await region(countryId, "county", "P2-2", "County Two");

  const passwordHash = await hashPassword("testpassword");
  await query(
    `INSERT INTO users (email, password_hash, full_name, role, region_id) VALUES
       ('admin@p2.org', $1, 'Admin', 'super_admin', NULL),
       ('officer@p2.org', $1, 'Officer', 'regional_officer', $2),
       ('officer2@p2.org', $1, 'Second Officer', 'regional_officer', $2),
       ('clerk@p2.org', $1, 'Clerk', 'presiding_officer', $3),
       ('agent@p2.org', $1, 'Agent', 'party_agent', $2),
       ('observer@p2.org', $1, 'Observer', 'observer', NULL)`,
    [passwordHash, countyId, constituencyId],
  );

  const station = async (regionId: string, code: string, name: string) =>
    (
      await query<{ id: string }>(
        `INSERT INTO polling_stations (region_id, code, name, registered_voter_count)
         VALUES ($1, $2, $3, 500) RETURNING id`,
        [regionId, code, name],
      )
    )[0]!.id;

  stationAId = await station(constituencyId, "P2-PS-A", "Station A");
  await station(constituencyId, "P2-PS-B", "Station B");
  outsideStationId = await station(otherCountyId, "P2-PS-OUT", "Outside Station");

  app = await buildApp();
});

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("voter register import", () => {
  const csv = `national_id,full_name,date_of_birth,station_code
P2-100,Ann Voter,1990-01-02,P2-PS-A
P2-101,Ben Voter,1985-11-30,P2-PS-A`;

  it("imports rows, hashes national ids, and never returns them", async () => {
    const response = await call("POST", "/voters/import", "officer@p2.org", {
      sourceName: "register.csv",
      csv,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().inserted).toBe(2);
    expect(response.payload).not.toContain("P2-100");

    const stored = await query<{ national_id_hash: string }>(
      "SELECT national_id_hash FROM voters",
    );
    expect(stored).toHaveLength(2);
    expect(stored.every((row) => !row.national_id_hash.includes("P2-1"))).toBe(true);
  });

  it("counts a re-upload of the same national ids as duplicates", async () => {
    const response = await call("POST", "/voters/import", "officer@p2.org", {
      sourceName: "register.csv",
      csv,
    });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ inserted: 0, duplicate: 2 });
  });

  it("reports malformed rows without dropping the valid ones", async () => {
    const response = await call("POST", "/voters/import", "officer@p2.org", {
      sourceName: "mixed.csv",
      csv: `national_id,full_name,date_of_birth,station_code
P2-200,Good Row,1979-05-05,P2-PS-B
P2-201,Bad Date,05/05/1979,P2-PS-B
,No Id,1980-01-01,P2-PS-B`,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.inserted).toBe(1);
    expect(body.invalid.map((row: { reason: string }) => row.reason)).toEqual([
      "invalid_date_of_birth",
      "missing_value:nationalId",
    ]);
  });

  it("rejects unknown station codes", async () => {
    const response = await call("POST", "/voters/import", "officer@p2.org", {
      sourceName: "unknown.csv",
      csv: `national_id,full_name,date_of_birth,station_code
P2-300,Nowhere Voter,1991-02-02,P2-PS-MISSING`,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe("unknown_station_codes");
  });

  it("blocks an officer importing into another region", async () => {
    const response = await call("POST", "/voters/import", "officer@p2.org", {
      sourceName: "outside.csv",
      csv: `national_id,full_name,date_of_birth,station_code
P2-400,Outside Voter,1991-02-02,P2-PS-OUT`,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json().error).toBe("region_out_of_scope");
  });

  it("forbids observers from importing", async () => {
    const response = await call("POST", "/voters/import", "observer@p2.org", {
      sourceName: "observer.csv",
      csv,
    });
    expect(response.statusCode).toBe(403);
  });
});

describe("elections and nominations", () => {
  it("creates an election and advances it into nominations", async () => {
    const created = await call("POST", "/elections", "admin@p2.org", {
      name: "Phase 2 Election",
      electionDate: "2027-08-10",
    });
    expect(created.statusCode).toBe(201);
    electionId = created.json().id as string;
    expect(created.json().status).toBe("draft");

    const skipped = await call("POST", `/elections/${electionId}/status`, "admin@p2.org", {
      status: "open",
    });
    expect(skipped.statusCode).toBe(409);

    const advanced = await call("POST", `/elections/${electionId}/status`, "admin@p2.org", {
      status: "nominations",
    });
    expect(advanced.statusCode).toBe(200);
    expect(advanced.json().status).toBe("nominations");
  });

  it("creates a contest and rejects a duplicate", async () => {
    const created = await call("POST", "/contests", "admin@p2.org", {
      electionId,
      regionId: constituencyId,
      position: "Member of Parliament",
    });
    expect(created.statusCode).toBe(201);
    contestId = created.json().id as string;

    const duplicate = await call("POST", "/contests", "admin@p2.org", {
      electionId,
      regionId: constituencyId,
      position: "Member of Parliament",
    });
    expect(duplicate.statusCode).toBe(409);
  });

  it("accepts one nomination per party and approves it onto the ballot", async () => {
    partyId = (await call("POST", "/parties", "admin@p2.org", { name: "Unity" })).json()
      .id as string;
    otherPartyId = (await call("POST", "/parties", "admin@p2.org", { name: "Reform" })).json()
      .id as string;

    const nominated = await call("POST", "/candidates", "agent@p2.org", {
      contestId,
      partyId,
      fullName: "Asha Candidate",
    });
    expect(nominated.statusCode).toBe(201);
    expect(nominated.json().nomination_status).toBe("pending");

    const duplicate = await call("POST", "/candidates", "agent@p2.org", {
      contestId,
      partyId,
      fullName: "Second Asha",
    });
    expect(duplicate.statusCode).toBe(409);
    expect(duplicate.json().error).toBe("party_already_nominated");

    const agentDecision = await call(
      "POST",
      `/candidates/${nominated.json().id}/decision`,
      "agent@p2.org",
      { decision: "approved" },
    );
    expect(agentDecision.statusCode).toBe(403);

    const approved = await call(
      "POST",
      `/candidates/${nominated.json().id}/decision`,
      "officer@p2.org",
      { decision: "approved" },
    );
    expect(approved.statusCode).toBe(200);

    const second = await call("POST", "/candidates", "agent@p2.org", {
      contestId,
      partyId: otherPartyId,
      fullName: "Brian Candidate",
    });
    await call("POST", `/candidates/${second.json().id}/decision`, "officer@p2.org", {
      decision: "approved",
    });

    expect(await ballotOptionIds()).toHaveLength(2);
  });

  it("stops nominations once the election is frozen", async () => {
    await call("POST", `/elections/${electionId}/status`, "admin@p2.org", { status: "frozen" });
    const late = await call("POST", "/candidates", "agent@p2.org", {
      contestId,
      partyId: null,
      fullName: "Late Independent",
    });
    expect(late.statusCode).toBe(409);
    await call("POST", `/elections/${electionId}/status`, "admin@p2.org", { status: "open" });
  });
});

describe("station result submission", () => {
  it("rejects results whose figures do not balance", async () => {
    const [first, second] = await ballotOptionIds();
    const unbalanced = await call("POST", "/results", "clerk@p2.org", {
      contestId,
      pollingStationId: stationAId,
      registered: 500,
      castTotal: 300,
      rejected: 5,
      votes: [
        { ballotOptionId: first!, votes: 100 },
        { ballotOptionId: second!, votes: 100 },
      ],
    });
    expect(unbalanced.statusCode).toBe(400);
    expect(unbalanced.json().error).toBe("totals_do_not_balance");

    const overTurnout = await call("POST", "/results", "clerk@p2.org", {
      contestId,
      pollingStationId: stationAId,
      registered: 500,
      castTotal: 600,
      rejected: 0,
      votes: [
        { ballotOptionId: first!, votes: 300 },
        { ballotOptionId: second!, votes: 300 },
      ],
    });
    expect(overTurnout.statusCode).toBe(400);
    expect(overTurnout.json().error).toBe("turnout_exceeds_register");
  });

  it("rejects a partial ballot", async () => {
    const [first] = await ballotOptionIds();
    const partial = await call("POST", "/results", "clerk@p2.org", {
      contestId,
      pollingStationId: stationAId,
      registered: 500,
      castTotal: 100,
      rejected: 0,
      votes: [{ ballotOptionId: first!, votes: 100 }],
    });
    expect(partial.statusCode).toBe(400);
    expect(partial.json().error).toBe("ballot_options_mismatch");
  });

  it("rejects a result for a station outside the submitter's scope", async () => {
    const [first, second] = await ballotOptionIds();
    const response = await call("POST", "/results", "clerk@p2.org", {
      contestId,
      pollingStationId: outsideStationId,
      registered: 500,
      castTotal: 200,
      rejected: 0,
      votes: [
        { ballotOptionId: first!, votes: 100 },
        { ballotOptionId: second!, votes: 100 },
      ],
    });
    expect(response.statusCode).toBe(403);
  });

  it("accepts a balanced result and refuses a second live one", async () => {
    const [first, second] = await ballotOptionIds();
    const submitted = await call("POST", "/results", "clerk@p2.org", {
      contestId,
      pollingStationId: stationAId,
      registered: 500,
      castTotal: 305,
      rejected: 5,
      votes: [
        { ballotOptionId: first!, votes: 200 },
        { ballotOptionId: second!, votes: 100 },
      ],
    });
    expect(submitted.statusCode).toBe(201);
    expect(submitted.json().status).toBe("submitted");
    firstResultId = submitted.json().id as string;

    const again = await call("POST", "/results", "clerk@p2.org", {
      contestId,
      pollingStationId: stationAId,
      registered: 500,
      castTotal: 305,
      rejected: 5,
      votes: [
        { ballotOptionId: first!, votes: 200 },
        { ballotOptionId: second!, votes: 100 },
      ],
    });
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe("result_exists");
  });

  it("keeps unverified results out of the tally", async () => {
    const tally = await call("GET", `/tallies/${contestId}`, "observer@p2.org");
    expect(tally.statusCode).toBe(200);
    expect(tally.json().stationsCounted).toBe(0);
    expect(tally.json().options.every((option: { votes: number }) => option.votes === 0)).toBe(true);
  });

  it("forbids clerks and self-verification, then verifies through a second officer", async () => {
    const byClerk = await call("POST", `/results/${firstResultId}/verify`, "clerk@p2.org", {
      decision: "verified",
    });
    expect(byClerk.statusCode).toBe(403);

    const verified = await call("POST", `/results/${firstResultId}/verify`, "officer@p2.org", {
      decision: "verified",
    });
    expect(verified.statusCode).toBe(200);
    expect(verified.json().status).toBe("verified");

    const twice = await call("POST", `/results/${firstResultId}/verify`, "officer2@p2.org", {
      decision: "verified",
    });
    expect(twice.statusCode).toBe(409);
  });

  it("refuses self-verification by the submitting officer", async () => {
    const [first, second] = await ballotOptionIds();
    const stationB = (
      await query<{ id: string }>("SELECT id FROM polling_stations WHERE code = 'P2-PS-B'")
    )[0]!.id;
    const submitted = await call("POST", "/results", "officer@p2.org", {
      contestId,
      pollingStationId: stationB,
      registered: 400,
      castTotal: 100,
      rejected: 0,
      votes: [
        { ballotOptionId: first!, votes: 60 },
        { ballotOptionId: second!, votes: 40 },
      ],
    });
    expect(submitted.statusCode).toBe(201);

    const selfVerify = await call(
      "POST",
      `/results/${submitted.json().id}/verify`,
      "officer@p2.org",
      { decision: "verified" },
    );
    expect(selfVerify.statusCode).toBe(403);
    expect(selfVerify.json().error).toBe("self_verification_forbidden");

    const rejected = await call(
      "POST",
      `/results/${submitted.json().id}/verify`,
      "officer2@p2.org",
      { decision: "rejected" },
    );
    expect(rejected.statusCode).toBe(200);
    expect(rejected.json().status).toBe("rejected");
  });
});

describe("tally aggregation", () => {
  it("counts verified results and excludes rejected ones", async () => {
    const tally = (await call("GET", `/tallies/${contestId}`, "observer@p2.org")).json();
    expect(tally.stationsCounted).toBe(1);
    expect(tally.castTotal).toBe(305);
    expect(tally.rejected).toBe(5);
    expect(tally.options.map((option: { votes: number }) => option.votes)).toEqual([200, 100]);
    expect(tally.turnoutPercent).toBe(61);
  });

  it("replaces a verified figure with its correction instead of adding to it", async () => {
    const [first, second] = await ballotOptionIds();
    const correction = await call("POST", "/results", "clerk@p2.org", {
      contestId,
      pollingStationId: stationAId,
      registered: 500,
      castTotal: 205,
      rejected: 5,
      votes: [
        { ballotOptionId: first!, votes: 120 },
        { ballotOptionId: second!, votes: 80 },
      ],
      supersedesId: firstResultId,
      reason: "transcription error on form 34A",
    });
    expect(correction.statusCode).toBe(201);

    const pending = (await call("GET", `/tallies/${contestId}`, "observer@p2.org")).json();
    expect(pending.stationsCounted).toBe(0);

    const verified = await call(
      "POST",
      `/results/${correction.json().id}/verify`,
      "officer@p2.org",
      { decision: "verified" },
    );
    expect(verified.statusCode).toBe(200);

    const tally = (await call("GET", `/tallies/${contestId}`, "observer@p2.org")).json();
    expect(tally.stationsCounted).toBe(1);
    expect(tally.castTotal).toBe(205);
    expect(tally.options.map((option: { votes: number }) => option.votes)).toEqual([120, 80]);

    const stale = await call("POST", "/results", "clerk@p2.org", {
      contestId,
      pollingStationId: stationAId,
      registered: 500,
      castTotal: 100,
      rejected: 0,
      votes: [
        { ballotOptionId: first!, votes: 50 },
        { ballotOptionId: second!, votes: 50 },
      ],
      supersedesId: firstResultId,
    });
    expect(stale.statusCode).toBe(409);
  });

  it("records submissions and verifications in the audit chain", async () => {
    const entries = await call("GET", "/audit", "admin@p2.org");
    const actions = (entries.json() as { action: string }[]).map((row) => row.action);
    expect(actions).toContain("voter.import");
    expect(actions).toContain("result.submit");
    expect(actions).toContain("result.correct");
    expect(actions).toContain("result.verified");

    const verify = await call("GET", "/audit/verify", "admin@p2.org");
    expect(verify.json().ok).toBe(true);
  });
});
