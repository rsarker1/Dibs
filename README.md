# Dibs

Split a restaurant bill by claiming items from a photographed receipt, live on everyone's phone. See [docs/SPEC.md](docs/SPEC.md).

## Run locally

Needs Docker with Compose. Then:

```sh
docker compose up --build
```

This starts Postgres, runs migrations, and starts the API (http://localhost:3000) and the web app (http://localhost:5173). Source changes reload automatically.

For tests, lint and typechecking on the host you also need Node 26 (see `.nvmrc`) and pnpm:

```sh
pnpm install
docker compose up -d postgres   # tests use a dibs_test database, created on first run
pnpm test
pnpm lint
pnpm typecheck
```

Database migrations live in `apps/api/migrations` as plain SQL. `pnpm migrate` applies them to `DATABASE_URL`; `pnpm --filter @dibs/api migrate:create <name>` adds one.
