# RESTORA Phase 2: implementation log

## 2026-11-17, session 1: Milestone 0 (baseline and planning)

**Resources at start.** 0.70 GB free RAM of 7.69 GB; 204.7 GB free on C:. About 20 idle `node` processes (1–2 MB each,
started 2026-11-14 and 2026-11-16) belonging to other tools; none was stopped. No vitest, build, PostgreSQL or Docker
process running.

**Git state found (Phase 1 checkout, `C:\Users\ADMIN\Documents\restora-next`).**

| Item | Value |
|---|---|
| Branch | `phase1/qualification`, tracking `origin/phase1/qualification` |
| HEAD = upstream | `75a07a02b32e2f111b60505283b0b9cef573c048` |
| Staged | Nothing |
| Modified (7) | `.github/workflows/ci.yml`, `docs/phase1/PHASE_1_{ACCEPTANCE_MATRIX,BLOCKER_REGISTER,MASTER_QUALIFICATION,OWNER_DECISIONS}.md`, `tests/domain/coders-cafe-seed.test.ts`, `tests/domain/windows-printing.test.ts` |
| Untracked | `scripts/ops/pg-upgrade-rehearsal.mjs`; `.local-safety-backup/` (3 files: deployment manifest 2026-11-14, `package.json`, `package-lock.json`) |
| Stashes | 0 |
| Worktrees | Main checkout; one from another session at a temp path, detached at `dce09db` (left untouched) |
| Local branches | `engineering/mega` (`0e847bc`), `phase1/qualification` |
| `phase2/*` branch | None locally or on `origin` |
| Changes under `src/`, `prisma/`, `desktop/` | None |

The 7 modified files plus the 1 new script are exactly the 8 files of the proposed Phase 1 4th commit.

**Task 1: establish the Phase 2 branch.**

- Reason for a worktree instead of switching: a branch switch in the Phase 1 checkout would carry its uncommitted
  changes onto the Phase 2 branch. A separate worktree leaves that checkout byte-for-byte as it was.
- Command (run in the Phase 1 checkout): `git worktree add -b phase2/engineering ../restora-next-phase2 75a07a02b32e2f111b60505283b0b9cef573c048`. Exit 0, 1,601 files.
- Verification: new worktree on `phase2/engineering` at `75a07a0`, clean. Phase 1 checkout `git status --short --branch`
  identical before and after; HEAD unchanged.
- Not done: no commit, push, merge, stash, reset, clean or checkout. No dependency installed.

**Task 2: documents read.** The four Phase 1 documents (working-tree versions, in full); `ARCHITECTURE.md`;
`docs/audit-2026-11-13/RESTORA_REMEDIATION_ROADMAP.md` and `RESTORA_PRODUCT_BLOCKERS.md`;
`docs/engineering-master/{IMPLEMENTATION_PLAN,MASTER_STATUS,SESSION_HANDOFF,DECISION_LOG,BLOCKERS,RISK_REGISTER}.md`;
`docs/v6/{DEFERRED_FEATURES,RESTORA_V6_FINAL_ENGINEERING_HANDOVER,RESTORA_V6_EXECUTION_TRACKER,EXTERNAL_DEPENDENCY_REGISTER}.md`;
`docs/cloud-sync-status.md`; `docs/architecture/RESTORA_PRODUCTION_ARCHITECTURE.md`.

**Task 3: code read.** `Dockerfile`, `scripts/hosted-migrate.mjs`, `src/lib/edition.ts`,
`src/app/api/cron/worker/route.ts` (in full); targeted searches in `src/server/config/env.ts`,
`src/server/ops/worker.ts`, `src/server/observability/alerts.ts`, `src/server/services/exportJobs.ts`,
`exportStorageS3.ts`, `desktop/main/config.ts`, `scripts/ops/backup-drill.mjs`, `deploy/railway/Dockerfile`,
`railway.json`, `vercel.json`, `prisma/schema.prisma`; file counts from `git ls-files`.

**Files created (all under `docs/phase2/`, untracked, not committed).** `PHASE_2_MASTER_PLAN.md`,
`PHASE_2_ARCHITECTURE_AUDIT.md`, `PHASE_2_ACCEPTANCE_MATRIX.md`, `PHASE_2_RISK_REGISTER.md`,
`PHASE_2_CARRY_FORWARD.md`, `PHASE_2_OWNER_DECISIONS.md`, this log.

**Tests executed.** None.

| Test | Command | Result | Notes |
|---|---|---|---|
| Baseline regression on `phase2/engineering` | — | NOT RUN | 0.70 GB free RAM; the worktree has no `node_modules` |
| Lint / typecheck | — | NOT RUN | Documents only; no code changed |

