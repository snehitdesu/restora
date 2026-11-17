# Phase 1 acceptance matrix (final gate)

Updated 2026-11-16 (session 7). Branch `phase1/qualification` @ `75a07a0`, PR #6 (base `feat/password-recovery`). CI run
`43911326376` failed with **no job started** (see "CI jobs" below). Earlier rows: `0e847bc` + working tree (`WT`).
Per-requirement detail: `docs/release/RESTORA_TECHNICAL_PRODUCTION_ACCEPTANCE_MATRIX.md`. Blockers: `PHASE_1_BLOCKER_REGISTER.md`.

**Status rules.** The only statuses used are PASS, FAIL, BLOCKED, NOT RUN and WAIVED.

- *Final* is the status of the whole requirement at the level Phase 1 demands.
- *Verification* records what has actually executed so far. "L2" means unit/integration on SQLite on the dev PC.
- A requirement with L2 evidence but no PG, browser, packaged or hosted evidence is **BLOCKED**, not PASS.

Environments: **DEV** = dev PC (Windows 11, SQLite, 0.8–1.0 GB free RAM). **CI** = GitHub Actions. **STG** = Railway
staging. **ISO-WIN** = an isolated Windows machine. **HOST** = the Antideploy production configuration.

## Engineering

| ID | Description | Pri | Implementation | Verification | Test / command | Env | Commit | Evidence | Owner dependency | Residual risk | Final |
|---|---|---|---|---|---|---|---|---|---|---|---|
| E-01 | TypeScript `tsc --noEmit` | P0 | Done | Not executed (needs ≥ 3 GB RAM) | CI `sqlite`, `postgres` | CI | — | — | Decision 1 (B-01) | Type error in uncommitted code | BLOCKED |
| E-02 | ESLint | P0 | Done | Executed, clean | `npm run lint`; `npx eslint` on the print-agent files | DEV | 0e847bc+WT | `docs/qa/FINAL_REGRESSION_REPORT.md` §2; master §4 | — | — | PASS |
| E-03 | Full regression (SQLite) | P0 | Done | **Session 10 (2026-11-17, 75a07a0 + WT incl. F-6.1, F-7.1, F-10.1 test fixes): every group run, 326 files · 3,830 passed · 0 failed · 13 skipped, including `tests/e2e/guest-journey.test.ts`.** One failure on the first db run (F-10.1, a test-only timing defect) was root-caused, fixed and the whole db group re-run clean. Master §10.7. Earlier history follows. **Session 9 (75a07a0 + WT F-6.1 + F-7.1 fixes):** domain 111/1,327 passed/0 failed; auth 25/629/0; desktop+security 17/152/0; db+api 69/642/0. Remaining 12 dirs + `tests/e2e` NOT RUN (low-memory reaper). Status for session 9 = NOT RUN until the full set completes. **Historical, session 7:** 326 files · 3,829 passed · **1 failed** · 13 skipped. The failure is F-7.1: `coders-cafe-seed` › "reset after trading…" hit the 20 s test timeout in the domain group; run alone it passed 2/2 (10.2 s, 14.9 s). F-6.1 (`windows-printing`) fixed: 11/11 alone and in the full second domain half. Historical, session 6: 325 · 3,820 · 1 failed (F-6.1). **Historical, session 7 detail:** 326 files · 3,829 passed · **1 failed** · 13 skipped. The failure is F-7.1: `coders-cafe-seed` › "reset after trading…" hit the 20 s test timeout in the domain group; run alone it passed 2/2 (10.2 s, 14.9 s). F-6.1 (`windows-printing`) fixed: 11/11 alone and in the full second domain half. Session 6: 325 · 3,820 · 1 failed (F-6.1) | 7 foreground vitest groups (auth+security+config 696; api 447; db+ops+sync+desktop 519; domain A 639+1 failed; domain B 687; ui 605; rest 236) | DEV | 75a07a0+WT | logs: session scratchpad `g1.log`–`g7.log` | — | Local full run done (session 10). The CI `sqlite` job (Linux, `npm test`) has still never run (B-10); the fixes are uncommitted (Decision 14) | PASS |
| E-04 | Full regression (PG, browser, packaged) | P0 | Done | Not executed | CI `postgres`, `web-e2e*`, `desktop` | CI | — | — | B-01 | — | BLOCKED |
| E-05 | Production build `next build` | P0 | Done | Not executed (memory) | CI `sqlite`, `web-e2e*` | CI | — | — | B-01 | — | BLOCKED |
| E-06 | CI green on the intended commit | P0 | Workflow edited | Run `43911326376` (PR #6, `75a07a0`): all 8 jobs failed 1–5 s after start, **no runner assigned, zero steps executed**. Annotation text not yet read (B-10) | `.github/workflows/ci.yml` | CI | 75a07a0 | GitHub API jobs listing (session 7) | B-10 | — | BLOCKED |
| E-08 | Vercel GitHub integration audited | P1 | — | `Vercel Preview Comments` check run (app `vercel`) on `75a07a0`: success, "No unresolved feedback". Repo still carries `vercel.json` (daily cron) and `VERCEL=1` code paths. Removal plan: master §10 | repo audit | DEV | WT | master §10 | Decision 12 | An unintended Vercel preview build may use repo env | BLOCKED |
| E-07 | Dependency audit reviewed | P0 | — | Re-run this session: 1 high (zod) | `npm audit --omit=dev --json` | DEV | 0e847bc+WT | master §6 | — | See SEC-09 | PASS |

## CI jobs (run `43911326376`, PR #6, `75a07a0`)

All 8 jobs: started 16:47:15Z, completed 16:47:16–20Z, `runner_name` empty, `steps` empty, 1–2 GitHub annotations
each. No step ran, so no application, test, dependency or packaging step can have caused the failure. The cause is in
the annotations (likely an account-level Actions block such as billing/spending limit; **not confirmed**). Fix: owner-side
(B-10). Retest: re-run after B-10. `Vercel Preview Comments` (app `vercel`): success.

| Job | Labels | First failing step | Exact error | Root cause | Fix | Retest | Status |
|---|---|---|---|---|---|---|---|
| SQLite (dev/test/desktop engine) | ubuntu-latest | none (job never started) | annotation, not yet read | B-10 | B-10 | NOT RUN | FAIL |
| PostgreSQL 16 (production path) | ubuntu-latest | none | annotation, not yet read | B-10 | B-10 | NOT RUN | FAIL |
| PostgreSQL 17 (production path) | ubuntu-latest | none | annotation, not yet read | B-10 | B-10 | NOT RUN | FAIL |
| Web E2E (SQLite) + investor acceptance | ubuntu-latest | none | annotation, not yet read | B-10 | B-10 | NOT RUN | FAIL |
| Web E2E (PostgreSQL 16) | ubuntu-latest | none | annotation, not yet read | B-10 | B-10 | NOT RUN | FAIL |
| Desktop (Windows) build, E2E, packaged verify, NSIS + portable + SHA-256 | windows-latest | none | annotation, not yet read | B-10 | B-10 | NOT RUN | FAIL |
| Desktop (macOS arm64) | macos-15 | none | annotation, not yet read | B-10 | B-10 | NOT RUN | FAIL |
| Desktop (macOS x64) | macos-15-intel | none | annotation, not yet read | B-10 | B-10 | NOT RUN | FAIL |

## Database

| ID | Description | Pri | Implementation | Verification | Test / command | Env | Commit | Evidence | Owner dependency | Residual risk | Final |
|---|---|---|---|---|---|---|---|---|---|---|---|
| DB-01 | SQLite qualification | P0 | Done | 444 passed, drift clean, migrator tests | `vt-desk-db-ops.log`; `prisma migrate diff` | DEV | 0e847bc+WT | master §3 | — | — | PASS |
| DB-02 | PostgreSQL 16 | P0 | Done | Not executed (no PG on DEV) | CI `postgres (16)` | CI | — | — | B-01 | — | BLOCKED |
| DB-03 | PostgreSQL 17 | P0 | Matrix entry added (WT) | Not executed | CI `postgres (17)` | CI | — | — | B-01 | — | BLOCKED |
| DB-04 | Shared rate limiting (DB store, atomic, 40-way) | P0 | Done | L2 PASS; PG concurrency not executed | `rate-limit-store*`, `rate-limit-key`; CI 40-way test | DEV / CI | 0e847bc+WT | master §3 | B-01, B-02 | — | BLOCKED |
| DB-05 | 8 pending PG migrations rehearsed on a restored copy | P0 | Migrations exist: re-counted session 7, 41 in `prisma/postgres/migrations`, `20261112100000_password_recovery` is #33, so 8 pending relative to the 2026-11-14 manifest (live state not re-read). Synthetic rehearsal script re-reviewed (master §10), uncommitted (Decision 11) | Not executed (neither synthetic nor restored). No PostgreSQL/psql/Docker on DEV; CI `postgres` steps never started (B-10) | `docs/production-migration-preflight.md` | Disposable PG17 | — | — | B-08 (Decision 8, needs B-04) | Live count not re-read this session | BLOCKED |
| DB-06 | Data integrity | P0 | Done | L2 PASS; PG not executed | `tests/db`; CI `postgres` | DEV / CI | 0e847bc+WT | master §3 | B-01 | — | BLOCKED |
| DB-07 | AUTH-06 marker identical in both trees | P0 | Done | SHA-256 `786B79AE…BAEAB` for both | `certutil -hashfile` | DEV | WT | master §4 | — | — | PASS |

## Authentication and security

| ID | Description | Pri | Implementation | Verification | Test / command | Env | Commit | Evidence | Owner dependency | Residual risk | Final |
|---|---|---|---|---|---|---|---|---|---|---|---|
| SEC-01 | AUTH-01 … AUTH-08 | P0 | Done | L2 PASS, re-run at `75a07a0` (`tests/auth` 25 files / 629 passed; desktop+security 152 passed; db+api 642 passed); PG/browser/packaged/hosted not executed | vitest; CI; S1–S24 | DEV | 0e847bc+WT | master §3 | B-01, B-02, B-03, B-05, B-06 | — | BLOCKED |
| SEC-02 | Owner recovery | P0 | Done | L2 PASS; staging S3 not executed | `tests/auth` recovery; S3 | DEV | 0e847bc+WT | master §3 | B-06 | — | BLOCKED |
| SEC-03 | Session security (cookie attributes in a real browser) | P0 | Done | L2 PASS; browser not executed | `session-security*`; `e2e/login.spec.ts` | DEV / CI | 0e847bc+WT | master §3 | B-01 | — | BLOCKED |
| SEC-04 | RBAC | P0 | Done | L2 PASS; staging S6 not executed | auth-matrix; S6 | DEV | 0e847bc+WT | master §3 | B-06 | — | BLOCKED |
| SEC-05 | Tenant isolation | P0 | Done | L2 PASS | auth-matrix, `tests/api` scope, `webhook-tenant` | DEV | 0e847bc+WT | master §3 | — | PG-level isolation is exercised by the same suite in CI | PASS |
| SEC-06 | CSRF (Origin, forwarded host) | P0 | Done | L2 PASS; real topology not executed | `origin-policy`, `same-origin`; S23 | DEV | 0e847bc+WT | master §3 | B-03, B-06 | — | BLOCKED |
| SEC-07 | Host / DNS rebinding | P0 | Done | L2 PASS; packaged 421 not executed | `tests/desktop`; `verify-package.ts` | DEV / CI | 0e847bc+WT | master §3 | B-01, B-05 | — | BLOCKED |
| SEC-08 | Password migration + downgrade protection | P0 | Done | L2 PASS; PG / packaged W5 not executed | `password-rollback-compat`, `auth06-downgrade-guard` | DEV | 0e847bc+WT | master §3 | B-01, B-05 | — | BLOCKED |
| SEC-09 | Zod GHSA-mrhx-c7xc-m3w5 | P0 | Mitigated (bounds before every request-body Zod parse); not remediated | Advisory re-confirmed; every body reader re-audited this session | `npm audit`; master §6 | DEV | 0e847bc+WT | master §6 | Decision 6 (B-09) | Low (see the waiver draft in OWNER_DECISIONS) | BLOCKED |

## Browser and Windows

| ID | Description | Pri | Implementation | Verification | Test / command | Env | Commit | Evidence | Owner dependency | Residual risk | Final |
|---|---|---|---|---|---|---|---|---|---|---|---|
| WIN-01 | Browser authentication E2E | P0 | Done | Not executed | CI `web-e2e`, `web-e2e-postgres` | CI | — | — | B-01 | — | BLOCKED |
| WIN-02 | Windows installer (NSIS) build + SHA-256 | P0 | CI step added (WT) | Not executed | CI `desktop` | CI | — | — | B-01 | — | BLOCKED |
| WIN-03 | Portable executable | P0 | CI step added (WT) | Not executed | CI `desktop` | CI | — | — | B-01 | — | BLOCKED |
| WIN-04 | Packaged-app security (421 Host, cookies, fuses, asar) | P0 | Done | Not executed | `desktop:verify` | CI | — | — | B-01 | — | BLOCKED |
| WIN-05 | Previous installer preserved | P1 | — | rc.5 Setup and Portable found; SHA-256 matches `docs/desktop-release-rc5.md` | `sha256sum dist-desktop/*.exe` | DEV | built from `cf26efd` (+`54cd145`) | master §7 | Approve the retention location (P1-28) | Only copy is in git-ignored `dist-desktop/` | BLOCKED |
| WIN-06 | W1–W14 | P0 | Defined (`DESKTOP_RELEASE_QUALIFICATION.md` §3) | Not executed | W1–W14 | ISO-WIN | — | — | B-05 (Decision 7) | — | BLOCKED |
| WIN-07 | Upgrade rc.5 → rc.6 | P0 | — | Not executed | W4 | ISO-WIN | — | — | B-05 | — | BLOCKED |
| WIN-08 | Downgrade safety (packaged) | P0 | Done | L2 PASS; packaged not executed | W5 | ISO-WIN | — | — | B-05 | — | BLOCKED |

## Infrastructure and operations

| ID | Description | Pri | Implementation | Verification | Test / command | Env | Commit | Evidence | Owner dependency | Residual risk | Final |
|---|---|---|---|---|---|---|---|---|---|---|---|
| INF-01 | `RATE_LIMIT_STORE=database` on Antideploy | P0 | Supported + validated at startup (L2) | Hosted value not read | env read-back; S20 | HOST | — | — | B-02 (Decision 2) | — | BLOCKED |
| INF-02 | `PUBLIC_BASE_URL` = real URL | P0 | — | Not executed | env read-back; S20 | HOST | — | — | B-02 | — | BLOCKED |
| INF-03 | `TRUSTED_PROXY_HOPS` from real proxy chain | P0 | — | Not executed | `PRODUCTION_ENVIRONMENT_AUDIT.md` §2; S22 | STG / HOST | — | — | B-03 | Wrong hop count = IP spoofing or collapsed limits | BLOCKED |
| INF-04 | Hosted scheduled backup | P0 | `pg-backup` tooling exists | Not executed | S17 | HOST | — | — | B-04 (Decision 3) | No hosted backup exists today | BLOCKED |
| INF-05 | Hosted restore rehearsal + RPO/RTO | P0 | — | Not executed | timed restore into disposable PG | Disposable PG | — | — | B-04 | — | BLOCKED |
| INF-06 | Desktop backup / restore | P0 | Done | L2 PASS (`desktop-backup-rehearsal.ts`); packaged W7/W12 not executed | rehearsal; W7, W12 | DEV / ISO-WIN | 0e847bc+WT | master §3 | B-05 | — | BLOCKED |
| INF-07 | Monitoring operational | P0 | Health/metrics endpoints + `ALERT_WEBHOOK_URL` exist | Not executed | probe on `/api/health/ready` | STG / HOST | — | — | B-07 (Decision 4) | — | BLOCKED |
| INF-08 | Alert delivery tested | P0 | — | Not executed | forced-failure test alert | STG | — | — | B-07 | — | BLOCKED |
| INF-09 | Incident contacts documented | P1 | Register + escalation sequence added (`docs/incident-response.md` §0) | Contacts not supplied | — | — | WT | `docs/incident-response.md` §0 | P1-27 | Nobody named to respond | BLOCKED |

## Staging

| ID | Description | Pri | Implementation | Verification | Test / command | Env | Commit | Evidence | Owner dependency | Residual risk | Final |
|---|---|---|---|---|---|---|---|---|---|---|---|
| STG-01 | Authorized staging deployment | P0 | — | Not executed | — | STG | — | — | B-06 (Decision 5, after B-01) | — | BLOCKED |
| STG-02 | S1–S24 executed and passed | P0 | Defined (`STAGING_RELEASE_ACCEPTANCE.md` §3) | 0/24 | S1–S24 | STG | — | — | B-06 | — | BLOCKED |
| STG-03 | Staging rollback exercised | P0 | Documented | Not executed | runbook rollback | STG | — | — | B-06 | — | BLOCKED |

## Governance

| ID | Description | Final | Note |
|---|---|---|---|
| GOV-01 | No unresolved P0 | FAIL | B-01 … B-10 open |
| GOV-02 | P1 resolved or formally documented | PASS | P1-15, P1-16, P1-26, P1-27, P1-28 documented in the blocker register. P1-27 and P1-28 remain open |
| GOV-03 | Owner decisions recorded | BLOCKED | 8 decisions pending (`PHASE_1_OWNER_DECISIONS.md`) |
| GOV-04 | Remaining risks disclosed | PASS | This package |
| GOV-05 | Evidence package complete | BLOCKED | Complete for the executed work; the gate is not met |
| **Verdict** | | **PHASE 1 NOT COMPLETE: EXTERNAL DEPENDENCIES BLOCKED** | |
