# RESTORA Phase 1: master qualification

| | |
|---|---|
| Date | 2026-11-16 (session 3 of the day; started 21:00 IST) |
| Repository | `C:\Users\ADMIN\Documents\restora-next`, remote `github.com/snehitdesu/restora` (verified) |
| Branch / HEAD | `engineering/mega` @ `0e847bc678e45b838bf434d8f9c5ede59c6bd91c` (verified; unchanged since the earlier sessions today) |
| Version | `1.0.0-rc.6` |
| Working tree | Session 5, with Owner authorization: committed on the new branch `phase1/qualification` (from `0e847bc`) as three commits: auth `304eeb3`, CI `8e2abf0`, and this docs commit. Pushed normally; the Owner opens the PR against `feat/password-recovery`. Excluded: `.local-safety-backup/`. Not merged; not deployed |
| Machine | Windows 11 Pro, Node 24.20.0, npm 11.19.0, 7.9 GB RAM with **0.8–1.0 GB free**, 220 GB disk free, **no** PostgreSQL / Docker / `gh` |
| **Verdict** | **PHASE 1 NOT COMPLETE: EXTERNAL DEPENDENCIES BLOCKED** (details in §5) |

## 1. Document map (the 14 required Phase 1 documents)

The project already had equivalent reports from the earlier technical-qualification sessions. They are kept, not
duplicated. New files exist only where nothing equivalent existed.

| Required document | Where it lives |
|---|---|
| PHASE_1_MASTER_QUALIFICATION | **This file** |
| PHASE_1_ACCEPTANCE_MATRIX | **`PHASE_1_ACCEPTANCE_MATRIX.md`** (the §20 gate) + `docs/release/RESTORA_TECHNICAL_PRODUCTION_ACCEPTANCE_MATRIX.md` (per-requirement detail) |
| PHASE_1_BLOCKER_REGISTER | **`PHASE_1_BLOCKER_REGISTER.md`** |
| PHASE_1_TEST_EVIDENCE | `docs/qa/FINAL_REGRESSION_REPORT.md` + §3 below |
| PHASE_1_SECURITY_SIGNOFF | `docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md`, `RESTORA_SECURITY_RELEASE_AUDIT.md`, `AUTH06_ROLLBACK_COMPATIBILITY.md` |
| PHASE_1_DATABASE_QUALIFICATION | `docs/database/FINAL_DATABASE_QUALIFICATION.md`, `POSTGRESQL_PRODUCTION_QUALIFICATION.md` |
| PHASE_1_DESKTOP_QUALIFICATION | `docs/release/DESKTOP_RELEASE_QUALIFICATION.md`, `BROWSER_AND_DESKTOP_QUALIFICATION.md` |
| PHASE_1_INFRASTRUCTURE_READINESS | `docs/deployment/FINAL_ANTIDEPLOY_QUALIFICATION.md`, `PRODUCTION_ENVIRONMENT_AUDIT.md` |
| PHASE_1_BACKUP_DISASTER_RECOVERY | `docs/operations/BACKUP_AND_DISASTER_RECOVERY.md`, `FINAL_BACKUP_AND_RESTORE_QUALIFICATION.md` |
| PHASE_1_MONITORING_OPERATIONS | `docs/operations/OBSERVABILITY_AND_INCIDENT_RESPONSE.md`, `FINAL_OPERATIONAL_QUALIFICATION.md`, `docs/incident-response.md` |
| PHASE_1_STAGING_ACCEPTANCE | `docs/release/STAGING_RELEASE_ACCEPTANCE.md` (S1–S24 defined there; 0/24 run) |
| PHASE_1_RELEASE_ROLLBACK_RUNBOOK | `docs/release/RESTORA_PRODUCTION_DEPLOYMENT_RUNBOOK.md`, `FINAL_PRODUCTION_RELEASE_CHECKLIST.md`, `docs/security/AUTH06_ROLLBACK_COMPATIBILITY.md` |
| PHASE_1_OWNER_DECISIONS | **`PHASE_1_OWNER_DECISIONS.md`** |
| PHASE_1_FINAL_SIGNOFF | §5 of this file (no sign-off is possible yet) |

## 2. Baseline

| Item | State |
|---|---|
| Test totals (current tree) | 326 files · 3,829 passed · 13 skipped · 0 failed (SQLite); +1 test this session (§4) |
| Known failures | None open. One timeout root-caused and fixed earlier today (`session-security` scrypt re-auth, see the regression report) |
| Skipped tests (13) | 1 file / 11 tests: PostgreSQL-only suite (`tests/db`, runs in CI `postgres`); 1 conditional skip in `tests/desktop`; 1 in `tests/domain`. All predate this work and match the earlier full run |
| Database support | SQLite (desktop, 51 migrations) and PostgreSQL (hosted, 41 migrations). PG16 in CI; PG17 matrix entry added (uncommitted) |
| Desktop packaging | `electron-builder` folder build + `desktop:verify` in CI; NSIS + portable + SHA-256 steps added (uncommitted) |
| CI | `.github/workflows/ci.yml` jobs: `push`, `sqlite`, `postgres` (16, 17), `web-e2e`, `web-e2e-postgres`, `desktop`, `desktop-macos`. Runs on PR or manual dispatch only |
| Infrastructure dependencies | Antideploy (production app `restora-website`), Railway staging (`restora-app-staging` + `restora-staging-db`), Neon. No backup storage, monitoring service or alert receiver chosen yet |
| P0 / P1 blockers | `PHASE_1_BLOCKER_REGISTER.md` |

## 3. Test evidence: historical vs. current

