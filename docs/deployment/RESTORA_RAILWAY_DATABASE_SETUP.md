# RESTORA on Railway — staging database

## Target

| Item | Value |
|---|---|
| Service | `restora-staging-db` (Railway PostgreSQL template) in project `RESTORA`, environment `staging` |
| Engine | PostgreSQL (CI qualifies on 16; Railway's template version is to be recorded at creation) |
| Network | **Private only.** The app uses `${{restora-staging-db.DATABASE_URL}}` (`*.railway.internal`). Do not enable or use the TCP proxy / `DATABASE_PUBLIC_URL` except for a deliberate, temporary operator task such as `bootstrap:owner`. Remove it afterwards. |
| Pooling | None needed: one app instance, Prisma's own pool. `hosted-migrate.mjs` uses a non-pooler host unchanged; `DIRECT_DATABASE_URL` is not required. |
| Data | Synthetic only. Never restore a production or Coders' Cafe dump into it. |

## Schema and migrations (evidence from the repository)

- Schema for PostgreSQL: generated at build time by `scripts/pg-schema.mjs` → `prisma/postgres/schema.prisma`.
  Desktop-only models (`CloudLink`, `CloudRecordMap`, `SyncOperation`) are excluded. Every Decimal has an explicit
  precision.
- History: `prisma/postgres/migrations`, 39 migrations, `migration_lock.toml` provider `postgresql`. Newest:
  `20261114180000_forecasting`, which equals `EXPECTED_MIGRATION` in `src/server/ops/readiness.ts`, so readiness
  reports `pending` until it is applied.
- Destructive statements: none. A scan for `DROP TABLE|DROP COLUMN|TRUNCATE|DELETE FROM` matches only
  `20261021100000_append_only_rate_limit`, where it is the `BEFORE TRUNCATE` triggers that **refuse** truncation
  of `AuditLog` and `InventoryLedger`.
- SQLite vs PostgreSQL: separate histories (`prisma/migrations` vs `prisma/postgres/migrations`). CI's
  `PostgreSQL 16` job deploys the PG history into a fresh database, checks drift against the generated schema, and
  runs the suite on PG. The Railway image ships only the PG history (`tests/ops/railway-stage.test.ts`).

## How migrations run on Railway

The container command is
`node scripts/hosted-migrate.mjs && exec next start -H 0.0.0.0 -p $PORT`:

1. `hosted-migrate.mjs` runs `prisma migrate deploy --schema prisma/postgres/schema.prisma` on `DATABASE_URL`.
   It adds `connect_timeout=30` and retries twice (5 s, 15 s) only when the database is unreachable.
2. Exit non-zero, or Prisma reporting no migrations at all → the server does not start, Railway's health check
   (`/api/health/ready`) fails, and the previous deployment keeps serving.
3. Commands that must never be used against the staging (or any hosted) database: `prisma db push`,
   `prisma migrate reset`, `prisma migrate dev`, `npm run setup`, `npm run db:reset`, `npm run db:seed` (the demo seed
   deletes all data; it refuses unless `ALLOW_DEMO_SEED=true`).

## Initial data (synthetic only)

The hosted app has no sign-up. Create the first Owner once, on the empty database:

```
# from a checkout, with DATABASE_URL pointing at the staging database (temporary public URL), never printed
npm run bootstrap:owner
```

`scripts/bootstrap-owner.ts` refuses if any organization or user exists and never prints the password. Use an
invented organization name and an email address the team controls. Then remove the temporary public access.

## Verification checklist (to run after the first deploy)

| Check | How | Expected |
|---|---|---|
| Connection | `GET /api/health` | `{"ok":true,"db":"up"}` |
| Migrations complete | `GET /api/health/ready` | `200`, `checks.migrations: "ok"` (39 applied; triggers present) |
| Deploy log | Railway → deployment logs | `hosted-migrate: migrations are up to date` (first boot: 39 applied) |
| Read/write | sign in as the synthetic Owner, create a menu item, reload | item persists |
| Not public | Railway → `restora-staging-db` → Networking | no TCP proxy |

## Backups

See `RESTORA_RAILWAY_STAGING_HANDOVER.md` §Backup. Railway offers volume backups on paid plans. A **restore has not
been tested** for this staging database.

## Status in this session

Not created. Railway access was unavailable, so no database exists and no migration has run on Railway. The
migration path itself is qualified elsewhere: CI's PG job, the Nov 4 local PG qualification, and the Antideploy
deploy of the same `hosted-migrate.mjs` on 2026-11-11/12, which applied 32 and then 33 migrations.
