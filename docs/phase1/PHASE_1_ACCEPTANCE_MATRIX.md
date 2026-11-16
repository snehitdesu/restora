# Phase 1 acceptance matrix (final gate)

Updated 2026-11-16 (session 4). Tree: `engineering/mega` @ `0e847bc` + uncommitted working tree (`WT`).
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
| E-03 | Full regression (SQLite) | P0 | Done | 326 files · 3,829 passed · 13 skipped · 0 failed | 7 vitest groups | DEV | 0e847bc+WT | master §3 (`vt-*.log`) | — | The `api` group predates the 21:05 print-agent change. That change is covered by a focused run of 26 tests | PASS |
| E-04 | Full regression (PG, browser, packaged) | P0 | Done | Not executed | CI `postgres`, `web-e2e*`, `desktop` | CI | — | — | B-01 | — | BLOCKED |
| E-05 | Production build `next build` | P0 | Done | Not executed (memory) | CI `sqlite`, `web-e2e*` | CI | — | — | B-01 | — | BLOCKED |
| E-06 | CI green on the intended commit | P0 | Workflow edited | No run on this tree | `.github/workflows/ci.yml` | CI | — | — | B-01 | — | BLOCKED |
| E-07 | Dependency audit reviewed | P0 | — | Re-run this session: 1 high (zod) | `npm audit --omit=dev --json` | DEV | 0e847bc+WT | master §6 | — | See SEC-09 | PASS |

## Database

| ID | Description | Pri | Implementation | Verification | Test / command | Env | Commit | Evidence | Owner dependency | Residual risk | Final |
|---|---|---|---|---|---|---|---|---|---|---|---|
| DB-01 | SQLite qualification | P0 | Done | 444 passed, drift clean, migrator tests | `vt-desk-db-ops.log`; `prisma migrate diff` | DEV | 0e847bc+WT | master §3 | — | — | PASS |
| DB-02 | PostgreSQL 16 | P0 | Done | Not executed (no PG on DEV) | CI `postgres (16)` | CI | — | — | B-01 | — | BLOCKED |
| DB-03 | PostgreSQL 17 | P0 | Matrix entry added (WT) | Not executed | CI `postgres (17)` | CI | — | — | B-01 | — | BLOCKED |
| DB-04 | Shared rate limiting (DB store, atomic, 40-way) | P0 | Done | L2 PASS; PG concurrency not executed | `rate-limit-store*`, `rate-limit-key`; CI 40-way test | DEV / CI | 0e847bc+WT | master §3 | B-01, B-02 | — | BLOCKED |
| DB-05 | 8 pending PG migrations rehearsed on a restored copy | P0 | Migrations exist (41 on disk; 33 applied per the 2026-11-14 manifest) | Not executed | `docs/production-migration-preflight.md` | Disposable PG17 | — | — | B-08 (Decision 8, needs B-04) | Live count not re-read this session | BLOCKED |
| DB-06 | Data integrity | P0 | Done | L2 PASS; PG not executed | `tests/db`; CI `postgres` | DEV / CI | 0e847bc+WT | master §3 | B-01 | — | BLOCKED |
| DB-07 | AUTH-06 marker identical in both trees | P0 | Done | SHA-256 `786B79AE…BAEAB` for both | `certutil -hashfile` | DEV | WT | master §4 | — | — | PASS |

## Authentication and security

| ID | Description | Pri | Implementation | Verification | Test / command | Env | Commit | Evidence | Owner dependency | Residual risk | Final |
|---|---|---|---|---|---|---|---|---|---|---|---|
| SEC-01 | AUTH-01 … AUTH-08 | P0 | Done | L2 PASS (`tests/auth` 629, `tests/api` 446); PG/browser/packaged/hosted not executed | vitest; CI; S1–S24 | DEV | 0e847bc+WT | master §3 | B-01, B-02, B-03, B-05, B-06 | — | BLOCKED |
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
| GOV-01 | No unresolved P0 | FAIL | B-01 … B-09 open |
| GOV-02 | P1 resolved or formally documented | PASS | P1-15, P1-16, P1-26, P1-27, P1-28 documented in the blocker register. P1-27 and P1-28 remain open |
| GOV-03 | Owner decisions recorded | BLOCKED | 8 decisions pending (`PHASE_1_OWNER_DECISIONS.md`) |
| GOV-04 | Remaining risks disclosed | PASS | This package |
| GOV-05 | Evidence package complete | BLOCKED | Complete for the executed work; the gate is not met |
| **Verdict** | | **PHASE 1 NOT COMPLETE: EXTERNAL DEPENDENCIES BLOCKED** | |