**Known limitations.** The architecture audit is a structural pass; per-module depth is stated in it. Module verdicts
marked "Docs" rest on dated repository documents, not on tests run today.

**Outstanding.** Decisions P2-1 to P2-8. No implementation has started.

## 2026-11-17, session 2: first increment (WS-A3, A4, A1, E1, E2)

**Authorization.** Owner approved the first increment: (1) production PostgreSQL start-up protection, explicit and
fail-closed; (2) role passwords in `backup-drill.mjs` never in arguments, logs or shell history; (3) non-root in both
Dockerfiles; (4) anomaly messages without internal ids; (5) the duplicated Reconciliation filter label. Not authorized
and not done: commit, push, merge, deploy, external infrastructure, `npm ci`, the full regression, any hosted database,
porting Phase 1 changes.

**Resources.** 0.56 GB free RAM of 7.69 GB; 206.9 GB free on C:; 20 `node` processes (other tools, left alone).
`docker`, `psql`: not installed. Node v24.20.0. `restora-next-phase2/node_modules`: absent.

**Git state.** Worktree `restora-next-phase2`, branch `phase2/engineering`, HEAD `75a07a0`, before: only
`docs/phase2/` untracked. Phase 1 checkout before and after: `phase1/qualification` = upstream, HEAD `75a07a0`, the
same 7 modified + 2 untracked entries, nothing staged. No stash, reset, checkout or clean anywhere.

### WS-A3: production PostgreSQL start-up protection

*Found.* `databaseIsolationProblems` (in `env.ts`) only acted when Vercel or Railway announced themselves; on
Antideploy / self-hosted it returned nothing. It ran only at server start, **after** `hosted-migrate.mjs` had already
applied migrations.

*Plan.* One dependency-free module shared by both start-up steps; classification by explicit declaration, never by
guessing the host; unknown refused; run it before `migrate deploy`.

*Done.*
- New `src/server/config/database-environment.mjs`: `hostedDeployment` (moved, unchanged), `classifyServerEnvironment`,
  `databaseEnvironmentProblems`. Rules: not production or `AHAROS_DESKTOP=1` → not checked; Vercel / Railway → the
  platform's tier; any other production server on PostgreSQL → `RESTORA_DEPLOYMENT_ENVIRONMENT` must be `production`
  or `staging` (missing or other value refused, value never echoed). Then `RESTORA_DATABASE_ENVIRONMENT` must equal
  the tier; without a platform `PRODUCTION_DATABASE_HOST` is required; staging may not use that host via
  `DATABASE_URL` or `DIRECT_DATABASE_URL`; production must. Neon `ep-x-pooler.…` ≡ `ep-x.…`.
- `src/server/config/env.ts`: `hostedDeployment` and `databaseIsolationProblems` now re-export the shared module
  (same names; callers unchanged). `sharedRateLimitDeployment` (AUTH-03) deliberately unchanged, so a declared
  staging server without a platform still needs `RATE_LIMIT_STORE=database` (nothing relaxed).
- `scripts/hosted-migrate.mjs`: `environmentGuardProblems` runs first in `main()`; on a problem it prints the
  variable-only reasons and returns 1 before the schema check, before Prisma starts.
- Harnesses that start a production-mode server and may use PostgreSQL declare themselves as non-production:
  `playwright.config.ts`, `scripts/ops/verify-runtime.mjs` (`staging`, `staging`, `production-database.invalid`).
- `deploy/antideploy/README.md`: the three variables, and "set them before deploying a build that contains WS-A3".
- Tests: new block in `tests/config/env-validation.test.ts` (10 cases); new block in `tests/ops/hosted-migrate.test.ts`
  (4 cases). Fixture changes: the AUTH-03 baseline in `env-validation.test.ts` (2 assertions) and the Phase 9
  baseline in `tests/ops/infrastructure.test.ts` were valid **only** because an undeclared PostgreSQL server used to
  start; they now carry the declarations. No refusal assertion removed or loosened. Vercel / Railway tests untouched.
- Intended behaviour differences on Vercel / Railway (A3-6): `DIRECT_DATABASE_URL` is checked as well; Neon
  pooled / direct hosts compare equal; an invalid or contradicting `RESTORA_DEPLOYMENT_ENVIRONMENT` is refused.

### WS-A4: role passwords in `backup-drill.mjs`

*Found.* Step 7 built `psql -v owner_password='<pw>' …`: every password in the process list, and in shell history
when the `DRILL_*_PASSWORD` variables are typed inline. Values were also spliced into SQL unescaped.

