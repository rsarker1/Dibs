import pg from "pg";
import { migrateUp } from "../src/migrate.js";
import { testDatabaseUrl } from "./db.js";

// Creates the test database if it's missing, then brings it up to the latest migration.
export default async function setup(): Promise<void> {
  const url = new URL(testDatabaseUrl);
  const dbName = url.pathname.slice(1);
  const adminUrl = new URL(testDatabaseUrl);
  adminUrl.pathname = "/postgres";

  const admin = new pg.Client({ connectionString: adminUrl.toString() });
  await admin.connect();
  try {
    const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (rowCount === 0) {
      await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(dbName)}`);
    }
  } finally {
    await admin.end();
  }

  await migrateUp(testDatabaseUrl);
}
