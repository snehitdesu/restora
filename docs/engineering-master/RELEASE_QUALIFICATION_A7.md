# Release qualification after Stage A6 (A7), 2026-11-04

Written at `4a74388`; `engineering/mega` is now at `2d7e64d976a63f6dd90d4e555d2afd9463158ebb` (= `origin/engineering/mega`;
application code unchanged since `4a74388`, only `ci.yml` and docs). The local PostgreSQL qualification below ran on `a5c6406`.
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
- `RATE_LIMIT_STORE=database` was not set in this run. It was qualified separately on 2026-11-04 (see "PostgreSQL
  database-backed rate limit" below); simultaneous HTTP lookups at the limit passed later (see "Final rate-limit
  concurrency qualification").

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
- The Windows desktop build, E2E and packaged-app checks were later run on the unpacked build (see "Windows desktop
  qualification" below). Still not covered: the installer and the test VM (install, upgrade, offline, restore drill). The
  VM's licence has expired, and installers must not run on the Coders' Cafe host.
- The real Epson TM-T88V printer and the cash drawer.
- macOS arm64 and x64 (needs a Mac).
- Human desktop sign-off (P1). See the later sections for the owner walkthrough (MC-01 to MC-15) and HA-S4.

### Windows desktop qualification, unpacked build (2026-11-04)

**Status: Passed locally on Windows (desktop, unpacked).** This is automated qualification only. It is not installer, test
VM, real-printer, GitHub Linux CI or human acceptance qualification.

- **Commit:** `2d7e64d976a63f6dd90d4e555d2afd9463158ebb` (application code identical to `4a74388` / `a5c6406`).
- **Worktree:** a disposable detached worktree `C:\Users\cheta\Documents\restora-worktrees\qual-desktop-2d7e64d`, using
  Node.js 22.23.4. The development worktree was not used.
- **Memory rule:** at least 6 GB free RAM before every heavy step. One start of `desktop:build` was blocked at 5.93 GB and
  ran after RAM recovered. The lowest free RAM traced during D03–D05 was 6.34 GB; the build (D02) was only checked before
  it started.
- **Live-data protection:** a read-only SHA-256 fingerprint of every file in `%APPDATA%\Aharos`, taken before and after,
  plus the installed `C:\Program Files\Aharos` executables.

| Step | Command | Exit | Result |
|---|---|---|---|
| D01 | `npm ci` | 0 | Dependencies installed |
| D02 | `npm run desktop:build` | 0 | Next standalone payload built. Secret scan "clean (0 .env value(s) checked)": the disposable worktree has no `.env`, so there were no `.env` values to compare. |
| D03 | `npx playwright install chromium && npm run desktop:e2e` | 0 | **12 passed, 0 failed, 0 skipped** (4.1 min). Each spec uses a temporary `AHAROS_DATA_DIR`; test 1 asserts the app's `userData` is that folder. |
| D04 | `npx electron-builder --dir --publish never` | 0 | Unpacked app in `dist-desktop\win-unpacked` only. No installer, nothing published. The executable is `NotSigned` (no certificate configured). |
| D05 | `npm run desktop:verify` | 0 | **42 / 42 packaged-app checks passed** |

- **Desktop E2E covers:** first run; a POS order through KOT and the kitchen display to payment; the Printers screen; USB
  KOT and receipt printing **through a print double**, not a real printer; every desktop menu entry; renderer and IPC
  isolation; permissions through the desktop shell and logout; restart with a verified automatic backup; Owner-only
  restore; security headers / CSP; and the two Coders' Cafe starter tests.
- **Package verification covers:**
  - all 6 Electron fuses as expected, and the install secret protected by DPAPI;
  - upgrade from a synthetic previous-release database: migrations applied, verified pre-migration backup, Owner sign-in,
    restaurant rows unchanged;
  - a second launch on the same data folder exits;
  - a hard kill and restart, with database integrity OK afterwards;
  - a simulated restaurant day (13 checks);
  - first run, including a run killed before the key store was saved;
  - `ELECTRON_RUN_AS_NODE`, `NODE_OPTIONS --require`, `--inspect` and `--remote-debugging-port` all refused;
  - a tampered `app.asar` rejected.
- **Live data unchanged:**
  - `%APPDATA%\Aharos`: 194 files, 46,665,179 bytes, both before and after. **0 added, 0 removed, 0 modified**, and the
    two CSV snapshots are byte-identical.
  - The installed `Aharos.exe` and `Uninstall Aharos.exe` (rc.5) have identical SHA-256 hashes before and after.
  - RC.5 was not running when checked before and after the runs (not monitored continuously).
- **Not tested:** the real Epson TM-T88V printer and the cash drawer, the installer, the test VM, offline behaviour and a
  restore drill.
- **Evidence:** `C:\Users\cheta\RestoraTestVM\evidence\2026-11-04-desktop-2d7e64d\` holds `steps.tsv`, the D01–D05 logs, memory traces,
  `D03-artifacts`, `D03-temp-data-dirs.txt`, `appdata-before.csv`, `appdata-after.csv`, `appdata-comparison.txt`
  and `installed-app-before.txt` / `installed-app-after.txt`.

### PostgreSQL database-backed rate limit (2026-11-04)

**Status: Passed locally on Windows.** Simultaneous HTTP lookups at the limit were not covered by this run (unverified
at the time); they passed later in "Final rate-limit concurrency qualification".

- **Commit:** `2d7e64d`, in the disposable worktree `qual-rl-2d7e64d`, with Node.js 22.23.4.
- **Database:** the disposable PostgreSQL 16.14 cluster on 127.0.0.1:55433, with new empty databases `aharos_rl_2d7e64d`
  and `aharos_rl2_2d7e64d`. `RATE_LIMIT_STORE` and `RATE_LIMIT_DISABLED` were cleared from the shell first.

| Run | Command | Exit | Result |
|---|---|---|---|
| R05 | `RATE_LIMIT_STORE=database TEST_DATABASE_URL=…/aharos_rl_2d7e64d npx vitest run` on `tests/api/stage-a6-acceptance.test.ts tests/api/rate-limit-store.test.ts tests/auth/auth-matrix.test.ts tests/api/security.test.ts` | 1 | **Not a passing run** (exit 1): 372 passed, 1 failed. stage-a6-acceptance 22/22, auth-matrix 332/332, security 12/12, rate-limit-store 6/7. The one failure is an environment / configuration mismatch (below). |
| R06 | Read-only query of `RateLimitWindow` | 0 | 42 rows. 0 keys contain "@" or an IP pattern. Every real key is `policy:sha256`; the 6 others are the store tests' synthetic `test:*` keys. |
| R10 | `TEST_DATABASE_URL=…/aharos_rl2_2d7e64d npx vitest run tests/api/rate-limit-store.test.ts`, with both variables unset | 0 | **7 / 7 passed** |

- **R05 failure, explained:** "memory is the default…" (`rate-limit-store.test.ts:76`) asserts that the store is the
  in-memory one when `RATE_LIMIT_STORE` is unset. R05 set it globally, so that precondition was untrue. This is a
  mismatch with the run's setup, not an application defect. With both variables unset the same test passed (R10, 7/7).
  No test was changed.
- **Customer-lookup limit through PostgreSQL:**
  - The 61st lookup returned HTTP 429.
  - Signing in again did not reset the count.
  - Lookup by ID and the exact match in search were both limited.
  - The Owner's 65 lookups all returned 200 (exempt).
  - The database holds 7 `customer-lookup-user:<sha256>` rows, one with count 64: 60 allowed plus 4 refused.
- **Concurrency:** verified at the store level only in this run. 40 simultaneous hits from two store instances counted
  exactly 1–40, and the 11th login across instances returned 429. Simultaneous HTTP customer lookups at the
  60-per-10-minutes limit were not covered here; see "Final rate-limit concurrency qualification".
- **Test-isolation note:** `tests/auth/auth-matrix.test.ts` deletes `RATE_LIMIT_STORE` after its shared-store section,
  so its later tests use the in-memory store.
- **Evidence:** `C:\Users\cheta\RestoraTestVM\evidence\2026-11-04-ratelimit-db-2d7e64d\` holds `steps.tsv` and the R01–R11 logs. The full R05 output is in
  `R05-vitest-ratelimit-db.log`, the row inspection in `R06-inspect-ratelimit-rows.log`, and the 7/7 run in
  `R10-rate-limit-store-default.log`.

### Cleanup after the November 4 runs

- The disposable PostgreSQL is stopped and nothing is listening on its port.
- The worktrees `qual-pg-a5c6406`, `qual-desktop-2d7e64d` and `qual-rl-2d7e64d`, the scratch cluster and the temporary
  desktop data folder are **kept** for the owner's review.
- Nothing was committed or pushed by these runs.

### Desktop acceptance in the isolated environment (2026-11-04)

**Status: 45 agent-executed PASS + 1 Owner visual confirmation PASS, 0 FAIL, 4 NOT TESTED.**
This is not human acceptance (see P1).
Source: `C:\Users\cheta\RestoraTestVM\evidence\2026-11-04-human-acceptance\ACCEPTANCE-REPORT.md`.

- **Environment:** commit `2d7e64d`.
  - HA-00 ran on the packaged unpacked build. The other tests drove the same app code (`build\desktop\app`) through
    the worktree's Electron runtime, because the packaged executable refuses automation (fuses, D05).
  - Data: scratch folder `C:\Users\cheta\RestoraTestVM\scratch-desktop\accept-2d7e64d`, with synthetic restaurant
    "HA Test Cafe (synthetic)".
  - Roles: Owner, Admin, Manager, Cashier, Kitchen, Accountant, Store and Captain (all synthetic).
- **Results:**
  - **45 PASS were agent-executed.**
  - **HA-00 is the Owner's visual confirmation** (PASS) that the setup wizard opened.
  - **0 FAIL.**
  - **4 NOT TESTED:** HA-S4 (then), HA-F6, HA-F9, HA-H1.
- **First-run failures, recorded as found:**
  - HA-M3a and HA-F7 failed on missing script prerequisites (no unit of measure; the RFQ needs an Idempotency-Key) and
    passed in a follow-up run.
  - HA-C6 expected the wrong result: the Cashier holds `reservation.manage` by design. Corrected expectation, not a
    defect.
  - HA-UI's text check was faulty; the PASS rests on the screenshots.
- **Defects:** none found in the application. Observations O-1 to O-4 are in the report:
  - O-1: the version label is still "1.0.0-rc.5";
  - O-2: a new restaurant has no units;
  - O-3: RFQ creation requires an Idempotency-Key;
  - O-4: the Manager supplier page shows Deactivate / Blacklist, as designed.
- **Live data:**
  - During the first runs, read-only fingerprints of `%APPDATA%\Aharos` were identical before and after (194 files,
    0 changed).
  - From the walkthrough onwards, at the owner's instruction, the live data was not accessed at all. Isolation then
    rests on scratch-side evidence only.
- **HA-F6 and HA-F9:** not re-run here. Automated D05 (stock to the gram) and D03 (backup, restore) cover them as
  supporting evidence only. That is not a human restore drill.

### Owner walkthrough MC-01 to MC-15 (2026-11-04)

**Status: owner-reported PASS for all 15 rows** of the manual checklist in `STAGE_A_ACCEPTANCE.md`, on the scratch
install.
- The agent did not observe the walkthrough and received no per-row observations or screenshots. These results rest on
  the owner's report alone and were not independently inspected.
- The agent's supporting automated evidence for each row is the cross-reference prepared before the walkthrough
  (HA-O3, HA-O4, HA-M6, HA-M8, and so on); it is not a substitute for the owner's result.
- Limitation: MC-02 (access that does not work) could show only the empty state, because the synthetic data has no
  broken assignments.

### HA-S4 shared-POS PIN switching (2026-11-04)

**Status: PASS, agent-executed through the application UI** (Playwright on the worktree Electron runtime, the same app
code as `2d7e64d`). This is not a person at the packaged app's counter.
Source: `C:\Users\cheta\RestoraTestVM\evidence\2026-11-04-human-acceptance\HA-S4-REPORT.md`.
Results: `ha-s4-results.json` (main run) and `ha-s4b-results.json` (S4-08b rerun), in the same folder.

- **What passed:**
  - The Owner set a till PIN and enrolled one terminal, "HA Test till", through the password step-up.
  - The Cashier and the Manager set their own PINs.
  - Lock on the POS ended the session; the lock screen shows names and roles only.
  - A wrong PIN gave the uniform "PIN incorrect".
  - Owner → Cashier → Manager → Owner switches each ended the previous session (old cookie 401).
  - The Cashier's restricted screen showed "Not available", and the server refused (403).
  - The Manager's permissions were correct.
  - A refund from a PIN session still required the account password, and the PIN was not accepted as the password.
  - The Owner's permissions were restored.
  - 15 checks in total.
- **Recorded as found:**
  - The main run's automatic checks reported S4-08b and B-01 as FAIL, because the script read the wrong element (the
    route announcer, the navigation text).
  - S4-08b passed in a separate targeted rerun.
  - B-01 (Backups screen: "Backed up", backups folder inside the scratch install) passed on the screenshot.
  - Attempts 1–3 stopped on script defects. The terminal was enrolled once, in attempt 3, and never re-enrolled.
- **Still outstanding:** PIN switching by a person on the packaged app at the real counter.

### Final rate-limit concurrency qualification (2026-11-04)

**Status: PASS (Test A and Test B), agent-executed, local Windows**, in new disposable environments created through
legitimate flows:
- **Test A:** the desktop setup wizard.
- **Test B:** production `migrate deploy` plus the documented `bootstrap:owner`.

In both, the Owner created the Cashier, who set a password through a one-time link. Data was synthetic only.

Evidence folder: `C:\Users\cheta\RestoraTestVM\final-rate-limit-qualification\evidence\`
- `test-a-desktop.json`, `test-a-desktop.log`
- `test-b-postgres.json`, `test-b-postgres.log`, `test-b-next-server.log`
- the two failed Test B attempts: `test-b-postgres-attempt1-pgctl-hang.log`,
  `test-b-postgres-attempt2-outlet-code.log`, `test-b-postgres-attempt2.json`

Environments:
- **Test A:** `2d7e64d` app code; new scratch data `final-rate-limit-qualification\desktop-data`; in-memory limiter
  (the desktop forces `RATE_LIMIT_STORE=memory`).
- **Test B:** `next start` of the PostgreSQL build in `qual-pg-a5c6406` (code identical to `2d7e64d`); new cluster
  `final-rate-limit-qualification\pgdata` on 127.0.0.1:55434; database `aharos_rl_final`; `RATE_LIMIT_STORE=database`.

**Policy** (`RATE_POLICIES.customerLookup`): 60 lookups per 10 minutes per signed-in user without `customer.export`.
It is a fixed window beginning with the first hit, and refused requests count toward the limit. Each test used a new
Cashier in a new environment, so the window and key were clean.

| Measure | Test A (desktop, in-memory) | Test B (PostgreSQL, database) |
|---|---|---|
| Simultaneous lookups | 70 | 70 |
| HTTP 200 | **60** | **60** |
| HTTP 429 | **10** | **10** |
| Other statuses | 0 | 0 |
| 429 error code | `RateLimitError` | `RateLimitError` |
| Retry-After | 600 s (all 10) | 600 s (all 10) |
| Customer data in 429s | none | none |
| Counter rows | 0 (in memory) | 1 row, count **70** |
| Lookup rows before | n/a | 0 |
| Keys with e-mail / IP | n/a | 0 |
| Next Cashier lookup | 429 (600 s) | 429 (599 s) |
| Owner lookup after | 200 (exempt) | 200 (exempt) |

Notes:
- **The 200s:** in both tests all 60 returned the same synthetic customer (one distinct id).
- **Test B counter:** the row's key has the form `customer-lookup-user:<sha256>`. Its count of 70 is 60 allowed plus 10
  refused.

Recorded as found, both in Test B and both script or setup issues, not application defects:
- Attempt 1: `pg_ctl start` hung on a captured output pipe. The cluster had started; it was reused.
- Attempt 2: `bootstrap:owner` correctly refused the outlet code "rlp01" (codes must be upper case). Nothing was
  written; the empty, migrated database was reused.

This closes the earlier gap "simultaneous HTTP customer lookups at the limit" for local Windows.
It is not GitHub Linux CI.

## P1 Human desktop sign-off: PENDING (human)

Checklist: `STAGE_A_ACCEPTANCE.md` (human section). The installed RC.5 contains none of Stage A and an engineering build
must not be installed into Coders' Cafe, so the sign-off needs either the test VM (`RESTORA-Test-Win11`) or a future
approved release candidate. Agent browser inspection of 10 roles is recorded there and is **not** human approval.

Update 2026-11-04:
- The owner reported PASS for the 15-row manual checklist (MC-01 to MC-15) on the isolated scratch install. That is the
  owner's report; the agent did not observe it.
- HA-S4 passed agent-executed through the UI.

Still pending:
- HA-H1 (Epson TM-T88V and cash drawer, supervised session);
- PIN switching by a person at the real counter;
- a restore rehearsal through the native Windows dialogs;
- the **final Owner sign-off**.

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
`RATE_LIMIT_STORE=database` on PostgreSQL (passed locally on Windows on 2026-11-04, including simultaneous HTTP lookups
at the limit in the final concurrency tests), and a persistent rate-limit store on the desktop (later stage). Restart,
verified backup, Owner-only restore and crash recovery passed in the unpacked desktop qualification (automated; not a
human restore drill). Not run: a restore rehearsal through the native Windows dialogs, a restore drill on the test VM,
and offline behaviour.

## P6 Feature hardening (reservations, forecasting, RFQs): NOT STARTED

## P7 UI polish: NOT STARTED (beyond BUG-18)

## P8 Release qualification: BLOCKED

Qualification results completed locally on Windows:
- PostgreSQL core qualification;
- the unpacked Windows desktop build (E2E 12/12, packaged checks 42/42);
- the database-backed rate limit;
- the final rate-limit concurrency tests A and B;
- the isolated desktop acceptance: 45 agent-executed PASS + 1 Owner visual confirmation PASS, 0 FAIL, 4 NOT TESTED.
- HA-S4 (UI-driven).

The owner reported PASS for MC-01 to MC-15.

Still missing:
- the GitHub Linux CI pass (blocked by billing);
- HA-H1 (real Epson TM-T88V and cash drawer);
- a restore rehearsal through the native Windows dialogs;
- installer / test-VM qualification;
- offline qualification;
- macOS;
- PIN switching by a person at the real counter;
- the version bump (O-1);
- the headed `/lock` / discount smoke and the PG items in `RELEASE_READINESS.md`;
- the final Owner sign-off, and owner approval to merge or publish an RC.

No release candidate is published.