*Done.*
- New `scripts/ops/role-passwords.mjs`: passwords from `DRILL_ROLE_PASSWORDS_FILE` (JSON; only the path appears in
  history), else `DRILL_<ROLE>_PASSWORD`, else the existing disposable-database defaults. Control characters refused.
  Each becomes an `E'…'` SQL literal (correct whatever `standard_conforming_strings` is), quoted again for psql's
  `\set`, and written to psql's **stdin**: `psql -X -q -v ON_ERROR_STOP=1 -f - -f <roles file> -d <db>`.
  `pg-roles.sql` is unchanged (it still reads `:owner_password` etc.).
- psql errors pass through `redactPasswords` (raw and escaped forms). The drill prints only the password **source**.
- `backup-drill.mjs` also refuses password-like options (`--password`, `--owner-password`, `--secret`, `--pwd`, …)
  and an `--admin` URL that contains a password (use `DRILL_ADMIN_URL`).
- Test: new `tests/ops/role-passwords.test.ts` (7 cases).
- Not covered (risks P2-R18, P2-R20): PostgreSQL's server log on a failing `ALTER ROLE`; the manual `psql -v` form
  in `docs/production-runbook.md` and the `pg-roles.sql` header (outside the approved scope).

### WS-A1: non-root containers

*Inspected.* Base `node:22-bookworm-slim` (has user `node`, uid 1000). Runtime writes: exports → `os.tmpdir()`
(`/tmp`) unless `EXPORT_DIR`; Next `.next/cache`; `tableLabels.ts` writes relative to cwd; no ISR / `revalidate`.
Prisma engines live in `node_modules` (installed at build); `migrate deploy` runs at start through the hosted
`prisma.config.ts`. Ports: `${PORT:-3000}`.

*Choice.* Switch to `USER node` right after `WORKDIR` (after `apt-get`, which stays root), `chown node:node /app`,
and `COPY --chown=node:node`, so `npm ci`, the build, migrate-on-start and `next start` all run as uid 1000 and own
every in-tree path they write. A `chown -R` after the build was rejected (duplicates `node_modules` in a new layer).
Residual: the app user can write its own code; tightening it needs a verified container first.

*Done.* `Dockerfile`, `deploy/railway/Dockerfile` (final stage only; the Railway staging stage is build-only).
Static regression test `tests/ops/dockerfile-nonroot.test.ts`.

*Container verification:* **BLOCKED**. Docker is not installed (`docker: command not found`). No image built or run;
non-root operation, Prisma engine access, startup migration and runtime permissions are **unverified**.

### WS-E1: anomaly messages without ids

*Found.* Three detector messages in `anomaly.ts` carried full database ids: PRICE_SPIKE (vendor and material),
NEGATIVE_STOCK and COUNT_VARIANCE (material). The same text is the notification body.

*Done.* `namesById` (one `findMany` per detector, scoped to the organization) names the material / vendor; a missing
row prints "unknown material / vendor", never the id. `entityType` / `entityId` and dedupe are unchanged. Existing
rows are not rewritten. `tests/domain/anomaly.test.ts`: exact NEGATIVE_STOCK and PRICE_SPIKE texts, notification body,
a new COUNT_VARIANCE case; the "stable rates" assertion no longer relies on an id in the text. `e2e/anomalies.spec.ts`
finds rows by material name and asserts the id is absent.

*Left as is (Decision P2-9).* `payment.ts` messages use `order #` + the last 6 characters of the id, the short order
reference also printed on bills; not a full database id.

### WS-E2: duplicated Reconciliation filter label

*Found.* `SelectFilter` always rendered an "any" entry (value ""); the Reconciliation screen labelled it "Daily
payments" and mapped "" to PAYMENTS, so "Daily payments" appeared twice for one meaning.

*Done.* `SelectFilter` accepts `anyLabel={null}` to omit the entry (default "All" unchanged for every other screen);
the Reconciliation screen passes `null`. Acceptance criterion E2-1 corrected accordingly (no "any" meaning exists).
Test: new `tests/ui/reconciliation-filter.test.tsx` (4 cases).

### Checks run (exact commands, results)

| # | Command | Result |
|---|---|---|
| 1 | `node --check` on `src/server/config/database-environment.mjs`, `scripts/hosted-migrate.mjs`, `scripts/ops/role-passwords.mjs`, `scripts/ops/backup-drill.mjs`, `scripts/ops/verify-runtime.mjs` | 5/5 OK (role-passwords re-checked after the last edit: OK) |
| 2 | `node p2-smoke.mjs C:/Users/ADMIN/Documents/restora-next-phase2` (session scratchpad; plain Node, imports the changed `.mjs` modules, mirrors the key vitest assertions and the static Dockerfile check) | **18/18 PASS**, exit 0 |
| 3 | `git diff --check` (Phase 2 worktree) | clean |
| 4 | `git -C restora-next status --short --branch`; `rev-parse HEAD` (Phase 1 checkout) | unchanged: same 7 M + 2 ?? entries; HEAD `75a07a0` |
| 5 | Review of every changed file and of the complete `git diff` | done; one fix made (control-character regex replaced, `no-control-regex`) |

