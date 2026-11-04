# Release qualification after Stage A6 (A7), 2026-11-04

Written at `4a74388`; `engineering/mega` is now at `a5c6406` (= `origin/engineering/mega`; application code unchanged,
only `ci.yml` and docs). The local PostgreSQL qualification below ran on `a5c6406`.
**Release verdict: NO-GO. Not production-ready.**
Nothing here was merged, deployed, packaged, signed or installed. The live Coders' Cafe database was not touched.

Labels: **executed** = run by the agent with the result shown; **not run** = not executed; **agent browser** =
headless Chromium driven by the agent (not a human); **human** = owner sign-off (none given yet).

## P0 PostgreSQL qualification: PASSED LOCALLY ON WINDOWS; GitHub Linux CI still BLOCKED (billing)

Summary (details in "Local PostgreSQL qualification on Windows" below):

| Environment | Status |
|---|---|
| Local Windows, PostgreSQL 16.14, Node.js 22.23.4, commit `a5c6406` | **Passed locally on Windows**: production-path database deploy, migration status, both drift checks, PostgreSQL typecheck, lint, security / concurrency suite, full suite, production build and the full browser E2E suite (143 passed, 0 failed, 0 skipped) |
| GitHub Actions `ci.yml` on Linux (`postgres`, `web-e2e-postgres`) | **Blocked**: run 41701120666 was refused by account billing and no job executed. The owner has not authorized any spending. |

Local Windows success is not equivalent to the GitHub Linux CI run. The text below records the CI history.

- `.github/workflows/ci.yml` triggers on push to `main`, `pull_request` and `workflow_dispatch`. A push to
  `engineering/mega` alone does **not** start it.
- `engineering/mega` was pushed (fast-forward to `4a74388`). Whether a run exists is **unknown**: the repository is
  private (unauthenticated API returns 404), `gh` is not installed, and tokens are not taken from credential stores.
  No run was started by the agent.
- To start it: GitHub › repository › **Actions** › workflow **ci** › **Run workflow** › branch `engineering/mega` ›
  Run. Watch job **PostgreSQL 16 (production path)** (migrate deploy, drift checks, PG typecheck, security and
  concurrency suites, full suite) and **web-e2e-postgres**. Alternatively install GitHub CLI and run
  `gh auth login`, then the agent can dispatch and monitor it.
- Until that job passes, Stage A stays **partially complete**.

### Update 2026-11-04: run 41701120666 not started (GitHub Actions billing)

The owner dispatched `ci` on `engineering/mega`. GitHub refused to start the jobs: "recent account payments have failed
or your spending limit needs to be increased". The repository `snehitdesu/restora` is owned by a personal account (type
User), so the restriction is that account's GitHub billing (a failed payment, or included private-repository minutes used up
with a $0 Actions budget). It is not caused by the workflow. No runner started and no job executed, so **PostgreSQL is still
unqualified on GitHub Linux CI** (it was later qualified locally on Windows; see below). The agent cannot see the run or the billing (the repository is private and there is no authenticated `gh`),
and billing is not changed on the owner's behalf.

Owner action: https://github.com/settings/billing (payment method, failed payments, Actions usage, budgets / spending
limit). Rough billed minutes per full run on a private repository:
- Linux jobs: about 120 billed minutes.
- Windows desktop: about 40 minutes × 2.
- Two macOS jobs: about 40 minutes × 10 each, so most of a full run's cost.

A manual run with `scope = qualification` (D-43) skips only the macOS jobs. The `full` scope still runs everything,
and `main` and pull requests always run in full.

### Local PostgreSQL qualification on Windows (2026-11-04)

**Status: Passed locally on Windows.** Run by the agent under the owner's zero-billing "Option A" approval. No GitHub
runner was used, no software was installed, and no GitHub setting or billing was changed.

- **Commit:** `a5c6406fae00ac71a9f8028b49d4cf9131aaca4b`. This is `engineering/mega` = `origin/engineering/mega`, and
  its application code is identical to `4a74388`; only `ci.yml` and docs differ.
- **Worktree:** a disposable detached worktree `C:\Users\cheta\Documents\restora-worktrees\qual-pg-a5c6406`, with
  `npm ci` run under Node 22 (exit 0, lockfile verified). The development worktree was not touched.
- **PostgreSQL 16.14** (native Windows binaries already on the machine in `RestoraTestVM\tools\runtime\pg-native`).
  - A new cluster in `C:\Users\cheta\RestoraTestVM\scratch-db\pgdata-qual-a5c6406`.
  - It listens on 127.0.0.1:55433 only, with server `timezone=Asia/Kolkata` and a random throwaway password.
  - Every database was fresh: `aharos_deploy`, `aharos_shadow`, `aharos_security`, `aharos_test`, `aharos_e2e`,
    `aharos_e2e_r1`.
  - It never touched the live Coders' Cafe database.
