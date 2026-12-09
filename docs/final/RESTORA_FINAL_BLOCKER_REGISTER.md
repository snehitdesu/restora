# RESTORA final completion: consolidated backlog and blocker register

| | |
|---|---|
| Date | 2026-11-17 (final-completion programme, session 1: Milestone 0 and first safe tasks) |
| Phase 1 | `C:\Users\ADMIN\Documents\restora-next`, `phase1/qualification` @ `75a07a0`, 7 modified + 2 untracked, nothing staged |
| Phase 2 | `C:\Users\ADMIN\Documents\restora-next-phase2`, `phase2/engineering` @ `75a07a0` (never pushed), uncommitted work only |
| Phase 1 verdict | **NOT COMPLETE: EXTERNAL DEPENDENCIES BLOCKED** (unchanged) |
| Phase 2 verdict | **IMPLEMENTED, NOT QUALIFIED** (unchanged) |
| Gate A (technical) | **NOT MET** |
| Gate B (restaurant operations) | **NOT RUN** |
| Production readiness | **NOT READY: BLOCKED BY EXTERNAL DEPENDENCIES** |

Statuses: PASS, FAIL, BLOCKED, NOT RUN, WAIVED. WAIVED is never PASS. Evidence for everything executed in this
session is in `RESTORA_FINAL_EXECUTION_REPORT.md`. The Phase 1 and Phase 2 registers stay authoritative for their own
items; this file orders all of them into one backlog and adds nothing to their statuses.

## 1. What the development PC can and cannot do (measured 2026-11-17)

| Capability | State |
|---|---|
| RAM | 7.69 GB total, **1.14 GB free** at start |
| Disk | 206 GB free |
| Node | v24.20.0 |
| `node_modules` | Phase 1 checkout: yes. Phase 2 worktree: **no** (install needs approval) |
| Docker, PostgreSQL server, `psql`, `gh` | **Not installed** |
| Chrome extension (read GitHub as the Owner) | **Not connected** |
| GitHub Actions | Run `43911326376`: 8/8 jobs ended before a runner was assigned; cause unread (B-10) |

Consequence: SQLite vitest, plain-Node checks, source review and documentation can run here. `tsc`, `next build`,
PostgreSQL 16/17, browser E2E, containers and the packaged Windows app cannot. Those rows stay BLOCKED until either CI
works or the Owner approves local installs on a machine with enough memory.

## 2. Backlog, in execution order

### 2.1 Done or running in this session (no approval needed)

| # | Item | Result |
|---|---|---|
| S1-1 | Read-only audit of both checkouts, Git state, remote refs, all Phase 1 and Phase 2 documents, both uncommitted diffs | Done. State matches the recorded handover; nothing lost |
| S1-2 | Phase 1 SQLite regression on `75a07a0` + working tree, **all** directories including `tests/e2e` | See the execution report §3 |
| S1-3 | Phase 2 risk P2-R21: PostgreSQL E2E harness and `verify-runtime.mjs` never set `RATE_LIMIT_STORE=database` | Fixed in the Phase 2 working tree. Execution on PostgreSQL BLOCKED |
| S1-4 | Phase 2 risk P2-R20: runbook and `pg-roles.sql` told operators to pass role passwords on the `psql` command line | Fixed: new `scripts/ops/apply-roles.mjs`, three documents and the SQL header corrected. Execution on `psql` BLOCKED |
| S1-5 | Phase 2 risk P2-R18: role password in the PostgreSQL server log on a failing `ALTER ROLE` | Reduced for real databases (statement-log guard in `apply-roles.mjs`). Unverified on a server: BLOCKED |
| S1-6 | The seven focused Phase 2 vitest files | See the execution report §4 |
| S1-7 | `npm audit --omit=dev` | 1 high (zod GHSA-mrhx-c7xc-m3w5), unchanged |
| S1-8 | CI annotation (B-10) | **BLOCKED**: no authorized route (private repository, no `gh`, Chrome extension not connected). The stored git credential was not used |

### 2.2 Owner approvals that unblock the most work (requests in §4)

| Order | Approval | Unblocks |
|---|---|---|
| 1 | R-1: annotation text of run `43911326376`, or a read route to it | B-10, therefore every CI row: `tsc`, build, PostgreSQL 16/17, browser E2E, Windows packaging, rehearsal, backup drill |
| 2 | R-2: commit + push the Phase 1 4th commit | The CI run that carries the rehearsal and backup-drill steps |
| 3 | R-3: `npm ci` in the Phase 2 worktree | ESLint and vitest in place; the running application for the restaurant simulation (Milestone 4) |
| 4 | R-4: Zod waiver or Zod 4 migration | B-09 / SEC-09 |
| 5 | R-5: hosting baseline, staging database, backup, monitoring, incident contacts | B-02, B-03, B-04, B-06, B-07, P1-27, Antideploy plan |
| 6 | R-6: isolated Windows machine + rc.5 retention | B-05, P1-28, W1–W14 |
| 7 | R-7: restored database copy | B-08 / DB-05 |
| 8 | R-8: commits on `phase2/engineering` | Reviewable Phase 2 history |

