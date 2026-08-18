import { useCallback, useEffect, useState } from "react";
import {
  decideNomination,
  fetchCandidates,
  fetchContests,
  fetchParties,
  nominateCandidate,
  type AuthUser,
  type Candidate,
  type Contest,
  type Party,
} from "../api.js";

const NOMINATE_ROLES = ["super_admin", "regional_officer", "party_agent"];
const DECIDE_ROLES = ["super_admin", "regional_officer"];

export function NominationsPage({ user }: { user: AuthUser }): JSX.Element {
  const [contests, setContests] = useState<Contest[]>([]);
  const [parties, setParties] = useState<Party[]>([]);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [contestId, setContestId] = useState("");
  const [form, setForm] = useState({ partyId: "", fullName: "" });
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [nextContests, nextParties] = await Promise.all([fetchContests(), fetchParties()]);
      setContests(nextContests);
      setParties(nextParties);
      const selected = contestId || nextContests[0]?.id || "";
      setContestId(selected);
      setCandidates(selected ? await fetchCandidates(selected) : []);
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, [contestId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function nominate(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    try {
      await nominateCandidate({
        contestId,
        partyId: form.partyId || null,
        fullName: form.fullName,
      });
      setForm({ ...form, fullName: "" });
      setCandidates(await fetchCandidates(contestId));
    } catch (caught) {
      setError((caught as Error).message);
    }
  }

  async function decide(candidateId: string, decision: "approved" | "rejected"): Promise<void> {
    setError(null);
    try {
      await decideNomination(candidateId, decision);
      setCandidates(await fetchCandidates(contestId));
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
              void fetchCandidates(e.target.value).then(setCandidates).catch(() => undefined);
            }}
          >
            {contests.map((contest) => (
              <option key={contest.id} value={contest.id}>
                {contest.position} — {contest.region_name} ({contest.candidate_count} on ballot)
              </option>
            ))}
          </select>
        </label>
      </section>

      <section className="card">
        <h2>Nominations ({candidates.length})</h2>
        <table>
          <thead>
            <tr>
              <th>Ballot #</th>
              <th>Candidate</th>
              <th>Party</th>
              <th>Status</th>
              {DECIDE_ROLES.includes(user.role) && <th>Decision</th>}
            </tr>
          </thead>
          <tbody>
            {candidates.map((candidate) => (
              <tr key={candidate.id}>
                <td>{candidate.ordinal ?? "—"}</td>
                <td>{candidate.full_name}</td>
                <td>{candidate.party_name ?? "Independent"}</td>
                <td>{candidate.nomination_status}</td>
                {DECIDE_ROLES.includes(user.role) && (
                  <td>
                    {candidate.nomination_status === "pending" ? (
                      <>
                        <button type="button" onClick={() => void decide(candidate.id, "approved")}>
                          Approve
                        </button>{" "}
                        <button type="button" onClick={() => void decide(candidate.id, "rejected")}>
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

      {NOMINATE_ROLES.includes(user.role) && (
        <section className="card">
          <h2>Nominate candidate</h2>
          <form onSubmit={nominate}>
            <label>
              Party
              <select
                value={form.partyId}
                onChange={(e) => setForm({ ...form, partyId: e.target.value })}
              >
                <option value="">Independent</option>
                {parties.map((party) => (
                  <option key={party.id} value={party.id}>
                    {party.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Full name
              <input
                value={form.fullName}
                onChange={(e) => setForm({ ...form, fullName: e.target.value })}
                required
              />
            </label>
            <button type="submit">Nominate</button>
          </form>
        </section>
      )}
    </>
  );
}
