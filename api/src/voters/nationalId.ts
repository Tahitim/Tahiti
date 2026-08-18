import { createHmac } from "node:crypto";
import { env } from "../env.js";

/**
 * The register stores only this hash, so a database leak does not expose national IDs while
 * duplicate registrations are still detectable via the unique index.
 */
export function hashNationalId(nationalId: string): string {
  return createHmac("sha256", env.NATIONAL_ID_PEPPER)
    .update(nationalId.trim().toUpperCase())
    .digest("hex");
}