- **Node.js 22.23.4** (npm 10.9.9), matching CI's Node 22.
- **Memory rule:** at least 6 GB free RAM before every heavy stage. Two attempts were paused for low memory and resumed
  later. Nothing was skipped to get a pass.

| Stage | Command (same as `ci.yml` job `postgres` / `web-e2e-postgres` unless noted) | Exit | Result |
|---|---|---|---|
| S01 | `initdb` + `pg_ctl start` (127.0.0.1:55433, `timezone=Asia/Kolkata`, scram-sha-256, random throwaway password) | 127 | Server started and listening. The exit code came from a final `pg_isready` call, which is not in the bundled binaries. |
| S01b | `CREATE DATABASE` ×4 via `prisma db execute` (no `createdb` in the bundle; CI uses `createdb`) | 0 | Four fresh databases; connectivity OK |
| S02 | `DATABASE_URL=…/aharos_deploy npm run db:pg:deploy` | 0 | All migrations applied |
| S03 | `npx prisma migrate status --schema prisma/postgres/schema.prisma` | 0 | Database schema is up to date |
| S04a | `prisma migrate diff --from-migrations … --shadow-database-url … --exit-code` | 0 | No difference detected |
| S04b | `prisma migrate diff --from-url …/aharos_deploy … --exit-code` | 0 | No difference detected |
| S05a | `npx prisma generate --schema prisma/postgres/schema.prisma` | 0 | PostgreSQL client generated |
| S05b | `npm run typecheck` (against the PostgreSQL client) | 0 | Clean |
| S06 | `npm run lint` | 0 | No warnings or errors |
| S07 | `npx vitest run` with the security / tenant-isolation / payments / idempotency / concurrency / Decimal file list from `ci.yml` (`TEST_DATABASE_URL=…/aharos_security?connection_limit=10`) | 0 | **39 files passed, 1 skipped; 723 tests passed, 14 skipped, 0 failed** |
| S08 | `npx vitest run` (full suite, `TEST_DATABASE_URL=…/aharos_test?connection_limit=10`) | 0 | **271 files passed, 6 skipped; 3,250 tests passed, 105 skipped, 0 failed** (17 min) |
| S09 | `npm run db:pg:schema && npx prisma generate --schema prisma/postgres/schema.prisma && DATABASE_URL=…/aharos_e2e npx next build` | 0 | Production build against PostgreSQL |
| S11 (first run) | `E2E_DATABASE_URL=…/aharos_e2e npx playwright test` | — | **Interrupted, not counted.** Claude Code stopped it for low system memory after 105 passed and 0 failed. |
| S11r | `E2E_DATABASE_URL=…/aharos_e2e_r1 npx playwright test` (fresh empty database; existing `playwright.config.ts`; `next start` of the S09 build) | 0 | **143 passed, 0 failed, 0 skipped** (21.3 min) |

**Skipped tests** in S07 and S08 skip by design on PostgreSQL (SQLite / desktop-engine tests, SQLite backup and restore,
the per-run SQLite test database), except one POSIX-path `shell-policy` test, which skips on Windows. S07: `auth/bootstrap` 8,
`append-only` 2, `setup-completed-backfill` 3, `decimal-precision` 1. S08 additionally:
- desktop sync 39, desktop backup 9, `upgrade-restore` 8, `migrator` 8, `durable` 5;
- first-run 3 + 3, `test-database-isolation` 3, `desktop-edition-routes` 3;
- `coders-cafe-menu-import` 7, the restaurant-day suites 1 + 1, `shell-policy` 1.

The PostgreSQL-only tests that SQLite skips ran here: `common-qr`, `guest-checkout-concurrency`, the real-server
`decimal-precision` cases and the `append-only` triggers. The "ERROR unhandled API error" lines in the S07 and S08
logs come from tests that deliberately check error classification, and those tests passed.

**Differences from GitHub Linux CI:**
- Windows 11 instead of Ubuntu.
- Native PostgreSQL 16.14 instead of the `postgres:16` container.
- Port 55433 and a random password instead of 5432 and `aharos`.
- Databases created with `prisma db execute` instead of `createdb`; the cluster was initialised with `--locale=C`.
- The full suite ran with Vitest's default worker count.
- Linux-only behaviour, such as case-sensitive paths and `playwright install --with-deps`, is **not** covered.
- `RATE_LIMIT_STORE=database` was not set, so the database-backed lookup limit is still unverified on PostgreSQL.

