# Release readiness — Batch 5 (prepared 2026-10-27; NOT executed)

Nothing in this file was run on the 8 GB laptop unless a result is written next to it. Run it on the 16 GB / MacBook
machine from a bundle of `feat/production-hardening` (see "Continuing" at the end). Version stays `1.0.0-rc.4`; no
RC.5 build or installer without the Owner's go-ahead.

## 5.1 Automated gates — exact commands (from `package.json` and `.github/workflows/ci.yml`)

Run sequentially; record exit codes and pass / fail / skip counts.

| # | Gate | Command |
|---|---|---|
| 1 | Install | `npm ci` |
| 2 | Schema valid + client | `npx prisma validate && npx prisma generate` |
| 3 | SQLite migrations apply | `DATABASE_URL=file:./ci-deploy.db npx prisma migrate deploy` then `npx prisma migrate status` |
| 4 | SQLite drift | `npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url file:./ci-shadow.db --exit-code` (already run here: no difference) |
| 5 | Typecheck | `npm run typecheck` |
| 6 | Lint | `npm run lint` |
| 7 | Full SQLite suite | `npm test` (on ≤ 8 GB use shards: `npx vitest run --shard=1/4` … `4/4`) |
| 8 | Web build | `npm run build` |
| 9 | PostgreSQL: create DBs | `createdb aharos_deploy aharos_shadow aharos_test aharos_security` (local cluster; see `docs/postgres.md`) |
| 10 | PG migrations apply | `DATABASE_URL=$PG/aharos_deploy npm run db:pg:deploy` then `npx prisma migrate status --schema prisma/postgres/schema.prisma` |
| 11 | PG drift (committed) | `DATABASE_URL=$PG/aharos_deploy npx prisma migrate diff --from-migrations prisma/postgres/migrations --to-schema-datamodel prisma/postgres/schema.prisma --shadow-database-url $PG/aharos_shadow --exit-code` |
| 12 | PG drift (deployed) | `npx prisma migrate diff --from-url $PG/aharos_deploy --to-schema-datamodel prisma/postgres/schema.prisma --exit-code` |
| 13 | PG client + typecheck | `npx prisma generate --schema prisma/postgres/schema.prisma && npm run typecheck` |
| 14 | PG security / money / concurrency | `TEST_DATABASE_URL=$PG/aharos_security npx vitest run tests/api/security.test.ts tests/api/routes.test.ts tests/auth tests/domain/org-isolation.test.ts tests/domain/payment-balance.test.ts tests/domain/idempotency-refunds.test.ts tests/domain/webhook-tenant.test.ts tests/domain/webhooks-reconciliation.test.ts tests/domain/pos-backend.test.ts tests/domain/reservation-concurrency.test.ts tests/db` |
| 15 | PG — this pass's files | `TEST_DATABASE_URL=$PG/aharos_security npx vitest run tests/domain/gateway-refunds.test.ts tests/domain/discount-policy.test.ts tests/api/discount-policy-routes.test.ts tests/domain/split-billing.test.ts tests/domain/payment-hardening.test.ts tests/domain/rfq.test.ts tests/domain/reservation-lifecycle.test.ts` |
| 16 | PG full suite | `TEST_DATABASE_URL=$PG/aharos_test npx vitest run` |
| 17 | Restore SQLite client after PG runs | `npx prisma generate` |
| 18 | Web E2E | `npx playwright install chromium && npm run e2e && npm run e2e:investor && npm run e2e:acceptance` |
| 19 | Desktop build + E2E | `npm run desktop:build && npm run desktop:e2e` (desktop.spec / starter.spec now confirm the first-run recovery codes) |
| 20 | Desktop package check | `npx electron-builder --dir --publish never && npm run desktop:verify` |

Restaurant-day integration is inside #7 / #16 (`tests/integration/restaurant-day.test.ts`, `tests/qa/restaurant-day.test.ts`).
Financial integrity: `tests/domain/payment-hardening.test.ts`, `gateway-refunds.test.ts` (both call
`findFinancialViolations`).

## 5.2 Upgrade rehearsal (RC.4 → this schema) — synthetic or authorized disposable copies only

Never the live database under `%APPDATA%\Aharos`.
1. Make a disposable RC.4-shaped database: a fresh SQLite file migrated to `20261031100000_supplier_rfq` (copy
   `prisma/migrations` without the new folder into a temp dir, `applyMigrations` as `tests/desktop/migrator.test.ts`
   does), then seed with `npm run db:seed:demo-cafe` against it.
2. Take a verified backup with the app's own code (`createVerifiedBackup`); keep its SHA-256.
3. Start the new build against the copy: the migrator applies `20261101100000_gateway_refunds_discount_policy`
   (two `CREATE TABLE`s, additive). Check `GET /api/health/ready` reports `migrations: "ok"` (it compares against `EXPECTED_MIGRATION`).
