# RESTORA Phase 2: architecture audit

Date 2026-11-17, code `75a07a0`. Read-only. Method: file listing and counts from `git ls-files`, direct reading of the
files named below, and the repository's own dated documents. **Depth is stated per row.** "Read" means the file was read
this session. "Docs" means the status comes from a dated repository document and was not re-verified in code today.
No test was executed this session, so no row below is a test result.

## 1. Size and stack

| Item | Value (counted 2026-11-17) |
|---|---|
| Version | `1.0.0-rc.6` |
| Stack | Next.js 15.5.28, React 19.0.8, Prisma ^6.2.1, Zod ^3.24.1 (3.25.76 installed per Phase 1), Electron 44.5.1, Vitest ^2.1.8, Playwright ^1.63.0, TypeScript ^5.7.3 |
| API route files | 52 (catch-all routers per domain under `src/app/api/*`) |
| Pages | 123 |
| Services | 106 files in `src/server/services` |
| Prisma models | 143 (SQLite schema) / 133 (PostgreSQL schema) |
| Migrations | 51 SQLite, 41 PostgreSQL; newest in both `20261116100000_auth06_password_scheme_marker` |
| Tests | 326 vitest files (domain 111, ui 54, api 46, auth 25, db 24, desktop 15, integrations 15, ops 12, config 9, sync 4, others 11); 68 browser specs; 4 desktop specs |

## 2. Layering (as built)

`src/app` (pages, thin route handlers) → `src/server/api` (router, body bounds, origin policy) → `src/server/services`
(business logic, transactions) → `src/server/auth` (RBAC, grants, sessions, PIN) / `src/server/audit` / `src/domain`
(pure logic) / `src/integrations` (provider adapters) → `src/server/db` (Prisma client, tenant scope).
`ARCHITECTURE.md` describes this correctly but is stale in one line ("frontend phase not started").

## 3. Modules

