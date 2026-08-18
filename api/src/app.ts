import Fastify, { type FastifyInstance } from "fastify";
import { authRoutes } from "./routes/auth.js";
import { regionRoutes } from "./routes/regions.js";
import { pollingStationRoutes } from "./routes/pollingStations.js";
import { auditRoutes } from "./routes/audit.js";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test" });

  app.get("/health", async () => ({ status: "ok" }));

  await app.register(authRoutes);
  await app.register(regionRoutes);
  await app.register(pollingStationRoutes);
  await app.register(auditRoutes);

  return app;
}