| Not run | Reason |
|---|---|
| vitest: `tests/config/env-validation.test.ts`, `tests/ops/{hosted-migrate,infrastructure,role-passwords,dockerfile-nonroot}.test.ts`, `tests/domain/anomaly.test.ts`, `tests/ui/reconciliation-filter.test.tsx` | NOT RUN: no `node_modules` (P2-5 / P2-10); 0.56 GB free RAM |
| ESLint, `tsc --noEmit`, `next build` | NOT RUN: no `node_modules`; `tsc` / build are CI-only on this PC |
| Browser E2E (`e2e/anomalies.spec.ts`, `e2e/reconciliation.spec.ts`) | NOT RUN: CI (B-10) |
| Container build and run (A1-1, A1-2, A1-4, A3-7) | **BLOCKED**: no Docker |
| `backup-drill.mjs --roles-file` on PostgreSQL (A4-2) | **BLOCKED**: no PostgreSQL / `psql` |
| Full regression | Not authorized |

**Files changed (uncommitted).** Modified: `Dockerfile`, `deploy/railway/Dockerfile`, `deploy/antideploy/README.md`,
`playwright.config.ts`, `scripts/hosted-migrate.mjs`, `scripts/ops/backup-drill.mjs`, `scripts/ops/verify-runtime.mjs`,
`src/components/ui/Filters.tsx`, `src/features/backoffice/finance.tsx`, `src/server/config/env.ts`,
`src/server/services/anomaly.ts`, `e2e/anomalies.spec.ts`, `tests/config/env-validation.test.ts`,
`tests/domain/anomaly.test.ts`, `tests/ops/hosted-migrate.test.ts`, `tests/ops/infrastructure.test.ts`. New:
`src/server/config/database-environment.mjs`, `scripts/ops/role-passwords.mjs`, `tests/ops/role-passwords.test.ts`,
`tests/ops/dockerfile-nonroot.test.ts`, `tests/ui/reconciliation-filter.test.tsx`. Docs: this folder. No migration,
no schema change, no API contract change.

**Outstanding.** P2-10 / P2-5 (install, then run the 7 vitest files one at a time); Docker + disposable PostgreSQL
for A1 / A3-7 / A4-2; P2-9; proposals in risks P2-R20, P2-R21; commit authorization (P2-7).

## 2026-11-17, session 3: final-completion programme, Milestone 0 and first safe tasks

**Authorization.** The Owner's final-completion instruction (2026-11-17): safe, in-scope fixes in this worktree are
authorized without asking item by item; it names P2-R20, P2-R21 and the PostgreSQL server-log exposure (P2-R18) for
investigation and fix. Still not authorized and not done: commit, push, merge, deploy, dependency install, any hosted
resource, multi-outlet, any payment gateway.

**Resources.** 1.14 GB free RAM of 7.69 GB at start (0.61 GB while a vitest group ran); 206 GB free on C:. Docker,
PostgreSQL, `psql`, `gh`: not installed. Chrome extension: not connected. `node_modules` in this worktree: absent.

**Git state (before and after).** `phase2/engineering` @ `75a07a0`, nothing staged, no commit. Phase 1 checkout:
`phase1/qualification` @ `75a07a0` = `origin/phase1/qualification`, the same 7 modified + 2 untracked entries.
`git ls-remote origin`: PR #6 head `75a07a0`; `feat/password-recovery` `0e847bc`; `main` `a80caa9`.

### P2-R21: PostgreSQL harnesses could not start (fixed)

*Verified in code.* `sharedRateLimitDeployment` (`src/server/config/env.ts`) classes any production-mode PostgreSQL
server without a platform variable as production and refuses to start unless `RATE_LIMIT_STORE=database`.
`playwright.config.ts` and `scripts/ops/verify-runtime.mjs` never set it, so the `web-e2e-postgres` job and
`verify-runtime` on PostgreSQL would stop at start-up validation.

*Done.* Both harnesses set `RATE_LIMIT_STORE=database` only when their database URL is PostgreSQL. SQLite runs are
unchanged. The database store's table is part of the committed migrations, and the E2E database is rebuilt per run.

### P2-R20 / P2-R18: role passwords on the command line, in history and in the server log (fixed / reduced)

