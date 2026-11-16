# PostgreSQL production qualification

| | |
|---|---|
| Date | 2026-11-16 |
| Target | PostgreSQL 16 (CI service image `postgres:16`). Note: the live Antideploy database is PostgreSQL **17.12** and the old Neon demo DB 16.16 (`docs/handover/final-deployment-manifest-2026-11-14.md`). Qualify on 16 (CI) **and** on a disposable 17 branch before go-live |
| Overall status | **NOT RUN on this tree.** No PostgreSQL server or Docker on the development PC, and installing one is not authorized. No shared database (Antideploy, Railway, Neon) was used: tests write data |

## 1. What already exists and qualifies PostgreSQL automatically

CI job `postgres` (`.github/workflows/ci.yml:88-160`) does exactly what Phase 2 asks, on a fresh disposable
PostgreSQL 16 per run:

| Phase 2 requirement | CI step |
|---|---|
| Migration ordering + reproducibility from empty | `npm run db:pg:deploy` (`prisma migrate deploy`, the production command) into a fresh database |
| Migration status | `prisma migrate status` |
| Schema = migrations (no drift) | `prisma migrate diff --from-migrations prisma/postgres/migrations --to-schema-datamodel …` and the reverse check |
| Types + lint against the PostgreSQL client | `npm run typecheck`, `npm run lint` |
| Security, tenant isolation, payments, idempotency, concurrency, Decimal, `tests/auth`, `tests/db` | Targeted run on PostgreSQL |
| Everything else (including `tests/api/rate-limit-store*.test.ts`, `tests/ops/infrastructure.test.ts`) | Full `npx vitest run` on a fresh migrated DB |
| Browser on PostgreSQL | `web-e2e-postgres` job |

**Shortest path:** push `engineering/mega` (after commit approval) and open a PR, or dispatch the workflow in
`qualification` mode. Owner approval is required for commit, push and PR.

## 2. AUTH-03 rate-limit qualification (Q1)

Acceptance assertions as written in the existing tests (not redefined here):

| # | Requirement | Test | L2 SQLite | L3 PostgreSQL |
|---|---|---|---|---|
| R1 | Two store instances share one count; 40 parallel hits → counts exactly 1..40 and stored count exactly 40 | `rate-limit-store.test.ts:33-40` | PASS | NOT RUN |
| R2 | Limit enforced across instances: 11th login attempt → 429 with Retry-After; new window allows again | `rate-limit-store.test.ts:205-218` | PASS | NOT RUN |
| R3 | DB unavailable on hosted / PostgreSQL production → fail closed (503-class, `RateLimitStoreUnavailableError`), never in-memory | `rate-limit-store.test.ts:96-147`, `rate-limit-store-unavailable.test.ts` | PASS | NOT RUN (unreachable-URL case is engine-independent) |
| R4 | Keys are `policy:HMAC-SHA256(secret-derived key, subject)` (keyed since 2026-11-16, T1); key / SQL / password never logged | `rateLimit.ts` `rateLimitKey`; `rate-limit-key.test.ts`; test `rate-limit-store:149` | PASS (code + test) | n/a |
| R5 | No silent in-memory fallback on hosted production; startup refuses `RATE_LIMIT_STORE≠database` | `env-validation.test.ts`, `rate-limit-store.test.ts:78-104` | PASS | n/a (config) |
| R6 | Raw IP not persisted unnecessarily | Only the keyed hash is stored; windows swept after retention (`:178`) | PASS | — (T1 resolved: keyed HMAC) |

The SQL is one `INSERT … ON CONFLICT ("key") DO UPDATE … RETURNING` statement, atomic per row in PostgreSQL. Low risk
by analysis. **The run is still required.**

### Manual run (if not using CI)

On a **new, empty, disposable** PostgreSQL 16 database only:

```
TEST_DATABASE_URL=postgresql://<user>@<host>:5432/restora_q1_<date> npm run test:pg -- tests/api/rate-limit-store.test.ts tests/api/rate-limit-store-unavailable.test.ts tests/config/env-validation.test.ts tests/ops/infrastructure.test.ts tests/desktop/auth06-downgrade-guard.test.ts
node scripts/ensure-sqlite-client.mjs   # restores the SQLite Prisma client afterwards
```

(`tests/desktop/auth06-downgrade-guard.test.ts` uses SQLite files itself; listing it there is harmless.)

## 3. Migration safety

| Item | Status | Evidence |
|---|---|---|
| Ordering | PASS (static) | Timestamped names; `EXPECTED_MIGRATION` must be the newest in both trees (`tests/ops/infrastructure.test.ts`) |
| Checksums | Desktop: enforced (`migrator.ts` refuses a changed applied file, tolerant of CRLF/LF). Hosted: Prisma `migrate deploy` checksum warnings | `tests/desktop/migrator.test.ts` |
| Newer-version refusal | Desktop: every build since 2026-10-04. Hosted: readiness `failed` from this build (`database_newer_than_build`) | `tests/desktop/auth06-downgrade-guard.test.ts`, `tests/ops/infrastructure.test.ts` |
| Interrupted migration | Desktop: one transaction per migration + refusal of unfinished rows; hosted: readiness `failed` on an unfinished row | `tests/desktop/upgrade-restore.test.ts`, `infrastructure.test.ts:289` |
| Restore-before-migration | Desktop: automatic verified pre-migration backup. Hosted: `pg-backup.mjs` + rehearsal on a restored scratch copy (`docs/production-migration-preflight.md`) | Desktop PASS (L2); hosted NOT RUN on this tree |
| Rollback strategy | Forward-only. Rollback = restore the pre-release backup (data after it is lost) or roll forward. Never edit `_prisma_migrations` | `AUTH06_ROLLBACK_COMPATIBILITY.md`, runbook |
| Pending on the live DB | Live Antideploy DB had 33 migrations (2026-11-14); this tree has **41**. The 8 to apply: `business_day_rules`, `order_tokens`, `kot_round`, `printer_profile`, `receipt_templates`, `forecasting`, `cyclic_tokens`, `auth06_password_scheme_marker` | Rehearse on a restored copy first |

## 4. Other Phase 2 items

| Item | Status |
|---|---|
| Connection handling / pool sizing | Documented (`connection_limit`, `pool_timeout` in `.env.example`); CI uses `connection_limit=10` after a P2024 incident. Live NOT VERIFIED |
| Transaction integrity / concurrent writes | L2 PASS (`tests/db/*` concurrency suites: 20-way KOT burst, 30 simultaneous checkouts); L3 in CI |
| Connection failure / recovery | Readiness `down` without leaking the URL (`infrastructure.test.ts:275`); hosted-migrate retries only on unreachable |
| Indexes / unique / FKs | Defined in migrations; drift check in CI; `db-verify.mjs` validates constraints after a restore |
| Tenant isolation | L2 PASS; RLS design `docs/postgres-rls.md` (not enforced by RLS today; enforced by scoped queries + static sweep) |
| Backup compatibility | `pg-backup.mjs` manifest records `latestMigration`; `pg-restore.mjs` refuses a mismatched backup (`tests/ops/expected-migration.test.ts`) |

## 5. To close Phase 2

1. Owner approves commit → push → PR (or a dispatched `qualification` run). Read the `postgres` and `web-e2e-postgres`
   job results into this document.
2. Run the §2 command once on a disposable PostgreSQL **17** database (to match Antideploy's version).
3. Rehearse the 8 pending migrations on a restored copy of the production DB (preflight §4) before the production deploy.