### 2.3 Remaining engineering work, by milestone

| Milestone | Work | Depends on | Status |
|---|---|---|---|
| 1 Phase 1 closure | Update the four Phase 1 documents with this session's regression evidence | Regression complete | This session |
| 1 | CI qualification run (`scope=qualification`): SQLite, PG16, PG17, browser E2E, Windows packaging, rehearsal, backup drill | R-1, R-2 | BLOCKED |
| 1 | Restored-copy rehearsal of the 8 pending PostgreSQL migrations | R-7 | BLOCKED |
| 1 | Clean-Windows W1–W14, upgrade rc.5 → rc.6, downgrade refusal | R-6 | BLOCKED |
| 2 Phase 2 closure | Seven focused vitest files in place, ESLint on changed files | R-3 (a disposable copy was used this session) | See report |
| 2 | `tsc`, `next build`, browser E2E (`anomalies`, `reconciliation`) | CI | BLOCKED |
| 2 | Container build and run as uid 1000 on a disposable PostgreSQL (A1-1, A1-2, A1-4, A3-7); real `psql` for A4-2 and `apply-roles.mjs` | Docker + PostgreSQL (CI or approved install) | BLOCKED |
| 2 | A2 Docker `HEALTHCHECK` decision; B1 cron secret validation off Vercel; P2-9 order reference in messages | Owner decisions P2-1, P2-9 | NOT RUN |
| 3 Product audit | Module-by-module classification with defect IDs (POS, KDS, tables, reservations, billing, split billing, staff, roles, menu, modifiers, recipes, inventory, forecasting, suppliers, RFQ, PO, GRN, analytics, reports, guest ordering, auth, recovery, desktop, cloud, jobs, printing, backup, logging, install/update) | Reading only for the first pass; verification needs the running app | NOT RUN |
| 4 Restaurant simulation | Synthetic outlet; accounts for Owner, Manager, Cashier, Captain, Kitchen, Store, Accountant, guest; a full day (opening → closing) through the real API and screens; the 17 failure scenarios; server-side denial checks | R-3 and ≥ 2 GB free RAM for a production-mode server (or CI E2E) | NOT RUN |
| 5 Reliability | Restart during service, session expiry mid-operation, job failure, reconciliation of bills / stock / procurement against source rows | Running app | NOT RUN |
| 6 Production qualification | Desktop, database, container, staging architecture, backup / restore, monitoring, release procedure; Antideploy deployment plan | R-1 … R-7 | BLOCKED |
| 7 Final assessment | The nine `docs/final` documents complete, with evidence per gate criterion | All above | NOT RUN |

Role mapping for Milestone 4 (from `src/server/auth/rbac.ts`): Owner = `OWNER`; General Manager = `MANAGER`;
Cashier = `CASHIER`; Waiter/Captain = `CAPTAIN`; Kitchen Manager = `KITCHEN`; Inventory Manager = `STORE`;
Procurement Manager = `STORE` (creates indents, purchase orders, GRNs) with `MANAGER` for purchase approval, since
there is no separate procurement role; Accountant = `ACCOUNTANT`; Customer = guest QR ordering (hosted edition only;
deferred in the desktop edition by `src/lib/edition.ts`).

## 3. Open blockers (all carried, none closed this session unless stated)

