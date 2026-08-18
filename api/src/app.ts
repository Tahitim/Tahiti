import Fastify, { type FastifyInstance } from "fastify";
import { authRoutes } from "./routes/auth.js";
import { regionRoutes } from "./routes/regions.js";
import { pollingStationRoutes } from "./routes/pollingStations.js";
import { auditRoutes } from "./routes/audit.js";
import { voterRoutes } from "./routes/voters.js";
import { electionRoutes } from "./routes/elections.js";
import { nominationRoutes } from "./routes/nominations.js";
import { resultRoutes } from "./routes/results.js";
import { tallyRoutes } from "./routes/tallies.js";

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: process.env.NODE_ENV !== "test" });

  app.get("/health", async () => ({ status: "ok" }));

  await app.register(authRoutes);
  await app.register(regionRoutes);
  await app.register(pollingStationRoutes);
  await app.register(auditRoutes);
  await app.register(voterRoutes);
  await app.register(electionRoutes);
  await app.register(nominationRoutes);
  await app.register(resultRoutes);
  await app.register(tallyRoutes);

  return app;
}
