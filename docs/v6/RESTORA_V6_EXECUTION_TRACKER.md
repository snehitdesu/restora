# RESTORA V6 execution tracker

Updated 2026-11-13.

| Stage | Work item | Pri | Status | Code | Tests authored | Tests executed | Browser | Blockers / approvals |
|---|---|---|---|---|---|---|---|---|
| 0 | Environment + interrupted-work recovery | — | Verified | — | — | — | — | — |
| 1 | Inventory, architecture, plans (11 docs in `docs/v6/`) | — | Implemented | — | — | — | — | Owner review of decisions D-1..D-3 |
| 2 | Business day unification (D-1) — increment 1 | P0 | Verified (automated, SQLite + PostgreSQL) | Yes | Yes (2 files, 53 tests) | Yes | No (no screen flow yet) | Owner-approved 2026-11-13; spec `BUSINESS_DAY_SPECIFICATION.md` |
| 2 | Tenant-scope comment fix + static test (SEC-V6-01) | P0 | Ready | — | — | — | — | — |
| 3b | KOT Printing Intelligence & Readability (approved 2026-11-13; spec written, defects KOT-D1..D5 identified) | P1 | Not started (after increment 2 commit) | — | — | — | — | Physical print needs printer hardware (increment 17) |
| 3c | Printer-aware print architecture, 58 mm + 80 mm (approved 2026-11-13; recorded, KOT spec §8) | P1 | Not started. Depends on: increment 2 commit → 3b → 3c; feeds increment 8 (templates) and 17 (hardware) | — | — | — | — | No printer package without approval; physical print needs devices (B-20) |
| 3 | Cashier least privilege (B-11) | P0 | Investigating | — | — | — | — | — |
| 3 | Hosted Owner (B-01) | P0 | Blocked by owner approval | — | — | — | — | Owner runs the bootstrap |
| 6b | Better Auth unified authentication (mandatory V6, queued 2026-11-14) | P0 | Queued: assessment (docs) → Owner approval → implementation. Depends on 4 (tenant test), 5 (least privilege), 6 (setup / recovery baseline); desktop sign-in on 16 (Cloud Mode) | — | — | — | — | Package install needs Owner approval; npm version to pin at approval |
| 4 | Customer token — increment 2 | P1 | **Verified** (L2 SQLite, L3 PostgreSQL, L4 browser); committed locally (feat(token), after `1a682d4`) | Yes | Yes (`order-token` 16, `token-business-day` 9, TOK-08..10, TOKEN-001) | Yes | Yes (TOKEN-001 + full suite 159/159) | Round-send retries on PostgreSQL: fixed in increment 3 (20/20) |
| 4 | Per-outlet KOT counter (ACC-D3) | P0 | In progress (uncommitted) | Yes | No | No | — | PostgreSQL run (approved) |
| 6 | Bill / receipt template editor | P1 | Not started | — | — | — | — | — |
| 7 | Forecasting | P1 | Not started | — | — | — | — | — |
| 8 | Roster ACC-D4 | P1 | Not started | — | — | — | — | PostgreSQL build (approved) |
| 10 | Razorpay / SBI / Zomato / Swiggy | P2 | Blocked by external dependency (live); internal work not started | — | — | — | — | Register |
| 11 | Desktop Cloud Mode + sync | P1 | Not started | — | — | — | — | — |
| 12 | Durable exports / jobs / backups | P1 | Not started | — | — | — | — | Storage + scheduler (Owner) |
| 13 | Hardware | P2 | Blocked (hardware) | — | — | — | — | Devices |
| 16 | Fable sessions | — | Blocked (people) | — | — | — | — | Owner runs them |

## Evidence log

