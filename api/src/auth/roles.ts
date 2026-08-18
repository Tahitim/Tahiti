export const USER_ROLES = [
  "super_admin",
  "regional_officer",
  "presiding_officer",
  "party_agent",
  "observer",
  "auditor",
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export interface AuthUser {
  id: string;
  email: string;
  role: UserRole;
  regionId: string | null;
}

export function canWriteRegions(role: UserRole): boolean {
  return role === "super_admin";
}

export function canWritePollingStations(role: UserRole): boolean {
  return role === "super_admin" || role === "regional_officer";
}
