import jwt from "jsonwebtoken";
import { env } from "../env.js";
import { USER_ROLES, type AuthUser, type UserRole } from "./roles.js";

const TOKEN_TTL_SECONDS = 60 * 60 * 8;

interface TokenPayload {
  sub: string;
  email: string;
  role: UserRole;
  regionId: string | null;
}

export function signAccessToken(user: AuthUser): string {
  const payload: TokenPayload = {
    sub: user.id,
    email: user.email,
    role: user.role,
    regionId: user.regionId,
  };
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: TOKEN_TTL_SECONDS });
}

export function verifyAccessToken(token: string): AuthUser | null {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET);
    if (typeof decoded === "string") {
      return null;
    }
    const { sub, email, role, regionId } = decoded as jwt.JwtPayload & Partial<TokenPayload>;
    if (typeof sub !== "string" || typeof email !== "string" || typeof role !== "string") {
      return null;
    }
    if (!USER_ROLES.includes(role as UserRole)) {
      return null;
    }
    return {
      id: sub,
      email,
      role: role as UserRole,
      regionId: typeof regionId === "string" ? regionId : null,
    };
  } catch {
    return null;
  }
}
