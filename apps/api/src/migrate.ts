import { fileURLToPath } from "node:url";
import { runner } from "node-pg-migrate";

const migrationsDir = fileURLToPath(new URL("../migrations", import.meta.url));

export async function migrateUp(databaseUrl: string): Promise<void> {
  await runner({
    databaseUrl,
    dir: migrationsDir,
    direction: "up",
    migrationsTable: "pgmigrations",
    log: () => {},
  });
}

// Run directly: `pnpm migrate`
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set");
    process.exit(1);
  }
  await migrateUp(url);
  console.log("Migrations up to date");
}
