import Fastify, { type FastifyInstance } from "fastify";
import type { Pool } from "pg";
import { actionRoutes } from "./actions.js";
import { confirmRoutes } from "./confirm.js";
import { draftRoutes } from "./draft.js";
import { participantRoutes } from "./participants.js";
import { sessionRoutes } from "./sessions.js";

export interface AppDeps {
  pool: Pool;
  logger?: boolean;
}

export interface HealthResponse {
  status: "ok";
  database: {
    serverVersion: string;
    latestMigration: string | null;
  };
}

export function buildApp({ pool, logger = false }: AppDeps): FastifyInstance {
  const app = Fastify({ logger });

  app.get("/api/health", async (): Promise<HealthResponse> => {
    const { rows } = await pool.query<{ server_version: string; latest_migration: string | null }>(
      `SELECT current_setting('server_version') AS server_version,
              (SELECT name FROM pgmigrations ORDER BY run_on DESC, id DESC LIMIT 1) AS latest_migration`,
    );
    const row = rows[0];
    if (!row) throw new Error("health query returned no rows");
    return {
      status: "ok",
      database: { serverVersion: row.server_version, latestMigration: row.latest_migration },
    };
  });

  sessionRoutes(app, pool);
  draftRoutes(app, pool);
  confirmRoutes(app, pool);
  participantRoutes(app, pool);
  actionRoutes(app, pool);

  return app;
}
