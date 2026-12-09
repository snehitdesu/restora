# RESTORA Phase 2: acceptance matrix

Date 2026-11-17. Statuses: PASS, FAIL, BLOCKED, NOT RUN, WAIVED. WAIVED is not PASS. A row with only SQLite evidence
on the developer PC is not PASS where the criterion names PostgreSQL, a container, a browser or a hosted environment.

**First increment APPROVED 2026-11-17** (Decision P2-1): WS-A1, A3, A4 and E1, E2. Every other workstream row stays
**PROPOSED**. Criteria were fixed before implementation; rows added during implementation are marked "(added)".

"Plain-Node check" below means `p2-smoke.mjs` (session 2 of the implementation log): 18 assertions run with plain
Node 24 against the dependency-free modules, because vitest cannot run in this worktree (no `node_modules`, Decision
P2-5). It is partial evidence only. It does not turn a vitest, container or database row into PASS.

## Milestone 0

| ID | Criterion | Evidence | Status |
|---|---|---|---|
| M0-01 | Git state recorded before any change | Implementation log, 2026-11-17 entry | PASS |
| M0-02 | Phase 1 checkout unchanged: branch, HEAD `75a07a0`, 7 modified + 2 untracked entries, nothing staged | `git status --short --branch` before and after the worktree was created: identical | PASS |
| M0-03 | Independent Phase 2 branch exists without a destructive command | `git worktree add -b phase2/engineering ../restora-next-phase2 75a07a0`; HEAD verified | PASS |
| M0-04 | Phase 1 documents read in full | Four files read (working-tree versions) | PASS |
| M0-05 | Phase 2 scope source established | No specification exists; scope marked PROPOSED | PASS |
| M0-06 | Architecture mapped with stated depth | `PHASE_2_ARCHITECTURE_AUDIT.md` | PASS (depth limits in its §5) |
| M0-07 | Six Phase 2 documents and the implementation log exist | This folder | PASS |
| M0-08 | Baseline test evidence on the Phase 2 branch | — | **NOT RUN**: 0.70 GB free RAM; no `node_modules` in the worktree (Decision P2-5) |

## Workstream A: hosted container hardening (A1, A3, A4 APPROVED; A2 PROPOSED)