*Found.* `docs/production-runbook.md` §1.3 and the header of `scripts/ops/pg-roles.sql` told the operator to run
`psql -v owner_password="'…'" …`; §1.1 used `CREATE ROLE … PASSWORD '<strong>'`; `docs/production-infrastructure.md`
restore step 5 said `psql -f scripts/ops/pg-roles.sql`, which cannot work without the three variables.

*Done.*
- New `scripts/ops/apply-roles.mjs`: applies `pg-roles.sql` to a real database with the role passwords sent on psql's
  standard input (the tested `role-passwords.mjs` path). Sources: `ROLE_PASSWORDS_FILE` (JSON) or
  `ROLE_OWNER_PASSWORD` / `ROLE_APP_PASSWORD` / `ROLE_BACKUP_PASSWORD`. No default passwords; identical passwords,
  password-like arguments and a missing database name are refused; errors pass through `redactPasswords` and
  `redactUrl`. Before the passwords it sends a guard that turns off statement logging for the session
  (`log_min_error_statement=panic`, `log_statement=none`, `log_min_duration_statement=-1`), inside a block that
  degrades to a notice when the admin role may not change those settings.
- Documents: runbook §1.1 (`\password`, no `PASSWORD '…'` statement) and §1.3; infrastructure restore step 5; the
  `pg-roles.sql` header. `pg-roles.sql` itself is unchanged below the header.
- `backup-drill.mjs` is unchanged (disposable databases only).

### OPS-K1 (new, found by the restaurant-scenario review): a ticket marked ready by mistake could not be taken back

*Scenario.* "Kitchen marks an item ready incorrectly" (final-completion instruction §5.5). *Reproduced in code:*
`KOT_TRANSITIONS.READY` was `["SERVED"]` only; `updateKOTStatus(kitchen, id, "PREPARING")` on a READY ticket threw
`Cannot move KOT from READY to PREPARING`; the KDS card offered only "Served". No existing test covered a recall.

*Business impact.* The cook has two wrong choices: leave the ticket in "Ready" (the floor is told food is waiting
that does not exist, and the customer tracker shows "Ready"), or mark it "Served" (the ticket leaves the board and the
dish may never be cooked). The measured prep time is recorded too short either way.

*Fix (smallest safe change).*
- `src/constants/enums.ts`: `READY: ["SERVED", "PREPARING"]`; `isKotRecall`.
- `src/server/services/kot.ts`: the recall clears `readyAt` (the next READY stamps the real moment; `acceptedAt` and
  `startedAt` are kept); the audit row records the discarded stamp and `recalled: true`. Kitchen permission
  (`kot.update`) only: floor staff (`kot.serve`) and the cashier are refused by the existing check. SERVED and
  CANCELLED tickets cannot be recalled.
- `src/features/kitchen/kds.ts`, `TicketCard.tsx`: a "Not ready" button on READY tickets (one tap, reversible).
- `src/server/sync/mirrorGuard.ts`: a mirrored cloud order's ticket refuses the recall on the desktop, because the
  cloud applies kitchen steps forwards only (`cloudFeed.ts` would answer SUPERSEDED and the two sides would disagree).
- Effects checked: the order's fulfilment stage and the guest tracker derive from the tickets, so they fall back to
  "Preparing"; the floor notification and the guest "ready" message are both deduplicated per order, so neither is
  sent twice; the token is released only on SERVED / CANCELLED, so it is unaffected.
- Tests: 5 new cases in `tests/domain/kot-lifecycle-timestamps.test.ts`; `tests/ui/logic.test.ts` (`canRecall`);
  `tests/ui/components.test.tsx` (button).
- Not changed: stored history. No migration.

### OPS-N1 (new): the "Order ready" notification showed a database id

*Found.* `kot.ts` raised `ORDER_READY` with `body: kot.orderId`. The Notifications screen (`alerts.tsx`) and the
mobile shell print the body as text, so a waiter read "Order ready" followed by a 25-character id. No screen parses
the body. Same defect class as OBS-V6-02 (WS-E1).

*Fix.* `orderReadyBody`: `Table T6 · Token T17 · order #ABC123` (table, else the channel; the token when the outlet
issues tokens; the short reference printed on the bill). The reference keeps the text unique per order, which the
60-minute dedupe needs. Two tests asserted the old body (`tests/api/routes.test.ts`,
`tests/domain/qr-transaction.test.ts`); they now assert the readable body and that the id is absent. Existing rows
are not rewritten. The short reference is the same convention Decision P2-9 asks the Owner about.

### Checks run

See "Session 3 checks" at the end of this file.

