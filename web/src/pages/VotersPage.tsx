import { useCallback, useEffect, useState } from "react";
import {
  fetchVoterSummary,
  importVoters,
  type AuthUser,
  type VoterImportResult,
  type VoterSummary,
} from "../api.js";

const IMPORT_ROLES = ["super_admin", "regional_officer"];

const SAMPLE_CSV = `national_id,full_name,date_of_birth,station_code
A0000001,Sample Voter,1990-04-12,PS-001`;

export function VotersPage({ user }: { user: AuthUser }): JSX.Element {
  const [summary, setSummary] = useState<VoterSummary[]>([]);
  const [form, setForm] = useState({ sourceName: "register-upload.csv", csv: SAMPLE_CSV });
  const [lastImport, setLastImport] = useState<VoterImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setSummary(await fetchVoterSummary());
    } catch (caught) {
      setError((caught as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    try {
      setLastImport(await importVoters(form));
      await reload();
    } catch (caught) {
      setError((caught as Error).message);
    }
  }

  return (
    <>
      {error && <p className="error">{error}</p>}

      <section className="card">
        <h2>Voter register by station</h2>
        <p className="muted">
          Aggregates only — national IDs are stored as peppered hashes and never returned.
        </p>
        <table>
          <thead>
            <tr>
              <th>Station</th>
              <th>Registered</th>
              <th>Active</th>
              <th>Pending</th>
            </tr>
          </thead>
          <tbody>
            {summary.map((row) => (
              <tr key={row.polling_station_id ?? row.region_id}>
                <td>{row.station_code ?? "Unassigned"}</td>
                <td>{row.total}</td>
                <td>{row.active}</td>
                <td>{row.pending}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {lastImport && (
        <section className="card">
          <h2>Last import</h2>
          <p>
            {lastImport.inserted} inserted · {lastImport.duplicate} duplicates skipped ·{" "}
            {lastImport.invalid.length} invalid rows
          </p>
          {lastImport.invalid.length > 0 && (
            <ul>
              {lastImport.invalid.map((row) => (
                <li key={row.line}>
                  line {row.line}: {row.reason}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {IMPORT_ROLES.includes(user.role) && (
        <section className="card">
          <h2>Import register</h2>
          <form onSubmit={submit}>
            <label>
              Source name
              <input
                value={form.sourceName}
                onChange={(e) => setForm({ ...form, sourceName: e.target.value })}
                required
              />
            </label>
            <label>
              CSV (national_id,full_name,date_of_birth,station_code)
              <textarea
                rows={8}
                value={form.csv}
                onChange={(e) => setForm({ ...form, csv: e.target.value })}
                required
              />
            </label>
            <button type="submit">Import</button>
          </form>
        </section>
      )}
    </>
  );
}
