# RESTORA Phase 2: master plan

| | |
|---|---|
| Date | 2026-11-17 (session 1) |
| Branch / base | `phase2/engineering` (local only), created from `75a07a02b32e2f111b60505283b0b9cef573c048` |
| Worktree | `C:\Users\ADMIN\Documents\restora-next-phase2` (separate from the Phase 1 checkout) |
| Milestone | 0: repository and architecture baseline |
| Scope status | **PROPOSED. No Phase 2 scope has been approved by the Owner.** |
| Phase 1 | NOT COMPLETE: EXTERNAL DEPENDENCIES BLOCKED (unchanged; see `../phase1/`) |

## 1. Where the scope comes from

**No authoritative Phase 2 specification exists in the repository.** The search covered `docs/**`, the root status
files, the decision logs and the owner-decision registers. "Phase 2" appears in the repository with four unrelated
meanings, none of which is this programme:

| Occurrence | Meaning | Status |
|---|---|---|
| `docs/phase2-transaction.md` | Original build phase 2 (QR → POS → payment → KOT), 2026-10 | Built long ago |
| `PHASE2_*.md` (repository root) | Coders' Cafe onboarding UI, 2026-11-01 | Historical |
| `docs/database/*QUALIFICATION.md` | Section 2 of the technical-qualification prompt (database) | Part of Phase 1 |
| `docs/audit-2026-11-13/RESTORA_REMEDIATION_ROADMAP.md` | "Phase 2: production reliability" (jobs, exports, messaging, alerts) | Closest match; partly built since |

Everything in §4 is therefore a **proposal** assembled from unfinished work that the repository itself records. Nothing
in §4 may be implemented as "approved" until the Owner answers Decision P2-1 (`PHASE_2_OWNER_DECISIONS.md`).

## 2. Objective (PROPOSED)

Move RESTORA from "engineering qualified on a developer PC" towards "operable as a hosted service and a desktop
product" by closing the engineering gaps that do not depend on external parties, while the Phase 1 external gates
(CI, staging, backups, Windows machine) are pursued separately by the Owner.

## 3. Scope classes

### 3.1 Approved scope

None. The only instructions in force are the safety rules and the two exclusions in §3.3.

### 3.2 Proposed scope

See §4. Each workstream is marked with what it depends on.

### 3.3 Explicitly excluded (by recorded decision)

| Item | Source |
|---|---|
| Multi-outlet / multi-restaurant portfolio, central kitchen, franchise | `docs/v6/DEFERRED_FEATURES.md` F-1; Phase 2 instruction |
| SBI UPI / any online payment gateway | Phase 2 instruction; `docs/architecture/RESTORA_PRODUCTION_ARCHITECTURE.md` §2 |
| Razorpay re-activation (V6 increment 15) | `docs/v6/RESTORA_V6_FINAL_ENGINEERING_HANDOVER.md` §1 |
| Better Auth | Rejected 2026-11-16 (`docs/v6/BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`) |
| Live Zomato / Swiggy adapters | No partner API documentation; endpoints will not be invented |
| Production deployment, production migrations, production data | Safety rules |
| Changing the migrate-on-start strategy | Needs its own architectural review (Decision P2-6) |

## 4. Proposed workstreams

Verified against the code on 2026-11-17 (`PHASE_2_ARCHITECTURE_AUDIT.md`). "Local" means it can be built and tested on
the developer PC without any external service.

| WS | Title | Content | Source | Depends on |
|---|---|---|---|---|
| A | Hosted container hardening | A1 non-root `USER` in `Dockerfile` and `deploy/railway/Dockerfile`. A2 decide on a Docker `HEALTHCHECK` vs the platform probe on `/api/health/ready`. A3 an explicit database-environment guard for hosts with no platform variable (Antideploy), as proposed in the production architecture §4. A4 `backup-drill.mjs --roles-file` stops passing role passwords on the `psql` command line | Phase 1 P1-32, D1; architecture §4 | Local for code. Image build and run: **no Docker on DEV** (BLOCKED locally) |
| B | Hosted reliability | B1 scheduled worker for idle hosts: `/api/cron/worker` exists and is bearer-protected, but its comments, `vercel.json` and env validation are Vercel-specific. B2 durable exports: S3 storage code exists (`exportStorageS3.ts`), not configured. B3 alert delivery: `raiseAlert` + `ALERT_WEBHOOK_URL` exist, delivery never tested end to end. B4 messaging provider | Audit roadmap Phase 2 (2.1–2.4); product blockers B-12, B-14, B-15 | B1 code: local. Activation of B1–B4: Owner chooses scheduler, bucket, alert destination, e-mail provider |
| C | Zod 4 migration | Remove GHSA-mrhx-c7xc-m3w5 at the source. Plan: `docs/engineering-master/ZOD4_MIGRATION.md`; sizing in Phase 1 master §8 | Phase 1 B-09 / Decision 6 option B | Owner chooses A (waiver) or B (migrate). Needs full `tsc` and full regression: not possible on DEV at 0.7 GB free RAM, so it needs CI (B-10) |
| D | Vercel code removal | Delete `vercel.json`, `docs/vercel-investor-demo.md` and the `VERCEL=1` branches (`env.ts`, `worker.ts`, `exportJobs.ts`, two scripts) with their tests | Phase 1 master §10.1 step 4, "recommended after Phase 1" | Phase 1 Decision 12 steps 1–3 (Owner, Vercel dashboard) first. Touches env validation covered by Phase 1 evidence |
| E | Recorded product defects and gaps | E1 OBS-V6-02: price-spike anomaly message shows database ids. E2 OBS-V6-03: Reconciliation "Kind" filter lists "Daily payments" twice. E3 customer retention / campaign analytics screen (does not exist). E4 R-12: replenishment evaluation is sequential per outlet inside the worker tick | V6 tracker evidence log; V6 handover §3 row 11; engineering risk register | E1, E2: local. E3 needs a product requirement (Decision P2-4). E4 matters only for many tenants on one hosted instance |
| F | Desktop + cloud | F1 Sync V2 (offline two-way). F2 one-time desktop-to-hosted migration tool | `docs/cloud-sync-status.md` §4, §5; V6 increment 16 | F1 **BLOCKED**: per-device invoice / KOT numbering needs the Owner and a tax reviewer. F2: Owner decision; needs a rehearsal database |
| G | Qualification debt | Finish the SQLite regression (12 directories + `tests/e2e/guest-journey.test.ts`), `tsc --noEmit`, `next build`, PostgreSQL 16/17, browser E2E, packaged desktop | Phase 1 E-01, E-03, E-04, E-05 | RAM on DEV (0.70 GB free today) or CI (B-10) |