| ID | Criterion | Test / command | Env | Status |
|---|---|---|---|---|
| A1-1 | Both Dockerfiles run the server as a non-root user; migration and `next start` still work | Image build + run against a disposable PostgreSQL; `id -u` in the container is not 0 | Docker | **BLOCKED**: Docker is not installed on DEV (`docker: command not found`). No container was built or run. Non-root success is **not** claimed |
| A1-2 | Files the server writes at run time (exports directory, Next cache) are writable by that user | Same run; an export job completes | Docker | **BLOCKED** (as A1-1) |
| A1-3 (added) | Static: the final stage of both Dockerfiles switches to `USER node` before `npm ci`, build and `CMD`, never back to root; every later `COPY` is `--chown=node:node`; `apt-get` stays before the switch | `tests/ops/dockerfile-nonroot.test.ts` | DEV | NOT RUN (vitest unavailable). Plain-Node check: PASS (2/2). A regression guard only; not container evidence |
| A1-4 (added) | Prisma engines, `prisma migrate deploy` (hosted `prisma.config.ts` loader) and `next start` work under uid 1000 with a read/write `/app` | Same container run as A1-1, including a first start on an empty disposable database | Docker + PG | **BLOCKED** (as A1-1) |
| A2-1 | Decision recorded: Docker `HEALTHCHECK` or platform probe; if added, it calls `/api/health/ready` and does not mask a migration failure | Review + container run | Docker | NOT RUN (not in the approved increment) |
| A3-1 | A production-tier PostgreSQL server with no platform variable refuses to start unless the database environment is declared and matches | New `describe` block in `tests/config/env-validation.test.ts` (10 cases) | DEV | NOT RUN (vitest unavailable). Plain-Node check of `database-environment.mjs`: PASS (9 assertions) |
| A3-2 | Desktop and local development start-up are unaffected | Existing `tests/config`, `tests/desktop` groups, plus the new "unaffected" case | DEV | NOT RUN. Plain-Node check (desktop, development, test, SQLite production-mode): PASS |
| A3-3 | Existing Vercel / Railway isolation behaviour unchanged | Existing env-validation Vercel / Railway tests, unmodified | DEV | NOT RUN. Those tests are unmodified; their exact messages are reproduced by the plain-Node check: PASS. Two **intended** differences, see A3-6 |
| A3-4 (added) | `scripts/hosted-migrate.mjs` applies the same guard **before** `migrate deploy`; a refused server prints no URL, starts no Prisma process, exits 1 | New `describe` block in `tests/ops/hosted-migrate.test.ts` | DEV | NOT RUN (vitest). Plain-Node check: PASS |
| A3-5 (added) | Test fixtures whose valid baseline is an undeclared PostgreSQL production server now declare it; no refusal assertion was removed or relaxed | `tests/config/env-validation.test.ts` (AUTH-03 baseline, 2 lines), `tests/ops/infrastructure.test.ts` (baseline) | DEV | Review: done (diff). Execution NOT RUN |
| A3-6 (added) | Intended behaviour changes on Vercel / Railway are recorded: (a) `DIRECT_DATABASE_URL` is now checked against `PRODUCTION_DATABASE_HOST` too (stricter); (b) Neon `ep-x-pooler` and `ep-x` count as the same host (stricter for staging; removes a false refusal for production); (c) an invalid or contradicting `RESTORA_DEPLOYMENT_ENVIRONMENT` is refused (stricter) | Implementation log, session 2 | — | Recorded |
| A3-7 (added) | Container start on Antideploy-like settings: missing declarations stop the container before migration | Container run | Docker + PG | **BLOCKED** (no Docker, no PostgreSQL) |
| A4-1 | With `--roles-file`, no role password appears in any child-process argument list | `tests/ops/role-passwords.test.ts` (7 cases) | DEV | NOT RUN (vitest). Plain-Node check (argument list, stdin round trip under a model of psql / SQL quoting, control characters, sources, redaction, refusal of password arguments): PASS |
| A4-2 | The drill still creates the roles | `backup-drill.mjs --roles-file` on a disposable PostgreSQL | PG | **BLOCKED**: no PostgreSQL server or `psql` on DEV. psql's real parsing of the stdin `\set` lines is therefore **unverified** |
| A4-3 (added) | A password never reaches a log: the drill prints only the password source; a psql error is passed through `redactPasswords` | Same unit file + review | DEV | NOT RUN (vitest). Plain-Node check: PASS. PostgreSQL's own server log (`log_min_error_statement`) is outside the script: see risk P2-R18 |

## Workstream B: hosted reliability (PROPOSED)

| ID | Criterion | Env | Status |
|---|---|---|---|
| B1-1 | `/api/cron/worker` and `/api/cron/payments` refuse a missing or wrong bearer and run one idempotent tick with the right one, on a non-Vercel hosted configuration | DEV | NOT RUN |
| B1-2 | `CRON_SECRET` is validated wherever the cron route is reachable, not only on Vercel | DEV | NOT RUN |
| B1-3 | A job due while the app is idle runs on time through the external scheduler | STG | BLOCKED (scheduler not chosen) |
| B2-1 | An export survives a redeploy and downloads | STG | BLOCKED (bucket not configured) |
| B3-1 | An induced failure delivers an alert to the Owner's destination | STG | BLOCKED (destination not chosen) |
| B4-1 | Invitation, reset and receipt e-mails reach a test inbox | STG | BLOCKED (provider not chosen) |

## Workstream C: Zod 4 (PROPOSED)