| Date | Check | Command | Result |
|---|---|---|---|
| 2026-11-13 | Free RAM before work | `Get-CimInstance Win32_OperatingSystem` | 3.84 GB: below floor; nothing run |
| 2026-11-13 | Increment 1 type check | `npx tsc --noEmit` | exit 0 |
| 2026-11-13 | Increment 1 new tests (SQLite) | `vitest run tests/domain/business-day-calendar.test.ts tests/db/business-day-rules.test.ts tests/db/token-business-day.test.ts` | 37 + 16 + 9 passed |
| 2026-11-13 | Increment 1 regression, 117 affected files (SQLite) | `vitest run <117 files>` | exit 0: 117 files, 1,972 passed, 7 skipped |
| 2026-11-13 | PostgreSQL 16 (disposable, RestoraTestVM binaries read-only) migrations | `migrate deploy`, `migrate status`, `migrate diff --from-migrations` | applied; up to date; "No difference detected" |
| 2026-11-13 | Same 117 files on PostgreSQL | `TEST_DATABASE_URL=… vitest run <117 files>` | exit 1: 115 files passed, 1 skipped (desktop-only), 1,933 tests passed, 45 skipped, **1 failed: TOK-GAP-3**, a GAP test asserting the old shared `kot_number_seq` defect; it fails because the uncommitted per-outlet KOT counter fixes ACC-D3. To be rewritten in the token increment. All business-day tests passed on PostgreSQL |
| 2026-11-13 | Increment 2 session recovery (after `/login` interruption) | `git status`, process list, temp-dir search | HEAD `1a682d4`, branch `feat/password-recovery`; 32 modified + 9 new token files intact. No vitest/postgres process left running. **The interrupted SQLite background run left no recoverable output: result unknown, treated as not run.** No disposable PG data dir left behind |
| 2026-11-13 | Free RAM before Increment 2 verification | `Get-CimInstance Win32_OperatingSystem` | 2.66 GB, then 2.21 GB: below the 4 GB floor; SQLite, PostgreSQL, type check and Playwright deferred |
| 2026-11-13 | KOT printing inspection (work item 3b) | read `kot.ts`, `printing.ts`, `escpos.ts`, `html.ts`, `orders.ts`, `cart.ts` | KOT-D1 no grouping (1 printed line per order line); KOT-D2 no round marking; KOT-D3 no void print after cancel; KOT-D4 layout; KOT-D5 non-ASCII dropped. Rounds already get separate KOTs |
| 2026-11-13 | Scope addition recorded: 58 / 80 mm printer support and printer-aware architecture (3c) | plan, acceptance criteria, inventory, tracker, KOT spec §8 | Recorded only; no code changed. Order confirmed by the user: increment 2 verification and commit → 3b (consolidation + readability) → 3c, each separately reviewable |
| 2026-11-13 | Increment 2 type check | `npx tsc --noEmit -p .` | exit 0 |
| 2026-11-13 | Increment 2 full suite (SQLite) | `node scripts/ensure-sqlite-client.mjs && npx vitest run` | exit 0: 289 files passed, 1 skipped (PostgreSQL-only); 3,532 tests passed, 13 skipped, 0 failed; 804 s. Token suites: `order-token` 17/17, `token-and-bill` 13/13 (TOK-08..10 replace TOK-GAP-1..3), `kot-concurrency` 3/3, `token-business-day` 9/9 |
| 2026-11-13 | PostgreSQL run held | `Get-CimInstance Win32_OperatingSystem` | 3.32 GB free: below the 4 GB floor; script `pg-run-inc2.sh` ready (upgrade-path seed check, fresh migrate/status/diff, 170 files) |
| 2026-11-13 | Increment 2 on PostgreSQL 16 (disposable, pg-native read-only; data dir deleted after) | `pg-run-inc2.sh` | Upgrade path PASS: previous-release DB with tickets 41/57 (outlet A) and 58 (outlet B) → `order_tokens` migration seeds KOT counters 57 and 58, no tokens on old orders. Fresh `migrate deploy` + `status`: up to date. `migrate diff`: **output not captured** (script printed only the last, blank line); to re-run. vitest, 170 files: exit 1, 168 files passed, 1 skipped; 2,434 tests passed, 54 skipped, **1 failed**: `order-token` "20 concurrent later rounds (SERIALIZABLE path)": 1 of 20 round-sends exhausted its retries (serialization conflict on the outlet KOT counter row, would be HTTP 503); no duplicate or missing KOT numbers. All other token and KOT tests passed, including 50 concurrent confirmations and two restaurants in parallel |
| 2026-11-13 | Increment 2 browser suite (production build, SQLite) | `npm run build && npx playwright test` | build exit 0; Playwright exit 0: **159 passed** (158 + TOKEN-001), 0 failed, 0 flaky, 22.7 min. Before the run, two UI regressions in the uncommitted token work were fixed: the KDS ticket accessible name (token moved to `aria-describedby`; 4 existing specs address tickets by `KOT n, <label>`) and the outlet dialog (token prefix in its own "Order tokens" group; "Business day" group restored) |
| 2026-11-13 | Owner decision on the PostgreSQL round-send finding | question in session | "Fix now, two commits": increment 2 commits without the 20-concurrent-rounds test; increment 3 (KOT number outside the order transaction on PostgreSQL) adds it with zero failures required |
| 2026-11-14 | Increment 3 type check | `npx tsc --noEmit -p .` | exit 0 |
| 2026-11-14 | Increment 3 full suite (SQLite) | `node scripts/ensure-sqlite-client.mjs && npx vitest run` | exit 0: 289 files passed, 1 skipped; 3,533 tests passed, 13 skipped, 0 failed (`order-token` 18/18, incl. 20 concurrent rounds and the rollback-gap test) |
| 2026-11-14 | Increment 3 on PostgreSQL 16 (disposable, pg-native read-only; data dir deleted after) | `LABEL=inc3 pg-run.v2.sh` | Upgrade path PASS (KOT counters 57 / 58, no tokens on old orders); fresh `migrate deploy` + `status` up to date; `migrate diff`: **No difference detected**. vitest, 170 files: exit 0, 169 passed, 1 skipped; 2,436 tests passed, 54 skipped, **0 failed**. 20 concurrent round-sends at one outlet: **20/20** (was 19/20); 50 concurrent confirmations 50/50; rollback leaves no token gap, a KOT gap on PostgreSQL only (by design) |
| 2026-11-14 | Finding OBS-V6-01 (not fixed; pre-existing) | read of the inc3 PostgreSQL log | Commit-time SSI conflicts between concurrent rounds of different orders (documented residual, retried by `runInTx`: 11 in the round test, all absorbed) are logged by `db/client.ts` as `WARN db_error` and counted in `restora_db_errors_total` instead of as serialization conflicts. Candidate for the reliability / observability work |
| 2026-11-14 | Increment 3 committed | `git commit` | `42b810b` (local only, not pushed) |
| 2026-11-14 | Better Auth read-only architecture audit (no package, no auth code changed) | read `package.json`, `prisma/schema.prisma`, `src/server/auth/*`, `src/middleware.ts`, `desktop/main/main.ts`, `src/server/sync/device.ts`; Better Auth docs (1.7.x per docs index; npm page 403, version unverified) | Desktop = **Electron 44.5.1** running the bundled Next.js 15.5 server on 127.0.0.1 with a local SQLite file and per-install `AUTH_SECRET` (offline login is local today). Auth = own opaque session tokens (SHA-256 stored), bcryptjs, staff PIN terminal sessions, step-up re-auth, recovery codes, Owner recovery key; Cloud Mode devices use bearer tokens (`CloudDevice`, `DevicePairing`). Better Auth: password in `account` table (scrypt default; custom `verify` hook), session token storage hashing not stated, Prisma adapter is a separate package and the CLI only generates schema, official Electron plugin = system browser + deep link (no offline support stated), organization plugin roles owner/admin/member. Risks recorded under row 6b |
