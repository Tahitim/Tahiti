import type { FastifyReply, FastifyRequest } from "fastify";
import { verifyAccessToken } from "./tokens.js";
import type { AuthUser, UserRole } from "./roles.js";

declare module "fastify" {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

export async function authenticate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const header = request.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : null;
  const user = token ? verifyAccessToken(token) : null;
  if (!user) {
    await reply.code(401).send({ error: "unauthorized" });
    return;
  }
  request.authUser = user;
}

export function requireUser(request: FastifyRequest): AuthUser {
  if (!request.authUser) {
    throw new Error("authenticate must run before requireUser");
  }
  return request.authUser;
}

export function requireRole(...roles: UserRole[]) {
  return async function roleGuard(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    await authenticate(request, reply);
    if (reply.sent) {
      return;
    }
    const user = requireUser(request);
    if (!roles.includes(user.role)) {
      await reply.code(403).send({ error: "forbidden" });
    }
  };
}
