# RESTORA Phase 2: carry-forward register

Date 2026-11-17. Each row is an unresolved Phase 1 item with its Phase 1 status **unchanged**. Listing an item here
resolves nothing. Phase 1 source documents: `../phase1/PHASE_1_BLOCKER_REGISTER.md`, `PHASE_1_OWNER_DECISIONS.md`,
`PHASE_1_ACCEPTANCE_MATRIX.md`, `PHASE_1_MASTER_QUALIFICATION.md`.

Note on references: this branch holds those files as committed at `75a07a0`. Entries added in Phase 1 sessions 6–9
(P1-29 to P1-32, Decisions 11 to 15, master §9 and §10) exist only as uncommitted changes in the Phase 1 checkout
(`C:\Users\ADMIN\Documents\restora-next`) until the Owner approves the Phase 1 4th commit.

Classes: **FEATURE** must fix before the affected Phase 2 feature can be safely used · **STAGING** before staging
qualification · **PROD** before production release · **DEBT** non-blocking technical debt · **OWNER** owner decision
required · **EXT** external dependency · **DEFERRED** deferred by explicit decision.

| Item | Phase 1 ref | Phase 1 status | Class | Phase 2 treatment |
|---|---|---|---|---|
| GitHub Actions runner-start failure, run `43911326376` | B-10, Decision 15 | BLOCKED, cause unconfirmed | EXT + OWNER | No workflow or account change. Blocks every CI-only gate of Phase 2 (WS-C, WS-D, WS-G). The annotation text must be read first |
| Full SQLite regression | E-03 | NOT RUN (12 directories stopped by the low-memory reaper) | STAGING | Stays NOT RUN. Not restarted without a resource check and Owner approval |
| `tests/e2e/guest-journey.test.ts` | master §10.6 | NOT RUN | STAGING | Add `tests/e2e` to every future local group list |
| `tsc --noEmit`, `next build` | E-01, E-05 | BLOCKED (memory) | STAGING | CI only |
| PostgreSQL 16 / 17 | DB-02, DB-03, B-01 | BLOCKED | STAGING | No PostgreSQL on DEV; CI or approved infrastructure |
| Eight pending migrations | DB-05, B-08 | NOT REHEARSED on a restored copy | PROD | No deployment against production. Phase 2 adds no migration so far |
| Restored database rehearsal | B-08, Decision 8 | BLOCKED | OWNER + PROD | Needs an authorized restored copy |
| Antideploy staging | B-06, Decision 5 | Not approved | OWNER + STAGING | Needs an isolated staging database (migrate-on-start, P1-32) |
| Antideploy public URL and proxy hops | B-02, B-03, Decision 2 | PENDING | OWNER | No values invented |
| Hosted backup policy | B-04, Decision 3 | PENDING | OWNER + PROD | Storage, encryption key holder, retention, restore owner |
| Monitoring and alert destination | B-07, Decision 4 | PENDING | OWNER + STAGING | No provider invented. WS-B3 depends on it |
| Windows qualification machine | B-05, Decision 7 | PENDING | OWNER + PROD | No other machine assumed |
| RC.5 package retention | P1-28, Decision 9 | PENDING; only copy in git-ignored `dist-desktop/` of the Phase 1 checkout | OWNER | RC.5 files not touched, copied or moved |
| Incident contacts | P1-27, Decision 10 | PENDING | OWNER + PROD | No contacts invented |
| Zod GHSA-mrhx-c7xc-m3w5 | B-09, Decision 6 | Mitigated, not remediated; decision PENDING | OWNER | WS-C if the Owner chooses migration; a signed waiver makes it WAIVED, never PASS |
| macOS support scope | P1-31, Decision 13 | PENDING | OWNER | macOS jobs and code stay. Nothing removed |
| Vercel removal | P1-30, Decision 12 | Not approved | OWNER + DEBT | WS-D only after the Owner completes steps 1–3 in the Vercel dashboard |
| Docker non-root execution | P1-32 | Hardening item, open | STAGING | WS-A1. Image run needs Docker (not on DEV) |
| Docker `HEALTHCHECK` | P1-32 | Hardening item, open | DEBT | WS-A2. Railway already probes `/api/health/ready` (`railway.json`); Antideploy probe behaviour is unknown |
| Migrate-on-start strategy | P1-32 | Gating note | OWNER | Architectural review, Decision P2-6. No change without it |
| `--roles-file` password exposure | master §10.2 D1 | Known issue | FEATURE | WS-A4. Fix before the flag is used with real role passwords |
| PostgreSQL client installation step in CI | master §9 minor (1) | Known CI issue | DEBT | The step exists only in the uncommitted 4th commit. Cannot be changed on this branch without porting it (approval needed) |
| Phase 1 4th commit (8 files) | Decisions 11, 14 | Reviewed, not committed | OWNER | Not committed by Phase 2. Not transferred |
| Test fixes F-6.1, F-7.1 | P1-29, blocker register "Fixed in the working tree" | Fixed in the Phase 1 working tree only | FEATURE | **Absent from this branch.** `tests/domain/windows-printing.test.ts` (0.0092 % collision per run) and `coders-cafe-seed.test.ts` (20 s timeout under load) can fail here for the known reasons. Porting needs approval (Decision P2-3) |
| PR #6 | Decision 1 | Open, not merged | OWNER | Not merged by Phase 2 |
| Sync V2 numbering | V6 handover §6 | BLOCKED (Owner + tax reviewer) | DEFERRED | Not built, not claimed |
| Multi-outlet, SBI UPI | — | Out of scope | DEFERRED | Not introduced |
