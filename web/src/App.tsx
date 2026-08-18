import { useEffect, useState } from "react";
import { fetchMe, getToken, setToken, type AuthUser } from "./api.js";
import { LoginPage } from "./pages/LoginPage.js";
import { DashboardPage } from "./pages/DashboardPage.js";

export function App(): JSX.Element {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!getToken()) {
      setLoading(false);
      return;
    }
    fetchMe()
      .then(setUser)
      .catch(() => setToken(null))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <main className="page">Loading…</main>;
  }

  if (!user) {
    return <LoginPage onAuthenticated={setUser} />;
  }

  return (
    <DashboardPage
      user={user}
      onSignOut={() => {
        setToken(null);
        setUser(null);
      }}
    />
  );
}
