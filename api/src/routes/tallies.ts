import type { FastifyInstance } from "fastify";
import { query } from "../db/pool.js";
import { authenticate } from "../auth/authenticate.js";

interface OptionTallyRow {
  ballot_option_id: string;
  ordinal: number;
  candidate: string;
  party: string | null;
  votes: number;
}

interface TotalsRow {
  stations_counted: number;
  registered: number;
  cast_total: number;
  rejected: number;
}

// Only verified results that nothing has superseded feed the tally, so a correction replaces
// the figure it supersedes instead of being added to it.
const EFFECTIVE_RESULTS = `
  SELECT sr.* FROM station_results sr
   WHERE sr.contest_id = $1
     AND sr.status = 'verified'
     AND NOT EXISTS (
       SELECT 1 FROM station_results newer
        WHERE newer.supersedes_id = sr.id AND newer.status <> 'rejected'
     )`;

export async function tallyRoutes(app: FastifyInstance): Promise<void> {
  app.get("/tallies/:contestId", { preHandler: authenticate }, async (request, reply) => {
    const { contestId } = request.params as { contestId: string };
    const contest = (
      await query<{
        id: string;
        position: string;
        region_id: string;
        region_name: string;
        election_name: string;
        election_status: string;
      }>(
        `SELECT c.id, c.position, c.region_id, r.name AS region_name,
                e.name AS election_name, e.status AS election_status
           FROM contests c JOIN regions r ON r.id = c.region_id
           JOIN elections e ON e.id = c.election_id
          WHERE c.id = $1`,
        [contestId],
      )
    )[0];
    if (!contest) {
      return reply.code(404).send({ error: "not_found" });
    }

    const options = await query<OptionTallyRow>(
      `WITH effective AS (${EFFECTIVE_RESULTS})
       SELECT bo.id AS ballot_option_id, bo.ordinal, cand.full_name AS candidate,
              p.name AS party, COALESCE(sum(srv.votes), 0)::int AS votes
         FROM ballot_options bo
         JOIN candidates cand ON cand.id = bo.candidate_id
         LEFT JOIN parties p ON p.id = cand.party_id
         LEFT JOIN station_result_votes srv ON srv.ballot_option_id = bo.id
              AND srv.station_result_id IN (SELECT id FROM effective)
        WHERE bo.contest_id = $1
        GROUP BY bo.id, bo.ordinal, cand.full_name, p.name
        ORDER BY votes DESC, bo.ordinal`,
      [contestId],
    );

    const totals = (
      await query<TotalsRow>(
        `WITH effective AS (${EFFECTIVE_RESULTS})
         SELECT count(*)::int AS stations_counted,
                COALESCE(sum(registered), 0)::int AS registered,
                COALESCE(sum(cast_total), 0)::int AS cast_total,
                COALESCE(sum(rejected), 0)::int AS rejected
           FROM effective`,
        [contestId],
      )
    )[0]!;

    const stationsTotal = (
      await query<{ total: number }>(
        `WITH RECURSIVE subtree AS (
           SELECT id FROM regions WHERE id = $1
           UNION ALL
           SELECT r.id FROM regions r JOIN subtree s ON r.parent_id = s.id
         )
         SELECT count(*)::int AS total FROM polling_stations
          WHERE region_id IN (SELECT id FROM subtree)`,
        [contest.region_id],
      )
    )[0]!.total;

    return {
      contest: {
        id: contest.id,
        position: contest.position,
        regionName: contest.region_name,
        electionName: contest.election_name,
        electionStatus: contest.election_status,
      },
      stationsTotal,
      stationsCounted: totals.stations_counted,
      registered: totals.registered,
      castTotal: totals.cast_total,
      rejected: totals.rejected,
      turnoutPercent:
        totals.registered > 0 ? Number(((totals.cast_total / totals.registered) * 100).toFixed(2)) : 0,
      options,
    };
  });
}