| Module | Implementation (files) | Tests | Limits / risks | Verdict | Depth |
|---|---|---|---|---|---|
| Editions | `src/lib/edition.ts`: hosted serves all features; desktop defers `cloudSync`, `guestQr`, `onlinePayments`, `growth`, `aggregators`, `mobileApps`, `hostedOps` (404, code kept) | `tests/desktop` edition-boundary | A desktop cannot re-enable them at run time | Complete | Read |
| Hosted start-up | `Dockerfile` line 32: `hosted-migrate.mjs && next start`. `scripts/hosted-migrate.mjs`: `prisma migrate deploy` on the direct endpoint, committed history only, fails closed, URLs masked, retries only on unreachable, treats "no migrations found" as failure | `tests/ops` (per Phase 1) | **Every container start migrates the database it is given.** No `USER` (root). No `HEALTHCHECK`. `deploy/railway/Dockerfile` has the same `CMD` | Complete; hardening open | Read |
| Environment validation | `src/server/config/env.ts`: tier from `VERCEL_ENV` / `RAILWAY_ENVIRONMENT_NAME`; `databaseIsolationProblems`; `RATE_LIMIT_STORE`, `TRUSTED_PROXY_HOPS`, `CRON_SECRET` rules | `tests/config`, `tests/auth` env-validation | **Antideploy sets no platform variable**, so staging/production database isolation is not enforced by code there (architecture doc §4) | Partial for Antideploy | Read (grep) + Docs |
| Background worker | `src/server/ops/worker.ts`: in-process `setInterval` unless `WORKER_DISABLED=true` or `VERCEL=1`. `src/app/api/cron/worker/route.ts`: bearer `CRON_SECRET`, gated by `hostedOps`, idempotent tick. `/api/cron/payments` also exists | `tests/domain/scheduled-jobs`, `tests/ops` | Runs only while the app is awake on a host that idles (B-14). `CRON_SECRET` is required by validation only on Vercel. `vercel.json` still schedules the cron | Complete in-process; idle-host scheduling not configured | Read |
| Exports | `exportJobs.ts` (local disk, default OS temp) and `exportStorageS3.ts` (`EXPORT_STORAGE=s3`, SigV4) | `export-storage-s3` 4 tests (V6) | Bucket not configured; local files lost on redeploy | Code complete; activation BLOCKED | Read (grep) + Docs |
| Health / observability | `/api/health`, `/live`, `/ready`, `/metrics`; `observability/alerts.ts` (`raiseAlert`, `ALERT_WEBHOOK_URL`), `metrics.ts`, `log.ts`; `ops/readiness.ts`, `lifecycle.ts` (SIGTERM drain) | `tests/ops/infrastructure` | No monitoring service, no alert destination, delivery never tested | Code complete; operation not started | Read (listing) + Docs |
| Authentication | Own opaque sessions (SHA-256 stored), scrypt/bcrypt scheme marker (AUTH-06), recovery codes, Owner recovery key, staff PIN terminals, step-up re-auth, rate limits (memory / database) | `tests/auth` 25 files | No MFA (post-V1, D-11). CSP keeps `'unsafe-inline'` (D-09). No database RLS | Complete at L2; higher levels BLOCKED in Phase 1 | Docs |
| Authorization / tenancy | `src/server/auth/rbac.ts`, `grants.ts`; outlet scope guards; static tenant-scope ratchet | auth-matrix, route-authz-sweep, cross-tenant | App-layer only | Complete at L2 | Docs |
| POS, orders, KOT/KDS, billing, tokens, receipts | `orders.ts`, `orderOps.ts`, `kot.ts`, `bill.ts`, `payment.ts`, `invoicing.ts`, `orderToken.ts`, `receiptTemplates.ts`, `printing.ts` | `tests/domain`, `tests/db`, browser specs | Physical printing never verified on paper | Complete at L2–L4 per V6 handover; hardware BLOCKED | Docs |
| Inventory, recipes, procurement, RFQ | `inventory.ts`, `stockOps.ts`, `recipe.ts`, `procurement.ts`, `rfq.ts`, `reorder.ts`, `vendorFinance.ts` and others | `tests/domain`, browser specs (stock count, transfers, RFQ, vendor payments) | R-12: replenishment evaluation ~62 ms per outlet, sequential | Complete at L2–L4 | Docs |
| Finance, reconciliation, day close | `finance.ts`, `moneyDesk.ts`, `reconciliation.ts`, `dayLock.ts`, `businessDay.ts` | `tests/domain`, browser specs | OBS-V6-03 duplicate filter label | Complete at L2–L4 | Docs |
| Reservations, staff, customers, growth | `reservations.ts`, `staff.ts`, `staffOps.ts`, `crm.ts`, `campaigns.ts`, `loyalty.ts` | `tests/domain`, browser specs | **No customer retention / campaign analytics screen** (checked: no such page under `src/app`) | Partial (analytics screen missing) | Read (listing) + Docs |
| Anomalies / forecasting | `anomaly.ts`, `forecasting.ts` | forecast tests, ANOMALY-001/002 | OBS-V6-02: message shows vendor and material ids | Complete; one readability defect | Docs |
| Desktop shell | `desktop/main/*` (`main.ts`, `policy.ts`, `config.ts`, `cloudMode.ts`, `printAgent.ts`, `backupSchedule.ts`), `desktop/runtime/migrator.ts` | `tests/desktop` 15 files; `desktop/e2e` 4 specs | Clean-machine install / upgrade never run; unsigned installer | Unpacked build tested (V6); packaged BLOCKED | Read (listing) + Docs |
| Desktop Cloud Mode | `desktop/main/config.ts` (`mode: "local" \| "cloud"`, `cloudOrigin`), `cloudMode.ts`, `desktop/e2e/cloud.spec.ts` | CLOUD-01..04 (V6: 4/4 on the unpacked build) | Thin client: nothing stored locally, no offline use. **`docs/cloud-sync-status.md` §3 still says "not built"; it is stale** | Built; packaged qualification BLOCKED | Read (grep) + Docs |
| Cloud Sync (existing) | `src/server/sync/*` (11 files, 1,792 lines), `/api/sync`, `/api/cloud`; models `SyncOpReceipt`, `CloudDevice`, `DevicePairing`, desktop-only `SyncOperation`, `CloudLink`, `CloudRecordMap` | `tests/sync` 4 files | **One-way mirror of online orders plus three staff actions. Off in the desktop edition.** | Built, disabled | Read (listing) + Docs |
| **Sync V2 (offline two-way)** | **None.** No change log, tombstones, per-device document numbering or conflict rules exist in the schema | — | Touches invoicing, stock costing and day close | **Not built. Must not be claimed** | Read (schema grep) + Docs |
| Backup / restore | Desktop: automatic verified backups, `desktop-backup-rehearsal.ts`. Hosted: `scripts/ops/pg-backup.mjs`, `pg-restore.mjs`, `backup-drill.mjs`, `pitr-drill.mjs`, `db-verify.mjs` | `tests/ops`, `tests/desktop` | No hosted schedule, storage, key custody or rehearsal. `--roles-file` passes passwords as `psql -v` arguments (`backup-drill.mjs:107`) | Desktop complete at L2; hosted tooling only | Read |
| CI | `.github/workflows/ci.yml`: `sqlite`, `postgres` (16, 17), `web-e2e`, `web-e2e-postgres`, `desktop`, `desktop-macos` | — | Has never run on this tree (B-10) | Defined; not executed | Docs |
| Vercel remnants | `vercel.json` (daily cron), `VERCEL` branches in `env.ts`, `worker.ts`, `exportJobs.ts`, `scripts/prisma-generate-for-target.mjs`, `scripts/ensure-sqlite-client.mjs` | env-validation tests | Inert on Antideploy; a linked Vercel project may still build previews | Obsolete, present | Read (grep) |

## 4. Findings that affect Phase 2 planning

1. **Migrate-on-start (P1-32).** Safe in behaviour (committed history, fail-closed) and dangerous in operation: the
   database a container is pointed at is migrated without a separate approval step. With 8 migrations pending against
   the recorded production state, any deployment must use an isolated database until the restored-copy rehearsal
   passes. Options for the architectural review (none chosen, none implemented): keep as is with a code-enforced
   environment guard; require an explicit opt-in variable for migration; or move migration to a separate release step.
2. **No code-level staging/production separation on Antideploy.** This is the highest-value local change (WS-A3).
3. **Documentation drift.** `ARCHITECTURE.md` and `docs/cloud-sync-status.md` §3 are behind the code. Root-level status
   files (`PHASE2_COMPLETE.md`, `RC5-*.md` and others) describe earlier programmes and can be mistaken for current.
4. **The hosting record conflicts with the Phase 2 instruction.** Phase 1 documents and the 2026-11-14 manifest record
   an existing Antideploy app (`restora-website`) and Railway / Neon staging. The Phase 2 instruction says a fresh
   Antideploy account and that nothing may be assumed to exist. Treated as: nothing exists until the Owner says so
   (Decision P2-2).
5. **Only 6 `TODO` / "not implemented" markers in `src`.** Unfinished work is recorded in documents, not in the code.

## 5. Not audited this session

Line-by-line review of services, the security review list in the Phase 2 instruction §7.3, UI consistency, and any
runtime behaviour. They are done per workstream, before that workstream's change, and recorded in the implementation log.
