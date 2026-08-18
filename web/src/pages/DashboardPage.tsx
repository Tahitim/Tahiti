import { useCallback, useEffect, useState } from "react";
import {
  createPollingStation,
  fetchPollingStations,
  fetchRegions,
  type AuthUser,
  type PollingStation,
  type Region,
} from "../api.js";

interface Props {
  user: AuthUser;
  onSignOut: () => void;
}

const STATION_WRITE_ROLES = ["super_admin", "regional_officer"];

export function DashboardPage({ user, onSignOut }: Props): JSX.Element {
  const [regions, setRegions] = useState<Region[]>([]);
  const [stations, setStations] = useState<PollingStation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ regionId: "", code: "", name: "", registeredVoterCount: 0 });

  const reload = useCallback(async () => {
    try {
      const [nextRegions, nextStations] = await Promise.all([
        fetchRegions(),
        fetchPollingStations(),
      ]);
      setRegions(nextRegions);
      setStations(nextStations);
      setForm((current) => ({ ...current, regionId: current.regionId || nextRegions[0]?.id || "" }));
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
      await createPollingStation(form);
      setForm({ ...form, code: "", name: "", registeredVoterCount: 0 });
      await reload();
    } catch (caught) {
      setError((caught as Error).message);
    }
  }

  return (
    <main className="page">
      <header className="topbar">
        <div>
          <h1>Election Management</h1>
          <p className="muted">
            {user.email} — {user.role.replace(/_/g, " ")}
          </p>
        </div>
        <button type="button" onClick={onSignOut}>
          Sign out
        </button>
      </header>

      {error && <p className="error">{error}</p>}

      <section className="card">
        <h2>Regions in scope ({regions.length})</h2>
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Level</th>
            </tr>
          </thead>
          <tbody>
            {regions.map((region) => (
              <tr key={region.id}>
                <td>{region.code}</td>
                <td>{region.name}</td>
                <td>{region.level}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h2>Polling stations ({stations.length})</h2>
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Name</th>
              <th>Registered voters</th>
            </tr>
          </thead>
          <tbody>
            {stations.map((station) => (
              <tr key={station.id}>
                <td>{station.code}</td>
                <td>{station.name}</td>
                <td>{station.registered_voter_count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {STATION_WRITE_ROLES.includes(user.role) && (
        <section className="card">
          <h2>Add polling station</h2>
          <form onSubmit={submit}>
            <label>
              Region
              <select
                value={form.regionId}
                onChange={(e) => setForm({ ...form, regionId: e.target.value })}
                required
              >
                {regions.map((region) => (
                  <option key={region.id} value={region.id}>
                    {region.name} ({region.level})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Code
              <input
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
                required
              />
            </label>
            <label>
              Name
              <input
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                required
              />
            </label>
            <label>
              Registered voters
              <input
                type="number"
                min={0}
                value={form.registeredVoterCount}
                onChange={(e) =>
                  setForm({ ...form, registeredVoterCount: Number(e.target.value) })
                }
              />
            </label>
            <button type="submit">Create</button>
          </form>
        </section>
      )}
    </main>
  );
}