**Executed on this exact tree earlier today (logs verified this session).** The logs are in
`C:\Users\ADMIN\AppData\Local\Temp\claude\c1f25a38a6f30b39\fe29c651-11a0-411a-9ded-a85f25427a3c\scratchpad\vt-*.log`.
Every source/test file changed in the working tree has an mtime **earlier** than the run that covers it. The last code
change, `rateLimit.ts`, is at 19:42:28, and the first group run started at 19:43:34.

| Log | Files | Passed | Skipped | Failed |
|---|---|---|---|---|
| `vt-api.log` (start 19:43:34) | 46 | 446 | 0 | 0 |
| `vt-cfg-sec-sync.log` | 15 | 142 | 0 | 0 |
| `vt-domain.log` | 111 | 1,327 | 1 | 0 |
| `vt-ui-int.log` | 71 | 791 | 0 | 0 |
| `vt-rest.log` | 7 | 50 | 0 | 0 |
| `vt-desk-db-ops.log` | 51 (1 skipped) | 444 | 12 | 0 |
| `vt-auth-2.log` (after the timeout fix) | 25 | 629 | 0 | 0 |
| **Total** | **326** | **3,829** | **13** | **0** |

`vt-api-final.log` (20:53) is an **incomplete** re-run with no summary (killed by the low-memory guard). It is not
evidence; the complete 19:43 run above is.

**Historical figures reconciled** (not current evidence, not added to the totals): 588 auth/security tests were an
earlier, smaller selection superseded by 629. The 332 auth-matrix, 14 rate-limit-store, 27 infrastructure,
12 sign-in-hardening, 30 env-validation, 6 rate-limit-unavailable, 6 HMAC-key, 4 downgrade-guard and 1 readiness tests
are all **subsets** of the groups above, so they are not counted twice. The earlier "321 files / 3,790 / 13 skipped"
run was the same suite before the 5 AUTH-06 / T1 files were added.

## 4. Work done in this session

| # | Item | Result |
|---|---|---|
| 1 | Repository identity, branch, HEAD, remote, status, resources | Verified (table above) |
| 2 | AUTH-06 marker migration byte-identity | `prisma/migrations/…/migration.sql` and `prisma/postgres/migrations/…/migration.sql`: SHA-256 `786B79AEE8F493A10AB2F9E64D4AD5BF6750C5DD06A2A3EDF4BCF43AF42BAEAB` for both. **PASS** |
| 3 | Zod mitigation coverage audit | Only 3 route handlers read a body outside the bounded routers. `auth/login` (size cap + `assertJsonBounds`) and `webhooks/[kind]/[provider]` (1 MB cap; integrations call `assertJsonBounds`) were covered. `desktop/print-agent` read an **unbounded** body straight into Zod. Its schema has no arrays, so the GHSA vector is unreachable, and the route is token-gated. It was still the only unbounded body parse in the API |
| 4 | **Fix** (defence in depth): `src/app/api/desktop/print-agent/route.ts` | 16 KB cap → 413; then `JSON.parse` + `assertJsonBounds` → 400; then Zod. Same order as `router.ts` |
| 5 | Test (red → green): `tests/api/print-agent-route.test.ts` | New case "bounds the body before parsing it": failed before the fix (`expected 400 to be 413`), passed after |
| 6 | Focused regression | `npx vitest run tests/api/print-agent-route.test.ts tests/desktop/print-agent.test.ts tests/api/route-perimeter.test.ts tests/api/json-bounds.test.ts`: 4 files, **26 passed**, exit 0 (21:05:35) |
| 7 | Lint on changed files | `npx eslint <2 files>` exit 0 |
| 8 | Full `tsc` for this change | **NOT RUN** (memory) → CI `sqlite` / `postgres` |
| 9 | Zod 4 migration sizing | 125 source files import `zod`; 49 uses of APIs whose behaviour or signature changes in Zod 4 (`errorMap`/`required_error`/`invalid_type_error`, `.errors`, `.flatten()`, `.format()`, `.merge()`, `.strip()`/`.passthrough()`, string-format helpers) across 33 files. Not a drop-in upgrade: a separate change with full CI |

## 6. Session 4 (2026-11-16, late): reconciliation and remaining-work pass