4. Interrupted migration: kill the process during step 3 on another copy; restart; the migrator must finish or roll
   back through `desktop/runtime/upgrade.ts` (covered by `tests/desktop/upgrade-restore.test.ts`; repeat by hand once).
5. Repeat startup twice: no further migration, same data counts (orders, payments, refunds, stock ledger).
6. Recovery: restore the step-2 backup through the app; compare SHA-256 and counts.
7. Installer replacement and first-launch timing: from `logs/startup.jsonl` on the test Windows machine.

## 5.3 Windows desktop acceptance (clean VM + existing install)

Clean install; upgrade over RC.4; launch; first run shows the 10 recovery codes and "Open RESTORA" stays disabled until
confirmed; sign in; redeem one recovery code (works once); offline operation (unplug network: counter sales, KOT, cash
payment); backup now + second copy to a USB drive + pull the drive mid-copy (copy fails, local backup listed); restore;
uninstall / reinstall keeps the data folder; kill the app mid-order and relaunch (order and payment state intact);
renderer crash recovery (Task Manager → end the GPU / renderer process: the page reloads; a 4th time in 5 minutes
shows the "keeps stopping" message).

## 5.4 Real hardware (Epson USB receipt printer, cash drawer)

Receipt layout (₹ glyph, GST lines, part-paid), kitchen ticket, drawer kick on cash only, printer off → job FAILED and a
retry prints once, reconnection, no duplicate print on double click, failed print recoverable from the print queue.
None of this is marked passed without the hardware.

## 5.5 Readiness matrix

| Requirement | Evidence | Status | Severity if failing | Blocking | Owner | Retest |
|---|---|---|---|---|---|---|
| Gateway refunds outside DB transactions, recoverable | gateway-refunds.test.ts 12 passed (SQLite) | IMPLEMENTED / NOT VERIFIED on PG | P0 | yes (PG #15) | dev | gate 15 |
| Refund reason required, audited | gateway-refunds + 34 regression files (SQLite) | VERIFIED (SQLite) | P1 | no | dev | gate 7 |
| Discount limits (5 / 20 / 100, enforced by default) | discount-policy.test.ts 20 + discount-policy-routes 5 passed | VERIFIED (SQLite); PostgreSQL NOT VERIFIED | P1 | — | — | gate 15 |
| RFQ charge allocation | rfq.test.ts 18 passed; ui/rfq 5 passed | VERIFIED (SQLite + jsdom) | P1 | no | dev | gates 7, 15 |
| Migration 20261101100000 on PostgreSQL | generated by schema diff; not applied to PG | IMPLEMENTED / NOT VERIFIED | P0 | yes | dev | gates 10–12 |
| Backup orphan on full disk | durable.test.ts 9 passed, fails on old code | VERIFIED | P1 | no | dev | gate 7 |
| Renderer crash reload | policy unit test; Electron not run | IMPLEMENTED / NOT VERIFIED | P2 | no | dev | 5.3 |
| Owner recovery | 25 tests | VERIFIED (SQLite) | P0 | no | dev | gates 7, 14, 19 |
| Lost-codes support tool | procedure written; tool does not exist | BLOCKED | P2 | no | vendor | — |
| Full SQLite suite | not run (RAM) | NOT RUN | P0 | yes | dev | gate 7 |
| Full PostgreSQL suite | not run | NOT RUN | P0 | yes | dev | gate 16 |
| Web build + E2E | not run | NOT RUN | P0 | yes | dev | gates 8, 18 |
| Desktop build + E2E + package | not run | NOT RUN | P0 | yes | dev | gates 19, 20 |
| Upgrade rehearsal RC.4 → new schema | procedure 5.2 | NOT RUN | P0 | yes | dev | 5.2 |
| Clean Windows install | no VM here | BLOCKED (hardware / VM) | P0 | yes | Owner / dev | 5.3 |
| Printer / drawer | no hardware here | BLOCKED (hardware) | P1 | yes for go-live | Owner | 5.4 |
| SBI UPI live payments and refunds | merchant onboarding; refund idempotency unknown | BLOCKED (external) | P0 for online pay | yes for online pay | Owner / SBI | — |
| Visual review of new and changed screens | jsdom only | DEFERRED | P2 | no | dev + Owner | browser pass |

RESTORA is **not** production-ready on this evidence: gates 7–20 and 5.2–5.4 have not run.

## Continuing on the stronger machine

1. Bundle: `git bundle create restora-hardening.bundle feat/production-hardening` (from this worktree), copy it over,
   `git clone restora-hardening.bundle restora && cd restora && git checkout feat/production-hardening`.
2. Check the HEAD matches the hash in `README-HARDENING-TRANSFER.md` next to the bundle (`git rev-parse HEAD`).
3. Run gates 1–20 in order; then 5.2; record each command, exit code and counts in a new dated section of
   `progress.md`. Never mark a gate passed from an empty output or an interrupted run.