**Recommended first increment once scope is approved:** WS-A (A3, A4, A1 in that order) and E1–E2. They are small,
additive, locally testable with focused suites, touch no migration and no API contract, and reduce risk for the first
Antideploy staging deployment.

## 5. Technical dependencies

- `phase2/engineering` does **not** contain the Phase 1 4th commit (8 files, uncommitted in the Phase 1 checkout). Two
  consequences, recorded in `PHASE_2_CARRY_FORWARD.md`:
  - The test fixes F-6.1 (`windows-printing`) and F-7.1 (`coders-cafe-seed`) are absent here, so the `tests/domain` group
    can fail intermittently on this branch for reasons already root-caused in Phase 1.
  - The CI PostgreSQL client step and `scripts/ops/pg-upgrade-rehearsal.mjs` do not exist here, so the "PostgreSQL
    client installation" item cannot be changed on this branch without porting (needs approval).
- The worktree has no `node_modules`. Running any test here needs an approved `npm ci` (or an approved alternative).
- No PostgreSQL, Docker, `psql` or `gh` on DEV.

## 6. Milestones and order

| M | Content | Exit criteria | Status |
|---|---|---|---|
| 0 | Git state verified, Phase 1 preserved, branch established, architecture audit, six documents, carry-forward | Branch exists; Phase 1 untouched; plan documented | **Done except baseline test evidence (NOT RUN: 0.70 GB free RAM, no `node_modules` in the worktree)** |
| 1 | Foundation: WS-A code items | Focused tests green; lint clean on changed files; no migration | Not started (needs Decision P2-1) |
| 2 | WS-E1, E2; WS-B1 code | As above | Not started |
| 3 | WS-D, WS-C (each alone) | Full `tsc` + full regression in CI | Blocked on Decisions and B-10 |
| 4 | WS-B activation, WS-F2 if approved | Staging evidence | Blocked on Owner infrastructure |
| Final | Phase 2 qualification | Every row of `PHASE_2_ACCEPTANCE_MATRIX.md` has a status with evidence | Not started |

## 7. Testing strategy

- Statuses: PASS, FAIL, BLOCKED, NOT RUN, WAIVED. WAIVED is never PASS.
- Per change: the focused test file(s) first, then the directory group that contains them, one vitest process at a
  time, `--maxWorkers=1`. Lint on changed files. Exact command, exit code and counts go in `PHASE_2_IMPLEMENTATION_LOG.md`.
- Before any vitest run: free RAM, disk and running `node` processes are checked and recorded. Below roughly 0.8 GB
  free, nothing heavier than a single focused file is started. `tsc`, `next build` and the full suite are CI-only.
- PostgreSQL, browser, packaged desktop, Docker: BLOCKED on DEV; recorded as such, never inferred from SQLite.
- Phase 1 results are not Phase 2 evidence.

## 8. Rollback strategy

- Every Phase 2 change is additive and on `phase2/engineering` only; reverting is `git revert` of that change.
- No Phase 2 change so far needs a migration. Any that does follows the schema checklist (both migration trees, PG
  decimal fields, `EXPECTED_MIGRATION`) and is rehearsed on a disposable database before it is proposed.
- Nothing is deployed, so there is no runtime rollback.

## 9. Completion criteria

Phase 2 is complete when every approved workstream's acceptance rows are PASS or formally WAIVED with evidence, the
authorized regression has run on the final commit, and the documents in this folder are current. Completion is not
production approval.