| # | Item | Result |
|---|---|---|
| 1 | State re-verified | HEAD `0e847bc`, branch `engineering/mega`. 50 modified tracked files (51 after `docs/incident-response.md`) + untracked files, all preserved. Nothing staged. 0.88 GB free RAM / 7.69 GB, 205 GB free disk. `gh` is not installed |
| 2 | Logs reconciled | The `vt-*.log` totals re-read: 326 / 3,829 / 13 / 0 confirmed. `vt-api-final.log` has no summary and is not evidence. **Correction to §3:** `ci.yml`, `verify-package.ts` and `e2e/login.spec.ts` (20:34–20:37) and the print-agent fix (21:05) are newer than the 19:43 `api` run. The first three are CI-only files. The fix is covered by the focused run of 26 tests (§4 #6). The full `api` group was **not** re-run, because 0.88 GB free RAM killed the last attempt. CI re-runs it |
| 3 | PR topology (read-only `git ls-remote` + fetch of `refs/pull/*/merge`) | Every PR's base is `main` (`a80caa9`). PR #3 head = `origin/engineering/mega` = `77d15f1`, which is **60 commits behind** local HEAD. PR #4 head = `origin/feat/password-recovery` = `0e847bc` = **local HEAD**. PR #5 (`feat/cyclic-customer-tokens`) was merged into `feat/password-recovery`. So the 60 commits are already pushed and under review in PR #4 |
| 4 | B-09 re-assessment | `zod` 3.25.76; `npm audit --omit=dev`: 1 high, GHSA-mrhx-c7xc-m3w5, affected `<4.6.6`, fix 4.6.7 (semver-major). Six server body readers were re-audited (`router.ts`, `guestRouter.ts`, `authBody.ts`, `auth/login`, `desktop/print-agent`, `webhooks/[kind]/[provider]`). Each one caps the size and then calls `assertJsonBounds` before Zod. Webhook payloads reach Zod only inside provider `normalize*` / `parse*`, which each call `assertJsonBounds` first (`pos.ts:40`, `aggregator/index.ts:108,135`, `payment/index.ts:61,220`, `upiEmulator.ts:121`, `pos/mock.ts:67`, `messaging.ts:172`). They are reached only after the tenant HMAC check. **No new gap.** The remaining Zod use is on outbound provider *responses* (for example `rzpList` `.max(100)`), which come from TLS-authenticated providers |
| 5 | P1-27 incident contacts | `docs/incident-response.md` §0 now holds a structured register: 7 roles, communication channel, alert destination and a proposed escalation sequence. Every person/contact cell is `OWNER TO PROVIDE`; nothing was invented. §3 and §7 reference it |
| 6 | P1-28 previous installer | Found in `dist-desktop/` (git-ignored) (§7) |
| 7 | Acceptance matrix | Rewritten with the required columns and single statuses. Compound "PASS (L2) / BLOCKED" entries are now **BLOCKED**, with the L2 evidence kept in the Verification column |

## 7. Previous release artifacts (P1-28)

| File | Bytes | SHA-256 | Matches record | Source |
|---|---|---|---|---|
| `dist-desktop/RESTORA-Setup-1.0.0-rc.5.exe` (built 2026-11-01 13:36) | 138,371,990 | `604cd8f0a406ef8542767f39e024ed426940aabc458bcd948969786e7f102f21` | Yes (`docs/desktop-release-rc5.md`) | `engineering/mega` `cf26efd` + `54cd145` (exact tree not recorded, per that doc) |
| `dist-desktop/RESTORA-Portable-1.0.0-rc.5.exe` (14:45) | 138,159,334 | `54a97ea77ef50cfed667fa40f55e0c9cfbc873ae5af6345616e77c159485a68f` | Yes | as above |
| `dist-desktop/RESTORA-Setup-1.0.0-rc.4.exe` | 138,324,068 | `ff1e59299f373d6b456404e292e213b2d6ffc604b66ed1bf8879cb871b19a370` | No record found | — |
| `dist-desktop/RESTORA-Portable-1.0.0-rc.4.exe` | 138,159,334 | `68af39f2da124f085ce93d834577be09fbb11888d62b2e3ffd74bb79574fc534` | No record found | — |

Risk: these files exist only in a git-ignored build folder on the dev PC. A local `desktop:dist` writes there too. The rc.6
names differ, so nothing is overwritten by name. Even so, this is not retained release storage. They were not copied or moved: the
retention location is an Owner decision (Decision 9).

## 8. Session 5 (2026-11-16): B-01 executed; preparation for B-04, B-08 and B-09

**B-01 Git (Owner-authorized: 3 commits, new branch, normal push; no PR, merge or deploy by Claude).**

| Commit | Files | Content |
|---|---|---|
| `304eeb3` | 45 | auth hardening, both AUTH-06 marker migrations (same blob `9e5019c`), tests, `.env.example` |
| `8e2abf0` | 4 | `ci.yml` (PG17 matrix, NSIS + portable + SHA256SUMS), `verify-package.ts`, `e2e/login.spec.ts`, `deploy/antideploy/README.md` |
| `75a07a0` | 45 | `docs/**` |

`origin/phase1/qualification` = `75a07a02b32e2f111b60505283b0b9cef573c048`, verified with `git ls-remote`. Excluded: `.local-safety-backup/`.
Each file was staged by path and checked against its group. The staged secret scan found only synthetic test fixtures. CI has
**not** run: it starts when the Owner opens the PR (`.../compare/feat/password-recovery...phase1/qualification`).

**B-08 pending-migration analysis.** All 8 migrations are additive. None contains DROP, RENAME, ALTER TYPE or SET NOT NULL on existing data.

| Migration | Operations | Lock / runtime note | Data change |
|---|---|---|---|
| `business_day_rules` | CREATE TABLE `OutletDayRule` + 2 indexes + FK → Outlet | new table only | — |
| `order_tokens` | ADD COLUMN ×4 (nullable) on Outlet/Order; CREATE INDEX on `Order` (not CONCURRENTLY) | the index build blocks `Order` writes for its duration (negligible at 0 business rows; must be timed on the restored copy) | **INSERT into `InvoiceSequence`**: one KOT counter per outlet = MAX(`Kot.number`). Before this migration no KOT rows existed in `InvoiceSequence` (`git grep` at `90eec0f~1`), so a unique conflict is not expected |
| `kot_round` | ADD COLUMN `Kot.round` (nullable) | catalog-only | — |
| `printer_profile` | ADD COLUMN `kotDoubleSize` NOT NULL DEFAULT true | PG ≥ 11: catalog-only (constant default) | — |
| `receipt_templates` | ADD COLUMN `TaxInvoice.templateSnapshot`; 2 tables, 5 indexes, 2 FKs | new tables only | — |
| `forecasting` | 2 tables, 3 indexes | new tables only | — |
| `cyclic_tokens` | ADD COLUMN ×3 on Outlet (constant defaults; `tokenMode` default `CYCLIC`); ×2 on Order (nullable); `ActiveToken` table; index on `Order` | as `order_tokens` | Existing outlets change behaviour to CYCLIC tokens (application decision, not data loss) |
| `auth06_password_scheme_marker` | none (comment-only marker) | — | Pre-AUTH-06 builds then refuse the DB (by design) |

Prepared (uncommitted; needs approval as a 4th commit, Decision 11):

- `scripts/ops/pg-upgrade-rehearsal.mjs` runs on a disposable, empty DB whose name must contain drill, test or verify:
  - `prisma migrate deploy` of the first 33 migrations, using a temporary copy of the folder.
  - Synthetic rows: 2 organizations, 3 outlets, 75 orders, 32 KOTs.
  - `db-verify`, then the production `migrate deploy` of the 8 pending migrations.
  - Checks: all 41 finished, `db-verify` OK, no row lost, the KOT backfill equals the per-outlet MAX, no counter is invented, defaults are filled, existing orders keep no token, and a second deploy is a no-op. Each step is timed.
- `ci.yml` `postgres` (16 and 17):
  - Installs the matching `pg_dump`.
  - Runs that rehearsal.
  - Runs the existing `backup-drill.mjs` on the upgraded synthetic DB: encrypted backup, verify-restore, tamper / wrong-key refusal, destroy, restore, fingerprint equality. The key is ephemeral and per run.
  - Uploads `phase1-evidence-pg16/17`.
- `node --check` passes and the YAML parses (js-yaml). **Not executed:** there is no PostgreSQL on the dev PC.
- This is synthetic evidence only. B-08 still requires the restored production copy, and B-04 still requires a real hosted schedule.

**B-09 re-assessment (advisory read 2026-11-16).** GHSA-mrhx-c7xc-m3w5 / CVE-2023-54404, CVSS 4.0 8.2, availability only.

- Fixed in 4.6.6 by `a0ebf97` ("check array, set and map size bounds before parsing elements"). The fix touches only `packages/zod/src/v4/`.
- The v3 equivalent is tracked as open issue colinhacks/zod#6653. No patched 3.x release is known.
- Consequences:
  - (a) Moving to `zod@4` while importing `zod/v3` would clear `npm audit` **without** fixing the code path. Rejected as remediation.
  - (b) Even 4.6.6 leaves unbounded `z.array()` (no `.max()`) building one issue per failing element. `assertJsonBounds` stays required after any upgrade.
- Zod 4 scope, re-counted over `src` (123 files import `zod`):
  - Breaking: `ZodError.errors` (13 uses → `.issues`) and single-argument `z.record(...)` (4).
  - Default error messages change: any test asserting Zod message text changes.
  - `.default()` short-circuits (the default is no longer parsed): 156 uses to review.
  - Deprecated but working: `.flatten()` 13, `.merge()` 8, `.passthrough()` 6, `.strict()` 89, string formats 8.

## 9. Session 6 (2026-11-16, 16:00–16:41 UTC): state re-check, 4th-commit review, local regression at `75a07a0`

**State.** Local `HEAD` = `origin/phase1/qualification` = `75a07a02b32e2f111b60505283b0b9cef573c048`. `origin/feat/password-recovery` =
`0e847bc`. **PR: none.** `git ls-remote origin 'refs/pull/*/head'` lists #1–#5 only. The repository is private, so the unauthenticated
API returns 404, and `gh` is not installed. CI has therefore **not** run on these commits. Resources: 785 MB free RAM of 7.9 GB,
205 GB free disk, no other test process running.

**Local regression (DEV: Windows 11, Node 24.20.0, SQLite, `--maxWorkers=1`, source = `75a07a0`).** The uncommitted changes touch
no `src/` or `tests/` file.

| Group | Command | UTC | Exit | Files | Passed | Failed | Skipped |
|---|---|---|---|---|---|---|---|
| auth | `npx vitest run tests/auth` | 16:03:42–16:07:30 | 0 | 25 | 629 | 0 | 0 |
| desktop + security | `npx vitest run tests/desktop tests/security` | 16:07:39–16:09:36 | 0 | 17 | 152 | 0 | 1 ¹ |
| db + api | `npx vitest run tests/db tests/api` | 16:13:57–16:19:55 | 0 | 70 | 642 | 0 | 11 ² |
| domain | `npx vitest run tests/domain` | 16:20:06–16:26:28 | **1** | 111 | 1,326 | **1** | 1 |
| remaining 12 dirs | `npx vitest run tests/{acceptance,config,docs,integration,integrations,ops,perf,qa,site,support,sync,ui}` | 16:29:16–16:40:26 | 0 | 102 | 1,071 | 0 | 0 |
| **Total** | | | | **325** | **3,820** | **1** | **13** |

¹ `shell-policy.test.ts` POSIX-path case: `it.skipIf(process.platform === "win32")`; the Linux CI job runs it.
² PostgreSQL-only cases (`append-only` TRUNCATE, `decimal-precision`, `guest-checkout-concurrency` PG, `setup-completed-backfill-pg`); the CI `postgres` job runs them.

Session 4 recorded 326 files. This run's 12 directory filters matched 325. The difference was not investigated further: CI runs `npm test` (every file).

**Failure F-6.1 (domain).** `tests/domain/windows-printing.test.ts` › "printer unplugged during a KOT…" › "an outcome Windows never
confirmed is not retried by itself; the manual retry re-queues it once" threw `ValidationError: A printer named "Counter Epson
mwjh2kdj gozg" already exists at this outlet` (`src/server/services/printing.ts:142`, the per-outlet unique-name check).

- Reproduction: the file run alone 5 times → 11/11 passed each time (0/5 reproduced).
- Ruled out: `Math.random` is not mocked anywhere; no vitest `retry`; the outlet is created fresh per run, so earlier runs cannot collide; one worker.
- Leading hypothesis (not confirmed): a collision of the test's 4-character random suffix (`Math.random().toString(36).slice(2, 6)`) among
  ~19 printers in one outlet. The computed probability (~0.01 %) makes this weak. The per-process SQLite file was removed after the run, so the rows could not be inspected.
- Classification: intermittent **test** failure. The product behaved as specified (duplicate names refused). **No code was changed:** there is no confirmed root cause.
- Status: FAIL (executed and failed once). Re-check in the CI `sqlite` and `postgres` jobs. A test-only change (e.g. a UUID suffix) would need its own approval.

**4th-commit review (Decision 11). Not committed.**

| File | Change | Purpose |
|---|---|---|
| `scripts/ops/pg-upgrade-rehearsal.mjs` (new, 163 lines) | Synthetic upgrade rehearsal | Migrations 1–33 into an empty disposable DB → synthetic rows → the 8 pending migrations via the production command → integrity checks → second deploy = no-op |
| `.github/workflows/ci.yml` (+40) | 4 steps at the end of the `postgres` matrix job (16 and 17) | Matching `pg_dump`; the rehearsal; `backup-drill.mjs` on the upgraded DB; upload `phase1-evidence-pg{16,17}` (30 days) |
| `docs/phase1/*.md` | Records | §8 and §9 of this file, Decision 11, blocker register |

Checks performed (DEV, static only, since there is no PostgreSQL here):

- `node --check` → exit 0. `ci.yml` parses (js-yaml): 6 jobs, `postgres` has 18 steps. The drill step uses `shell: bash` (`-eo pipefail`), so `tee` cannot hide a failure.
- Cut point: `--from 20261112100000_password_recovery` = migration 33 of 41 on disk → 8 pending (matches the 2026-11-14 manifest; the live count still has to be read on the restored copy).
- Synthetic INSERT columns cover every NOT NULL column without a default at migration 33, for `Organization`, `Outlet`, `Order` and `Kot` (parsed from the 33 migration files).
- The assertions match the migration SQL: `order_tokens` seeds `InvoiceSequence` (`kind 'KOT'`, `fiscalYear 'ALL'`, `MAX(number)`); `cyclic_tokens` defaults `CYCLIC`/1/30; `printer_profile` sets `kotDoubleSize DEFAULT true`.
- All 8 pending migrations: 0 matches for DROP / RENAME / ALTER … TYPE / SET NOT NULL / DELETE / TRUNCATE.
- Migration immutability: `git diff --name-status 0e847bc..HEAD -- prisma/migrations prisma/postgres/migrations` shows only the two `A` AUTH-06 markers, and no migration file is modified in the working tree. `cmp` of the two marker files: byte-identical.
- Order: lexicographic sort of the 14-digit-timestamp directory names, which is the same order Prisma uses.

Assessments:

- **DB safety.** The rehearsal requires a name containing drill/test/verify **and** an empty `public` schema. The only statement before that check is `SELECT count(*)`. It never drops anything. The drill (which DROPs its source) requires drill/test/load/verify in the name and runs only on the CI service container. Neither reads production configuration.
- **Security.** The encryption key is `openssl rand` per run and is never echoed (no `set -x`). AES-256-GCM authenticates the header via AAD. URLs pass through `redactUrl`, and libpq credentials are passed in the environment, not on the command line. The service-container password `aharos` is a CI-only throwaway. The evidence (JSON results, PASS lines, timings, file names) holds synthetic data only. `drill-report.json` stays in `$RUNNER_TEMP` and is not uploaded.
- **CI.** It adds no deploy, secret or permission (`contents: read` unchanged), and no existing check was removed or weakened. The steps run under `!cancelled()`, so they report even when an earlier test step failed. That is intended, and the job still fails.
- **Minor (non-blocking).** (1) `apt-get install postgresql-common` without a prior `apt-get update` relies on the runner image already having it, which `ubuntu-latest` does. (2) The temp migrations directory leaks if the process is killed mid-run (runner temp only). (3) §8 of this file appears before §5 (ordering only).
- **Outstanding.** It has never executed. First real evidence comes from the CI run after approval. It does not satisfy B-08 (restored copy) or B-04 (hosted backups).

## 10. Session 7 (2026-11-16): PR #6 CI, Vercel audit, script review, local regression

**CI run `43911326376` (PR #6, `75a07a0`).** Read once from the GitHub REST API: event `pull_request`, attempt 1. All 8
jobs started 16:47:15Z and completed 1–5 s later. `runner_name` is empty and `steps` is empty for every job, and each
carries 1–2 annotations. No step ran, so checkout, Node, npm, lockfile, env, secrets, PostgreSQL services and packaging
are all ruled out as causes. The annotation text was not read: `gh` is not installed, the Chrome extension was not
connected, and the session's safety policy refused further API use of the stored git credential. → B-10. The likely
cause is an account-level Actions block (billing / spending limit; the macOS jobs bill at 10×). This is **not
confirmed**, so no workflow change was made.

### 10.1 Vercel audit (E-08, Decision 12)

**Why `Vercel Preview Comments` appears.** It is a check run created by the Vercel GitHub App (app slug `vercel`) on
the PR head commit. The app is installed with access to `snehitdesu/restora`, and a Vercel project is linked to the
repository: the investor demo in `docs/vercel-investor-demo.md`, commit `a80caa9`. The check reports unresolved Vercel
toolbar comments ("✅ No unresolved feedback"). **It does not show that a deployment ran.** Vercel reports deployments as
commit statuses / GitHub Deployments. Those were not read (B-10 access), so whether a preview of `75a07a0` was built
is **unknown**.

**What the repository still carries.**
- `vercel.json`: a daily cron `GET /api/cron/worker` at 20:30 UTC.
- `VERCEL=1` / `VERCEL_ENV` code paths:
  - `src/server/config/env.ts`: tier detection, the Production mock refusal, `CRON_SECRET` required.
  - `src/server/ops/worker.ts`: the in-process worker is off.
  - `src/server/services/exportJobs.ts`: inline exports.
  - `scripts/prisma-generate-for-target.mjs` and `scripts/ensure-sqlite-client.mjs`: PostgreSQL client at build.
- The `.env.example` Vercel section.
- `docs/vercel-investor-demo.md`.

There is no `.vercel/` link folder locally, and no `VERCEL*` key in the local `.env` (key names checked, values not
read). On Antideploy `VERCEL` is unset, so these paths are inert there.

**Risk.** If the linked Vercel project still holds env vars (e.g. the old demo `DATABASE_URL`), every PR push can
build and serve branch code against them. The app never migrates or seeds itself, so a build does not change the
schema. A served preview could still write data.

**Removal plan.** Each step is separate and needs owner approval. Claude deletes nothing.
1. *Inventory (read-only, owner in the Vercel dashboard).*
   - Record the project linked to `snehitdesu/restora`.
   - Record its deployments for `75a07a0` / PR #6.
   - Record its environment variable **names** and its domains.
2. *Stop new builds (reversible).*
   - Option one: Project → Settings → Git → Disconnect.
   - Option two: set an Ignored Build Step `exit 0`.
   - Afterwards, confirm on the next PR push that no Vercel deployment or status appears.
3. *Revoke access (owner).*
   - GitHub → Settings → Applications → Vercel → remove `restora` from repository access. This also removes the
     `Vercel Preview Comments` check.
   - Then decide whether to delete the Vercel project and its env vars. Rotate any secret that was stored there and is
     still used elsewhere (`DATABASE_URL`, `AUTH_SECRET`, `CRON_SECRET`).
4. *Code removal (separate commit, later).*
   - Delete `vercel.json` and `docs/vercel-investor-demo.md`.
   - Remove the `VERCEL` branches listed above and their tests.
   - Recommended **after** Phase 1: the paths are inert on Antideploy, and removing them touches env validation, which
     the Phase 1 evidence covers.

### 10.2 Script review (Decision 11)

`scripts/ops/pg-upgrade-rehearsal.mjs` (untracked, 164 lines):
- **Safeguards verified:**
  - The database name must contain drill / test / verify.
  - The database must have 0 public tables.
  - Only synthetic `rh_*` rows are used.
  - The URL is never printed (`redactUrl`).
  - The exit code reflects every check.
- **Inputs verified:**
  - `--from 20261112100000_password_recovery` is migration #33 of the 41 in `prisma/postgres/migrations`, so there are
    8 pending.
  - `verifyDatabase` accepts `expectMigration`.
  - `node --check` passes and eslint is clean.
- R1 (low): the name test is a substring match. The empty-database check is the effective guard. Acceptable.
- R2 (low, CI): the backup-drill step runs `if: !cancelled()` on the rehearsal's database. If the rehearsal fails, the
  drill fails too, because db-verify expects the newest migration. That second failure is derived, so read the
  rehearsal result first. No change made.

`scripts/ops/backup-drill.mjs` (committed) with `pg-common.mjs`:
- **Encryption:** AES-256-GCM, with the header as AAD and the tag at the end of the file.
- **Tamper test:** flips a middle byte and strips the manifest SHA-256, so the GCM tag alone must refuse it.
- **Wrong-key test:** uses a random key.
- **Overwrite refusal:** restore without `--confirm-overwrite` is refused, and the drill confirms the target is left
  untouched.
- **Destroy step:** `DROP … WITH (FORCE)`, which needs PG ≥ 13 (CI uses 16/17).
- **Comparison:** the restore is compared table by table (count + md5), plus business invariants.
- **CI key:** generated per run, never printed.
- D1 (low): `--roles-file` passes role passwords as `psql -v` arguments, which are visible in the process list. CI
  does not use it. Change it before using it with real role passwords. No change made.

**Not executed:** there is no PostgreSQL, psql or Docker on DEV, and the CI steps never started (B-10).

### 10.3 Manual qualification run without macOS (Decision 13)

`workflow_dispatch` with `scope=qualification` runs `sqlite`, `postgres (16)`, `postgres (17)`, `web-e2e`,
`web-e2e-postgres` and `desktop` (Windows: build, desktop E2E, `desktop:verify`, NSIS + portable, SHA-256, artifact).
Only `desktop-macos` (arm64, x64) is skipped. No other job has an `if:`, so every mandatory check, including the PG
upgrade rehearsal and the backup drill steps, still runs.

**Caveats:**
- It tests the branch head, not the PR merge commit. That is equivalent while `feat/password-recovery` stays at `0e847bc`.
- Its concurrency group (`refs/heads/…`) differs from the PR's (`refs/pull/6/merge`), so the two runs do not cancel
  each other.
- If B-10 is an account-wide lock, it is blocked as well. Skipping macOS helps only when the problem is minutes or
  spending headroom.
- The owner triggers it: Actions → ci → Run workflow → branch `phase1/qualification` → scope `qualification`.

### 10.4 Local evidence (DEV, `75a07a0` + WT)

**SQLite regression:** 7 foreground groups, one at a time. 326 files · 3,829 passed · 1 failed · 13 skipped (E-03).
The one failure is F-7.1, a timeout (P1-29).

**F-6.1 root cause and fix:**
- *Mechanism:* the test's 4-character random name suffix can collide under `@@unique([outletId, name])`.
- *Measured rate:* 0.0092 % per file run.
- *Fix:* a counter suffix.
- *Retest:* 11/11 alone, 687/687 in its group.

**Not run on DEV:**
- `tsc --noEmit` and `next build`: CI gives them a 6 GB heap, and DEV had 812–836 MB free.
- Full `next lint`: replaced by `eslint` on the changed files (clean).

### 10.5 Session 8 (2026-11-16): B-10 access re-check, F-7.1 root cause, 4th-commit re-review

**B-10 (unchanged).** No authorized route to the run annotations: unauthenticated API → 404 (private repo); `gh` not
installed; Chrome extension not connected. The stored git credential was not used. Cause still **unconfirmed**.

**F-7.1 / P1-29 root cause (measured, DEV, SQLite, free RAM ~758 MB).** Focused file: 3/3 PASS, the test in 10,900 ms.
A temporary phase profiler (deleted after the run) gave per call: `seedCodersCafeDraftRecipes` 4,205 ms,
`seedCodersCafe` (full) 4,799 ms, reset delete pass 316 ms, starter menu import 50 ms, `hashPassword` 308 ms.
The test seeds twice with draft recipes, so ~8.5 s is deterministic recipe construction (one service-layer write
transaction per unit / material / recipe). The FK-retry delete loop is **not** the cost. Separate isolation defect: no
`settleAfterCommit()` after `verifyPayment`, so the payment's after-commit hook races the reset (`cash drawer kick
failed … Outlet not found` in the log). A test-only patch is prepared, not applied (P1-29). Timeout not changed.

**4th-commit re-review against the current source.**
- `pg-upgrade-rehearsal.mjs`: name guard (`drill|test|verify`), empty-DB refusal, synthetic `rh_*` rows only, URL
  never printed (`redactUrl`), no DROP, second deploy must be a no-op. Committed PG migrations: 41; through
  `20261112100000_password_recovery`: 33; pending: 8 (business_day_rules … auth06_password_scheme_marker). Confirmed.
- `backup-drill.mjs`: tamper, wrong-key and overwrite refusals; fingerprint equality; DROPs only a name matching
  `drill|test|load|verify`. The optional `--roles-file` passes role passwords as `psql -v` arguments (visible in the
  process list); CI does not use it. Confirmed.
- `ci.yml`: the job-level `if:` exists only on `desktop-macos`, so §10.3 holds. One comment corrected: the backup drill
  is **not** independent of the rehearsal; it uses the rehearsal's `restora_upgrade_drill` as its source.
- `windows-printing.test.ts`: counter suffix; the only other fixed name (`Old style ${RUN}`) is used once. No assertion
  changed.

**Vercel (repository side).** Unchanged from §10.1. Antideploy builds need `PRISMA_CLIENT=postgresql`; the root
`Dockerfile` sets it. Without `VERCEL=1` the in-process maintenance worker runs, so `vercel.json`'s cron is not needed
on Antideploy.

### 10.6 Session 9 (2026-11-16/17): F-7.1 fixed, regression at `75a07a0` + WT

**State.** `HEAD` = `origin/phase1/qualification` = `75a07a02b32e2f111b60505283b0b9cef573c048`. Nothing staged. Not committed.

**B-10 (unchanged).** Unauthenticated API → 404, `gh` not installed, Chrome extension not connected. The stored git
credential was not used. Cause still **unconfirmed**; no workflow change made for it.

**F-7.1 fix applied (test-only).** The session-8 patch file was rejected by `git apply --check` (malformed hunk
headers), so the same two changes were applied by hand: `await settleAfterCommit()` after `verifyPayment`, and the
second seed with `draftRecipes: false`. Checks: `settleAfterCommit` (`src/server/services/afterCommit.ts:31`) drains
every pending hook and never rejects; `draftRecipes` is a supported option (`prisma/coders-cafe/seed.ts:162`); the first
seed still builds recipes; recipe rebuild after reset is still covered by `coders-cafe-upi.test.ts:85` and
`tests/db/seeded-orgs-setup-complete.test.ts:30`; no assertion changed; timeout 20 s (`vitest.config.ts:39`).

**Local regression (DEV, SQLite, one group at a time, 827–912 MB free RAM).**

| Group | Files | Passed | Failed | Skipped | Exit |
|---|---|---|---|---|---|
| `tests/domain/coders-cafe-seed.test.ts` (focused) | 1 | 3 | 0 | 0 | 0 (slow test 6.9 s) |
| related: coders-cafe upi/recipes/data/seeded-orgs/menu-import, split-billing, printing-safety, kot-print | 8 | 84 | 0 | 0 | 0 |
| `tests/domain` | 111 | 1,327 | 0 | 1 | 0 |
| `tests/auth` (18:25–18:32 UTC) | 25 | 629 | 0 | 0 | 0 |
| `tests/desktop tests/security` | 17 | 152 | 0 | 1 | 0 |
| `tests/db tests/api` | 69 (+1 skipped) | 642 | 0 | 11 | 0 |
| remaining 12 dirs | — | — | — | — | **NOT RUN**: killed by the Claude Code low-memory reaper, not a test failure |
| `tests/e2e/guest-journey.test.ts` | — | — | — | — | **NOT RUN** |

Coverage gap found: `tests/e2e/guest-journey.test.ts` matches the vitest include but was in none of the session-4/6
directory groups. It explains the 325 vs 326 file count. Future local runs must add `tests/e2e`; CI runs `npm test`
(everything).

**Antideploy finding (P1-32).** The image's `CMD` runs `scripts/hosted-migrate.mjs` before `next start`, so every
deploy applies committed migrations to the database it is given. Staging needs its own disposable database, and
nothing may deploy against the production DB before DB-05 passes.

**Lint.** `eslint` on both changed tests and `pg-upgrade-rehearsal.mjs`: clean. `node --check` on the script: exit 0.

### 10.7 Session 10 (2026-11-17): complete local SQLite regression, F-10.1

**State.** `HEAD` = `origin/phase1/qualification` = `75a07a02b32e2f111b60505283b0b9cef573c048`. Nothing staged, no commit, no
push. Working tree: the 8 files of the proposed 4th commit plus `tests/db/guest-checkout-concurrency.test.ts` (F-10.1,
below). Resources: 1.14 GB free RAM at start, 0.61–0.69 GB during runs; 206 GB disk. One vitest process at a time.

**Regression (DEV: Windows 11, Node 24.20.0, SQLite, `npx vitest run <dirs> --maxWorkers=1`, source `75a07a0` + WT).**
Logs: `C:\Users\ADMIN\Documents\restora-qualification-evidence\2026-11-17\p1-*.log` (outside the repository).

| Group | Command dirs | UTC | Exit | Files | Passed | Failed | Skipped |
|---|---|---|---|---|---|---|---|
| ui | `tests/ui` | 06:56–07:07 | 0 | 54 | 605 | 0 | 0 |
| rest (incl. **`tests/e2e/guest-journey.test.ts`**) | `tests/{acceptance,config,docs,integration,integrations,ops,perf,qa,site,sync,e2e}` | 07:07–07:15 | 0 | 49 | 475 | 0 | 0 |
| auth | `tests/auth` | 07:15–07:25 | 0 | 25 | 629 | 0 | 0 |
| desktop + security | `tests/desktop tests/security` | 07:25–07:29 | 0 | 17 | 152 | 0 | 1 |
| db (first run) | `tests/db` | 07:29–07:33 | **1** | 24 (1 skipped) | 194 | **1** | 11 |
| api | `tests/api` | 07:33–07:43 | 0 | 46 | 447 | 0 | 0 |
| domain | `tests/domain` | 07:43–07:55 | 0 | 111 | 1,327 | 0 | 1 |
| db focused after the F-10.1 fix | `tests/db/guest-checkout-concurrency.test.ts` | 07:56–07:57 | 0 | 1 | 13 | 0 | 2 |
| db re-run after the fix | `tests/db` | 07:57–08:00 | 0 | 24 (1 skipped) | 195 | 0 | 11 |
| **Total (final runs)** | | | | **326** | **3,830** | **0** | **13** |

The 49 files of the "rest" group are acceptance 1, config 9, docs 1, integration 2, integrations 15, ops 12, perf 2,
qa 1, site 1, sync 4, e2e 1: the guest-journey gap of §10.6 is closed. `tests/support` holds no test file. The 326
files equal the vitest include (`tests/**/*.test.ts(x)`). Skips are unchanged from §9 (PostgreSQL-only and one
Windows path skip).

**F-10.1 (test defect, fixed).** `tests/db/guest-checkout-concurrency.test.ts` › "submissions refused at the limit
leave no customer record; the placed one is linked to its guest's" failed once: `expected [] to deeply equal
['<customer id>']`. The test built four phone numbers with four `Date.now()` calls and found the audit row by the
first number's 10-digit prefix; a millisecond tick between calls let a later number win, so the lookup missed a row
that existed. Simulated: 0.26 % of arrays span a tick, 0.15 % expected failures per run. Fix: one clock reading for all
four numbers. No assertion changed, no product code changed. Retest: focused 13/13, then the whole db group 195/0.
The concurrency assertions (exactly one placed, refusals name the limit, one customer row, linked to the order) are
untouched.

**Not run on DEV (unchanged):** `tsc --noEmit`, `next build` (memory), PostgreSQL 16/17, browser E2E, packaged
desktop. **B-10** still unread: the Chrome extension is not connected, `gh` is not installed, the repository is
private; the stored git credential was not used.

**4th commit (Decision 11/14) now 9 files.** The 8 reviewed files plus `tests/db/guest-checkout-concurrency.test.ts`.
Re-reviewed this session: `ci.yml` diff unchanged since §9; the three test edits change no assertion; the rehearsal
script is unchanged. Still safe and still needed (it carries the CI rehearsal and backup-drill steps). Not committed.

## 5. Final sign-off (§20 gate)

**PHASE 1 NOT COMPLETE: EXTERNAL DEPENDENCIES BLOCKED.**

Everything this PC can execute has current evidence:

- SQLite regression: all groups passed.
- ESLint: clean.
- SQLite drift: clean.
- Desktop backup rehearsal: passed.
- Security tests: all passed.
- AUTH-06 marker migration: byte-identical in both trees.
- Zod mitigation: covers every route handler.

The remaining mandatory criteria need one of the following:

1. **Push + PR approval** (Decision 1). This unlocks full `tsc`, `next build`, PG16, PG17, browser E2E, the packaged
   Windows app, installer, portable and checksums: about 14 matrix items in one CI run.
2. **Owner infrastructure decisions** (Decisions 2–4). These cover the Antideploy settings, backup storage and key
   custody, and monitoring and alerts.
3. **Staging deployment approval** (Decision 5). This is needed for S1–S24.
4. **An isolated Windows machine** (Decision 7). This is needed for W1–W14, upgrade and downgrade.
5. **A restored database copy** (Decision 8). This is needed for the rehearsal of the 8 pending migrations.

No item is represented as PASS without executed evidence. Unconditional production-readiness sign-off is withheld.
Phase 2 has not been started.