| ID | Criterion | Env | Status |
|---|---|---|---|
| C-1 | `npm audit --omit=dev --audit-level=high` reports no high advisory | DEV / CI | NOT RUN |
| C-2 | `tsc --noEmit` exit 0 | CI | BLOCKED (B-10) |
| C-3 | Full regression on SQLite and PostgreSQL 16 / 17 with no changed API error contract unless reviewed | CI | BLOCKED (B-10) |
| C-4 | `assertJsonBounds` still runs before every request-body parse | DEV | NOT RUN |

## Workstream D: Vercel code removal (PROPOSED)

| ID | Criterion | Env | Status |
|---|---|---|---|
| D-1 | Owner has completed Phase 1 Decision 12 steps 1–3 | — | BLOCKED (Owner) |
| D-2 | No `VERCEL` reference remains in `src` or `scripts`; hosted, desktop and Railway start-up validation unchanged | DEV + CI | NOT RUN |

## Workstream E: recorded defects (E1, E2 APPROVED; E3, E4 PROPOSED)

| ID | Criterion | Env | Status |
|---|---|---|---|
| E1-1 | Price-spike anomaly text names the vendor and material, not their ids, on the screen and in the notification; existing anomalies still render | DEV: `tests/domain/anomaly.test.ts` (PRICE_SPIKE message + notification body). Browser: `e2e/anomalies.spec.ts` ANOMALY-001/002 (rows found by material name, id absent) | NOT RUN (vitest unavailable; browser E2E needs CI). Stored messages are not rewritten (no migration): rows raised before the fix keep their old text and still render as plain text |
| E1-2 (added) | The other two detector messages with raw ids (NEGATIVE_STOCK, COUNT_VARIANCE) name the material too | DEV: `tests/domain/anomaly.test.ts` (exact NEGATIVE_STOCK text; new COUNT_VARIANCE case) | NOT RUN |
| E1-3 (added) | The "stable rates" test no longer depends on an id inside the message (it now matches the anomaly's GRN line) | Review | Done (diff). Execution NOT RUN |
| E2-1 | Reconciliation "Kind" filter shows each option once ~~with a distinct "any" label~~. **Criterion corrected:** the filter has no "any" meaning (an empty value always became PAYMENTS), so the "any" entry is removed rather than relabelled | DEV: `tests/ui/reconciliation-filter.test.tsx` (options listed once, with and without optional features; no blank entry; choosing VENDOR queries VENDOR; `SelectFilter` default unchanged) | NOT RUN (vitest unavailable). Browser: `e2e/reconciliation.spec.ts` still selects `VENDOR` by value: NOT RUN (CI) |
| E3-1 | Retention / campaign analytics | — | BLOCKED (no requirement, Decision P2-4) |
| E4-1 | Replenishment evaluation does not delay other worker jobs at 300 outlets | DEV | NOT RUN |

## Workstreams F, G

| ID | Criterion | Status |
|---|---|---|
| F1 | Sync V2 | BLOCKED (numbering decision, tax reviewer). Not built |
| F2 | Desktop-to-hosted migration tool | BLOCKED (Owner decision) |
| G-1 | Full SQLite regression, all 326 files including `tests/e2e` | NOT RUN |
| G-2 | `tsc --noEmit`, `next build` | BLOCKED (memory / B-10) |
| G-3 | PostgreSQL 16 / 17, browser E2E, packaged desktop | BLOCKED (B-10, no local infrastructure) |

## Phase 2 gate

| ID | Criterion | Status |
|---|---|---|
| GATE-1 | Scope approved | PARTIAL: first increment approved 2026-11-17; the rest PENDING (P2-1) |
| GATE-2 | Every approved row PASS or WAIVED with evidence | **NOT MET**: no approved row is PASS. Vitest rows NOT RUN (P2-5); container rows BLOCKED (no Docker); PostgreSQL rows BLOCKED |
| GATE-3 | Phase 1 evidence and branch unchanged by Phase 2 | PASS as of 2026-11-17 session 2 (`git status --short --branch` and HEAD `75a07a0` identical) |
