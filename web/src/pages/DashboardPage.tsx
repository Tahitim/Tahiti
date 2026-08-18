import { useState } from "react";
import type { AuthUser } from "../api.js";
import { OverviewPage } from "./OverviewPage.js";
import { NominationsPage } from "./NominationsPage.js";
import { ResultsPage } from "./ResultsPage.js";
import { VotersPage } from "./VotersPage.js";

interface Props {
  user: AuthUser;
  onSignOut: () => void;
}

const TABS = ["Overview", "Voter register", "Nominations", "Results"] as const;

type Tab = (typeof TABS)[number];

export function DashboardPage({ user, onSignOut }: Props): JSX.Element {
  const [tab, setTab] = useState<Tab>("Overview");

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

      <nav className="tabs">
        {TABS.map((name) => (
          <button
            key={name}
            type="button"
            className={name === tab ? "tab active" : "tab"}
            onClick={() => setTab(name)}
          >
            {name}
          </button>
        ))}
      </nav>

      {tab === "Overview" && <OverviewPage user={user} />}
      {tab === "Voter register" && <VotersPage user={user} />}
      {tab === "Nominations" && <NominationsPage user={user} />}
      {tab === "Results" && <ResultsPage user={user} />}
    </main>
  );
}
