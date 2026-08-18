import { useCallback, useEffect, useState } from "react";
import {
  fetchCandidates,
  fetchContests,
  fetchPollingStations,
  fetchResults,
  fetchTally,
  submitResult,
  verifyResult,
  type AuthUser,
  type Candidate,
  type Contest,
  type PollingStation,
  type StationResult,
  type Tally,
} from "../api.js";

const SUBMIT_ROLES = ["super_admin", "regional_officer", "presiding_officer"];
const VERIFY_ROLES = ["super_admin", "regional_officer"];

interface Form {
  pollingStationId: string;
  registered: number;
  castTotal: number;
  rejected: number;
  votes: Record<string, number>;
}

const EMPTY_FORM: Form = {
  pollingStationId: "",
  registered: 0,
  castTotal: 0,
  rejected: 0,
  votes: {},
};

export function ResultsPage({ user }: { user: AuthUser }): JSX.Element {
  const [contests, setContests] = useState<Contest[]>([]);
  const [contestId, setContestId] = useState("");
  const [stations, setStations] = useState<PollingStation[]>([]);
  const [ballot, setBallot] = useState<Candidate[]>([]);
  const [results, setResults] = useState<StationResult[]>([]);
  const [tally, setTally] = useState<Tally | null>(null);
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);

  const loadContest = useCallback(async (id: string) => {
    const [nextBallot, nextResults, nextTally] = await Promise.all([
      fetchCandidates(id),
      fetchResults(id),
      fetchTally(id),
    ]);
    setBallot(nextBallot.filter((candidate) => candidate.ballot_option_id));
    setResults(nextResults);
    setTally(nextTally);
  }, []);

  const reload = useCallback(async () => {
    try {
      const [nextContests, nextStations] = await Promise.all([
        fetchContests(),
        fetchPollingStations(),
      ]);
      setContests(nextContests);
      setStations(nextStations);
      const selected = contestId || nextContests[0]?.id || "";
      setContestId(selected);
      setForm((current) => ({
        ...current,
        pollingStationId: current.pollingStationId || nextStations[0]?.id || "",
      }));
      if (selected) {
        await loadContest(selected);
      }
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, [contestId, loadContest]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    try {
      await submitResult({
        contestId,
        pollingStationId: form.pollingStationId,
        registered: form.registered,
        castTotal: form.castTotal,
        rejected: form.rejected,
        votes: ballot.map((candidate) => ({
          ballotOptionId: candidate.ballot_option_id!,
          votes: form.votes[candidate.ballot_option_id!] ?? 0,
        })),
      });
      setForm({ ...EMPTY_FORM, pollingStationId: form.pollingStationId });
      await loadContest(contestId);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }

  async function decide(resultId: string, decision: "verified" | "rejected"): Promise<void> {
    setError(null);
    try {
      await verifyResult(resultId, decision);
      await loadContest(contestId);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }

  return (
    <>
      {error && <p className="error">{error}</p>}

      <section className="card">
        <h2>Contest</h2>
        <label>
          Contest
          <select
            value={contestId}
            onChange={(e) => {
              setContestId(e.target.value);
              void loadContest(e.target.value).catch(() => undefined);
            }}
          >
            {contests.map((contest) => (
              <option key={contest.id} value={contest.id}>
                {contest.position} — {contest.region_name}
              </option>
            ))}
          </select>
        </label>
      </section>

      {tally && (
        <section className="card">
          <h2>
            Tally — {tally.contest.position}, {tally.contest.regionName}
          </h2>
          <p className="muted">
            {tally.stationsCounted} of {tally.stationsTotal} stations verified · turnout{" "}
            {tally.turnoutPercent}% · {tally.rejected} rejected ballots
          </p>
          <table>
            <thead>
              <tr>
                <th>Candidate</th>
                <th>Party</th>
                <th>Votes</th>
              </tr>
            </thead>
            <tbody>
              {tally.options.map((option) => (
                <tr key={option.ballot_option_id}>
                  <td>{option.candidate}</td>
                  <td>{option.party ?? "Independent"}</td>
                  <td>{option.votes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <h2>Station results ({results.length})</h2>
        <table>
          <thead>
            <tr>
              <th>Station</th>
              <th>Status</th>
              <th>Registered</th>
              <th>Cast</th>
              <th>Rejected</th>
              <th>Breakdown</th>
              {VERIFY_ROLES.includes(user.role) && <th>Verification</th>}
            </tr>
          </thead>
          <tbody>
            {results.map((result) => (
              <tr key={result.id}>
                <td>{result.station_code}</td>
                <td>
                  {result.status}
                  {result.is_superseded && " (superseded)"}
                </td>
                <td>{result.registered}</td>
                <td>{result.cast_total}</td>
                <td>{result.rejected}</td>
                <td>
                  {result.votes.map((vote) => `${vote.candidate}: ${vote.votes}`).join(", ")}
                </td>
                {VERIFY_ROLES.includes(user.role) && (
                  <td>
                    {result.status === "submitted" ? (
                      <>
                        <button type="button" onClick={() => void decide(result.id, "verified")}>
                          Verify
                        </button>{" "}
                        <button type="button" onClick={() => void decide(result.id, "rejected")}>
                          Reject
                        </button>
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {SUBMIT_ROLES.includes(user.role) && (
        <section className="card">
          <h2>Submit station result</h2>
          <form onSubmit={submit}>
            <label>
              Polling station
              <select
                value={form.pollingStationId}
                onChange={(e) => setForm({ ...form, pollingStationId: e.target.value })}
                required
              >
                {stations.map((station) => (
                  <option key={station.id} value={station.id}>
                    {station.code} — {station.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Registered voters
              <input
                type="number"
                min={0}
                value={form.registered}
                onChange={(e) => setForm({ ...form, registered: Number(e.target.value) })}
              />
            </label>
            <label>
              Total ballots cast
              <input
                type="number"
                min={0}
                value={form.castTotal}
                onChange={(e) => setForm({ ...form, castTotal: Number(e.target.value) })}
              />
            </label>
            <label>
              Rejected ballots
              <input
                type="number"
                min={0}
                value={form.rejected}
                onChange={(e) => setForm({ ...form, rejected: Number(e.target.value) })}
              />
            </label>
            {ballot.map((candidate) => (
              <label key={candidate.ballot_option_id}>
                {candidate.full_name} ({candidate.party_name ?? "Independent"})
                <input
                  type="number"
                  min={0}
                  value={form.votes[candidate.ballot_option_id!] ?? 0}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      votes: {
                        ...form.votes,
                        [candidate.ballot_option_id!]: Number(e.target.value),
                      },
                    })
                  }
                />
              </label>
            ))}
            <button type="submit">Submit result</button>
          </form>
        </section>
      )}
    </>
  );
}
