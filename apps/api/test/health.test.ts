import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { buildApp, type HealthResponse } from "../src/app.js";
import { testDatabaseUrl } from "./db.js";

const pool = new pg.Pool({ connectionString: testDatabaseUrl });
const app = buildApp({ pool });

afterAll(async () => {
  await app.close();
  await pool.end();
});

describe("GET /api/health", () => {
  it("reports data read from Postgres", async () => {
    const res = await app.inject({ method: "GET", url: "/api/health" });

    expect(res.statusCode).toBe(200);
    const body = res.json<HealthResponse>();
    expect(body.status).toBe("ok");
    expect(body.database.serverVersion).toMatch(/^16\./);
    expect(body.database.latestMigration).toMatch(/^\d+_[a-z-]+$/);
  });
});