**Evidence:** `C:\Users\cheta\RestoraTestVM\evidence\2026-11-04-qual-pg-a5c6406\` holds:
- `steps.tsv`: every stage with exit code, start and finish times (UTC; the hand-written S11 `INTERRUPTED` row is in IST)
  and free RAM before it.
- One log per stage, with the password masked.
- `S11r-mem.tsv`: a memory trace every 15 s, lowest 4.88 GB free.
- `S11r-artifacts`: the HTML report and results.
- `S11-partial`: the interrupted first run.

**Cleanup:**
- The disposable PostgreSQL is stopped, ports 55433 and 3210 have no listener, and no qualification process is left.
- The disposable worktree and PostgreSQL data directory are **kept** until the owner has reviewed the results.
- Nothing was committed or pushed by this qualification.

**Still not covered:**
- GitHub Linux CI (blocked by billing).
- Windows desktop build, E2E and packaged-app verification. This needs the test VM; it must not run on the Coders' Cafe
  host, and the VM's licence has expired.
- macOS arm64 and x64 (needs a Mac).
- Human desktop sign-off (P1).

## P1 Human desktop sign-off: PENDING (human)

Checklist: `STAGE_A_ACCEPTANCE.md` (human section). The installed RC.5 contains none of Stage A and an engineering build
must not be installed into Coders' Cafe, so the sign-off needs either the test VM (`RESTORA-Test-Win11`) or a future
approved release candidate. Agent browser inspection of 10 roles is recorded there and is **not** human approval.

## P2 Remaining Stage A findings: classified (no code change)

| Finding | Classification | Basis |
|---|---|---|
| Desktop rate-limit counters in memory, reset on restart | Later-stage requirement | Stage A plan; `RATE_LIMIT_STORE=database` exists for hosted |
| Customer profile by id readable with `customer.view`; exact phones tryable slowly (60 / 10 min / user) | Approved design | D-39, D-40 |
| Admin and Area manager hold `staff.manage` | Approved design | D-33 |
| BUG-08..BUG-18 | See `BUG_REGISTER.md` (BUG-18 fixed in `4a74388`) | — |

## P3 Payment correctness: reviewed and executed on mock providers (SQLite)

Reviewed (read-only) in `src/server/services/payment.ts`, `webhooks.ts`, `paymentRecovery.ts`:
- Payment creation is idempotent on `(organizationId, idempotencyKey)` and handles the unique-violation race.
- Verification refuses an amount or provider-reference mismatch, raises a `RECONCILIATION_MISMATCH` anomaly and does not
  send the order.
- Refunds are append-only. They are capped at the refundable amount, minus any gateway refunds still pending. The
  idempotency key is bound to the payment and amount, and the reason is required.
- Gateway refunds are never called inside a DB transaction, and a stale PENDING refund counts as UNKNOWN.
- Webhook replays are blocked by the `WebhookEvent` unique key, which is namespaced by tenant.

SBI UPI: the adapter is **not implemented** and refuses every callback (401). The env warnings say so. **Not production-ready.**

Executed: 28 files (payment, split billing, refunds, recovery, webhooks/reconciliation, SBI fail-closed, UPI emulator,
settlement concurrency, sessions, staff PIN, re-auth, backup/restore) — **369 passed, 0 failed** on SQLite.
On PostgreSQL: the payment, refund, webhook, settlement, session, PIN and re-auth files also ran in the local Windows full
suite (P0, S08, 0 failed; passed locally on Windows, not GitHub Linux CI); the SQLite-only backup and upgrade-restore
files skip there. Not run: any live gateway (never, by policy).

## P4 RBAC, authentication, sessions: reviewed, no defect found

- Session tokens are random, only a SHA-256 hash is stored, and the cookie is httpOnly, sameSite=lax and secure in
  production.
- Sessions have a 15-minute idle timeout that is revoked on the server, plus an absolute expiry.
- A password change revokes the user's other sessions, a password set or reset revokes all of them, and deactivating a
  user revokes all of theirs.
- Step-up re-auth is a server-side grant scoped to one action, with a 5-minute TTL.
- A role change takes effect on the next request (T4j, executed in A6). Revoking a membership does not end sessions,
  but no access remains, because the access context is rebuilt per request.
- Route authorization is always enforced in production (A4), and every route is declared.
- Not reviewed in this pass: login lockout and brute-force thresholds beyond the existing tests.
- Not proposed: MFA and new step-up scopes. These need a design and owner approval first, per instruction.

## P5 Reliability and operations: partial

Executed: the backup, backup-schedule, upgrade-restore and backup-health suites (included in the 369 above).
Open gaps: PostgreSQL-path behaviour on GitHub Linux CI (blocked; passed locally on Windows, P0),
`RATE_LIMIT_STORE=database` on PostgreSQL (not set in the local run, so unverified), and a persistent rate-limit store on
the desktop (later stage). A restore
drill on the test VM is not run.

## P6 Feature hardening (reservations, forecasting, RFQs): NOT STARTED

## P7 UI polish: NOT STARTED (beyond BUG-18)

## P8 Release qualification: BLOCKED

PostgreSQL passed locally on Windows (P0). Still missing: the GitHub Linux CI pass (blocked by billing), human sign-off (P1), the headed `/lock` / discount smoke and the PG items in
`RELEASE_READINESS.md`, and owner approval to merge or publish an RC. No release candidate is published.
