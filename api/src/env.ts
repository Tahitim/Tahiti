import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { z } from "zod";

// The repo keeps a single .env at the root, shared by the api and web workspaces.
dotenv.config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), "../../.env") });
dotenv.config();

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().default(4000),
  JWT_SECRET: z.string().min(16),
  NATIONAL_ID_PEPPER: z.string().min(8),
});

export const env = schema.parse({
  DATABASE_URL: process.env.DATABASE_URL,
  PORT: process.env.PORT,
  JWT_SECRET: process.env.JWT_SECRET,
  NATIONAL_ID_PEPPER: process.env.NATIONAL_ID_PEPPER,
});
