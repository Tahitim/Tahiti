export interface AuthUser {
  id: string;
  email: string;
  role: string;
  regionId: string | null;
}

export interface Region {
  id: string;
  parent_id: string | null;
  level: string;
  code: string;
  name: string;
}

export interface PollingStation {
  id: string;
  region_id: string;
  code: string;
  name: string;
  registered_voter_count: number;
}

const TOKEN_KEY = "ems.token";

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getToken();
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? `request failed with ${response.status}`);
  }
  return (await response.json()) as T;
}

export async function login(email: string, password: string): Promise<{ token: string; user: AuthUser }> {
  return request("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) });
}

export function fetchMe(): Promise<AuthUser> {
  return request("/auth/me");
}

export function fetchRegions(): Promise<Region[]> {
  return request("/regions");
}

export function fetchPollingStations(): Promise<PollingStation[]> {
  return request("/polling-stations");
}

export function createPollingStation(input: {
  regionId: string;
  code: string;
  name: string;
  registeredVoterCount: number;
}): Promise<PollingStation> {
  return request("/polling-stations", { method: "POST", body: JSON.stringify(input) });
}
