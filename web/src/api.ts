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

export interface Contest {
  id: string;
  election_id: string;
  region_id: string;
  position: string;
  region_code: string;
  region_name: string;
  candidate_count: number;
}

export interface Candidate {
  id: string;
  contest_id: string;
  party_id: string | null;
  party_name: string | null;
  full_name: string;
  nomination_status: string;
  position: string;
  region_code: string;
  ordinal: number | null;
}

export interface Party {
  id: string;
  name: string;
  symbol_url: string | null;
}

export interface StationResult {
  id: string;
  contest_id: string;
  polling_station_id: string;
  supersedes_id: string | null;
  status: string;
  registered: number;
  cast_total: number;
  rejected: number;
  station_code: string;
  station_name: string;
  is_superseded: boolean;
  votes: { candidate: string; votes: number }[];
}

export interface Tally {
  contest: {
    id: string;
    position: string;
    regionName: string;
    electionName: string;
    electionStatus: string;
  };
  stationsTotal: number;
  stationsCounted: number;
  registered: number;
  castTotal: number;
  rejected: number;
  turnoutPercent: number;
  options: { ballot_option_id: string; ordinal: number; candidate: string; party: string | null; votes: number }[];
}

export interface VoterSummary {
  polling_station_id: string | null;
  station_code: string | null;
  region_id: string;
  total: number;
  active: number;
  pending: number;
}

export interface VoterImportResult {
  importId: string;
  inserted: number;
  duplicate: number;
  invalid: { line: number; reason: string }[];
}

export function fetchContests(): Promise<Contest[]> {
  return request("/contests");
}

export function fetchCandidates(contestId?: string): Promise<Candidate[]> {
  return request(contestId ? `/candidates?contestId=${contestId}` : "/candidates");
}

export function fetchParties(): Promise<Party[]> {
  return request("/parties");
}

export function nominateCandidate(input: {
  contestId: string;
  partyId: string | null;
  fullName: string;
}): Promise<Candidate> {
  return request("/candidates", { method: "POST", body: JSON.stringify(input) });
}

export function decideNomination(
  candidateId: string,
  decision: "approved" | "rejected",
): Promise<Candidate> {
  return request(`/candidates/${candidateId}/decision`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
}

export function fetchResults(contestId?: string): Promise<StationResult[]> {
  return request(contestId ? `/results?contestId=${contestId}` : "/results");
}

export function submitResult(input: {
  contestId: string;
  pollingStationId: string;
  registered: number;
  castTotal: number;
  rejected: number;
  votes: { ballotOptionId: string; votes: number }[];
  supersedesId?: string;
}): Promise<StationResult> {
  return request("/results", { method: "POST", body: JSON.stringify(input) });
}

export function verifyResult(
  resultId: string,
  decision: "verified" | "rejected",
): Promise<StationResult> {
  return request(`/results/${resultId}/verify`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
}

export function fetchTally(contestId: string): Promise<Tally> {
  return request(`/tallies/${contestId}`);
}

export function fetchVoterSummary(): Promise<VoterSummary[]> {
  return request("/voters/summary");
}

export function importVoters(input: {
  sourceName: string;
  csv: string;
}): Promise<VoterImportResult> {
  return request("/voters/import", { method: "POST", body: JSON.stringify(input) });
}