| ID | Blocker | Owner of the next action | Status |
|---|---|---|---|
| B-01 | CI-only evidence (`tsc`, build, PG16/17, E2E, packaging) | Owner (via B-10) | BLOCKED |
| B-02 / B-03 | Antideploy `RATE_LIMIT_STORE`, `PUBLIC_BASE_URL`, `TRUSTED_PROXY_HOPS` | Owner | BLOCKED |
| B-04 | Hosted backup: storage, key custody, schedule, restore owner | Owner | BLOCKED |
| B-05 | Isolated Windows machine for W1–W14 | Owner | BLOCKED |
| B-06 | Staging deployment and S1–S24 | Owner | BLOCKED |
| B-07 | Monitoring and alert destination | Owner | BLOCKED |
| B-08 | Restored-copy rehearsal of 8 pending migrations | Owner | BLOCKED |
| B-09 | Zod high advisory: waiver or migration | Owner | BLOCKED |
| B-10 | GitHub Actions starts no job | Owner | BLOCKED |
| P1-27 | Incident contacts | Owner | OPEN |
| P1-28 | rc.5 installer retained only in git-ignored `dist-desktop/` | Owner | OPEN |
| P1-30 | Vercel integration still linked | Owner | OPEN |
| P1-32 | Container start applies pending migrations to whatever database it is given | Owner (P2-6) | OPEN; guard written in Phase 2 (WS-A3) |
| P2-2 | Hosting record conflict: "fresh Antideploy account" vs the recorded live app `restora-website` and Railway / Neon staging | Owner | OPEN. Until answered, every hosted resource is treated as non-existent and none is touched |
| P2-R14 | A file named `restora-staging-secret.txt` sits in `C:\Users\ADMIN\Documents` (not opened) | Owner | OPEN |
| P2-R17 | Non-root image never run | Docker | BLOCKED |
| P2-R19 | Real `psql` parsing of the stdin password script | PostgreSQL client | BLOCKED |
| P2-R23 | `tsc` never run on the Phase 2 changes | CI | BLOCKED |
| DOC-1 | Seven of the nine `docs/final` documents do not exist yet (engineering audit, simulation, operational acceptance, security audit, production readiness, release checklist, known limitations) | Milestones 3–7 | NOT RUN. Not created empty, so that no file implies work that has not happened |

## 4. Approval requests

Each request: action, why, what changes, risk, rollback, exact authorization asked for.

**R-1 Read the CI failure (B-10).** *Action:* the Owner opens
`https://github.com/snehitdesu/restora/actions/runs/43911326376`, copies the annotation text, and pastes it; or
connects the Claude Chrome extension; or approves installing GitHub CLI. *Why:* all eight jobs died before a runner was
assigned, so no log exists and the cause cannot be inferred. *Changes:* nothing. *Risk:* none (read-only). *Rollback:*
n/a. *Authorization asked:* one of the three routes. Billing, limits and permissions are not touched by Claude.

**R-2 Phase 1 4th commit and push.** *Action:* commit exactly these 8 paths on `phase1/qualification` and push
normally: `.github/workflows/ci.yml`, `scripts/ops/pg-upgrade-rehearsal.mjs`,
`tests/domain/coders-cafe-seed.test.ts`, `tests/domain/windows-printing.test.ts`, and the four `docs/phase1/*.md`.
*Why:* the CI steps for the synthetic upgrade rehearsal and the backup drill exist only in the working tree. *Changes:*
one commit on PR #6's branch; CI is triggered. *Risk:* CI may still not start (B-10); a Vercel preview may build
(P1-30). *Rollback:* `git revert` of that commit. *Authorization asked:* "commit the 8 listed files and push
`phase1/qualification`". `.local-safety-backup/` stays excluded. No merge.

**R-3 `npm ci` in `restora-next-phase2`.** *Why:* tests, ESLint and the running application cannot start there.
*Changes:* a `node_modules` folder (about 1–2 GB, git-ignored). *Risk:* memory pressure during the install on a PC
with about 1 GB free; run alone. *Rollback:* delete the folder. *Authorization asked:* "run `npm ci` in the Phase 2
worktree".

**R-4 Zod.** Choose (A) sign the waiver in `docs/phase1/PHASE_1_OWNER_DECISIONS.md` (result: WAIVED, not PASS), or
(B) approve the Zod 4 migration as its own change (needs R-3 and working CI: 13 `.errors`, 4 `z.record`, 156
`.default()` reviews, changed messages). Recommendation: A now, B once CI works.

**R-5 Hosting decisions.** State whether the recorded Antideploy app `restora-website`, the Railway staging service and
the Neon projects still exist and what each is (production, staging, abandoned). Supply: public URL, proxy chain
evidence, backup storage and key holder, monitoring service and alert destination, incident contacts. Nothing hosted is
read or changed until then.

**R-6 Windows qualification machine.** Provide an isolated Windows VM or PC (not the development PC, which holds a
real installation in `%APPDATA%\Aharos`) and approve a retention location for the rc.5 installer.

**R-7 Restored database copy.** Authorize a disposable restored copy of the production database on PostgreSQL 17 for
the 8-migration rehearsal (needs R-5 backup decisions first).

**R-8 Phase 2 commits.** Approve commits on `phase2/engineering` per reviewed change set, explicit paths, no push
until asked.

**R-9 Local PostgreSQL / Docker (optional alternative to CI).** Only if CI stays unavailable: approve installing
PostgreSQL 17 client and server (about 300 MB RAM when running) for PG evidence. Docker Desktop is **not** recommended
on this PC (7.7 GB RAM in total).
