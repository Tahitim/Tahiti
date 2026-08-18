import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { query } from "../db/pool.js";
import { verifyPassword } from "../auth/password.js";
import { signAccessToken } from "../auth/tokens.js";
import { authenticate, requireUser } from "../auth/authenticate.js";
import { recordAudit } from "../audit.js";
import type { UserRole } from "../auth/roles.js";

const loginBody = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  role: UserRole;
  region_id: string | null;
  disabled_at: Date | null;
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post("/auth/login", async (request, reply) => {
    const parsed = loginBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_body", details: parsed.error.flatten() });
    }
    const { email, password } = parsed.data;
    const rows = await query<UserRow>(
      `SELECT id, email, password_hash, role, region_id, disabled_at
         FROM users WHERE email = $1`,
      [email.toLowerCase()],
    );
    const user = rows[0];
    const passwordOk = user ? await verifyPassword(password, user.password_hash) : false;
    if (!user || !passwordOk || user.disabled_at) {
      await recordAudit({
        actorId: user?.id ?? null,
        action: "auth.login_failed",
        entity: "user",
        entityId: user?.id ?? email.toLowerCase(),
        ip: request.ip,
      });
      return reply.code(401).send({ error: "invalid_credentials" });
    }

    const authUser = {
      id: user.id,
      email: user.email,
      role: user.role,
      regionId: user.region_id,
    };
    await recordAudit({
      actorId: user.id,
      action: "auth.login",
      entity: "user",
      entityId: user.id,
      ip: request.ip,
    });
    return reply.send({ token: signAccessToken(authUser), user: authUser });
  });

  app.get("/auth/me", { preHandler: authenticate }, async (request) => requireUser(request));
}
