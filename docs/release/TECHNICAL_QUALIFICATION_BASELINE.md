# Technical qualification baseline

| | |
|---|---|
| Date | 2026-11-16 |
| Repository | `C:\Users\ADMIN\Documents\restora-next` (verified; the earlier path in older instructions was wrong) |
| Branch / HEAD | `engineering/mega` @ `0e847bc678e45b838bf434d8f9c5ede59c6bd91c` (verified; nothing committed, pushed, merged or deployed in this session) |
| Version | `package.json` `1.0.0-rc.6` |
| Working tree | 48 modified tracked files + 26 untracked entries (new docs, AUTH-06 marker migrations ×2, new tests, `originPolicy.ts`, `.local-safety-backup/`). All preserved: no clean / reset / stash / checkout |
| Machine | Windows 11 Pro, Node 24.20.0, 7.69 GB RAM with **0.69–0.94 GB free** throughout; **no** Docker, PostgreSQL, `gh` |

## 1. What this machine can and cannot qualify

| Work | Here? | Why / where instead |
|---|---|---|
| Vitest (SQLite), one group at a time | Yes | Done: full suite, see `docs/qa/FINAL_REGRESSION_REPORT.md` |
| ESLint, `npm audit`, SQLite drift, desktop backup rehearsal | Yes | Done |
| `tsc --noEmit -p .` | **No** (needs ≥ 3 GB free) | CI `sqlite` + `postgres` jobs |
| `next build`, browser E2E | **No** (memory) | CI `web-e2e`, `web-e2e-postgres` |
| PostgreSQL 16 / 17 | **No** (not installed; installing not authorized) | CI `postgres` matrix (16 + 17 after this session's change) |
| Packaged Windows app, NSIS installer | **No** (memory; real RESTORA install in `%APPDATA%\Aharos` must not be touched) | CI `desktop` job (windows-latest) |
| Clean-Windows W-series | **No** (no isolated machine authorized) | Isolated Windows VM / PC with Owner approval |
| Antideploy / staging / production | **No** (approval gates) | Owner |

## 2. Documents reviewed (inputs)

`docs/release/RESTORA_PRODUCTION_READINESS_MATRIX.md`, `STAGING_RELEASE_ACCEPTANCE.md`, `DESKTOP_RELEASE_QUALIFICATION.md`,
`RESTORA_PRODUCTION_DEPLOYMENT_RUNBOOK.md`; `docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md` (verdict: not
signed off), `AUTH06_ROLLBACK_COMPATIBILITY.md`, `RESTORA_SECURITY_RELEASE_AUDIT.md`;
`docs/database/POSTGRESQL_PRODUCTION_QUALIFICATION.md`; `docs/operations/BACKUP_AND_DISASTER_RECOVERY.md`,
`OBSERVABILITY_AND_INCIDENT_RESPONSE.md`; `docs/deployment/PRODUCTION_ENVIRONMENT_AUDIT.md`; `.github/workflows/ci.yml`;
`package.json` scripts; `electron-builder.yml`; `desktop/scripts/verify-package.ts`; `scripts/ops/*`.

## 3. Historical evidence reconciled (not re-used as current evidence)

| Historical claim | Relationship | Current-tree result (this session) |
|---|---|---|
| 39 targeted AUTH-06 / readiness tests | Subset of `tests/desktop` + `tests/ops` + `tests/auth` (3 files) | Included in the group runs below |
| Desktop 147 passed, 1 skipped | `tests/desktop` | Re-run inside `desktop+db+ops`: 444 passed / 12 skipped = 147+195+102 / 1+11 |
| Database 195 passed, 11 skipped | `tests/db` | As above |
| Operations 102 passed | `tests/ops` | As above |
| Authentication 629 passed | `tests/auth` (25 files) | 629 / 629 after one timeout fix |
| "588 passed" auth/security group | An earlier, smaller selection (before `password-hashing`, `password-rollback-compat`, `auth-secret-rotation`, `sign-in-hardening`, `session-credential-security` were added). Superseded; not additive to 629 | — |
| Earlier full run 321 files / 3,790 / 13 skipped | Same suite before AUTH-06 / T1 test files | **326 files / 3,829 passed / 13 skipped / 0 failed** |
| SQLite drift passed | — | Re-run: exit 0, no difference |

## 4. CI coverage audit (`.github/workflows/ci.yml`)

| Requirement | Before this session | After (uncommitted) |
|---|---|---|
| TypeScript | `sqlite` + `postgres` jobs | Unchanged |
| ESLint | Both | Unchanged |
| SQLite regression + migrate + drift | `sqlite` | Unchanged |
| PostgreSQL 16 regression + `migrate deploy` + status + 2 drift checks | `postgres` | Unchanged |
| **PostgreSQL 17** | **Absent** | **Added**: `postgres` job matrix `pg: ["16","17"]`, `fail-fast: false` |
| Rate-limit 40-way concurrency | In the full PG vitest run (`rate-limit-store.test.ts`) | Now on 16 and 17 |
| Production build | `sqlite` (`npm run build`), both E2E jobs, desktop | Unchanged |
| Browser tests | `web-e2e` (SQLite) + `web-e2e-postgres` (PG16) | `login.spec` now asserts `SameSite=Lax`, `Secure`, `Path=/` in Chromium |
| Windows desktop | Build, desktop E2E (unpacked), `electron-builder --dir`, `desktop:verify` | + packaged-app **421 Host / DNS-rebinding** and **cookie attribute** checks in `desktop:verify`; + **NSIS installer + portable** built `--prepackaged` from the verified folder, **SHA-256 sums**, uploaded artifact `restora-windows-x64` (14 days) |
| macOS desktop | arm64 + x64 jobs, DMG artifact | Unchanged (skipped in `qualification` dispatch scope) |

Cost note: the PG17 entry adds one Linux job per run and the NSIS step adds a few minutes to the Windows job. Nothing
runs until the Owner approves a push / PR / dispatch.

## 5. Dependency security (`npm audit --omit=dev --audit-level=high`, exit 1)

| Package | Severity | Installed | Fixed in | Exposure | Remediation | Remaining risk |
|---|---|---|---|---|---|---|
| `zod` | High — GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating oversized constrained collections) | 3.25.76 (direct, `^3.24.1`) | 4.6.7 only (`npm audit fix --force`: **breaking major**, ~180 files of schemas) | Every routed JSON body is size-capped (`router.ts` 1 MB, `guestRouter.ts` 32 KB, webhooks 1 MB) **and** walked by `assertJsonBounds` (≤ 2,000-element arrays, depth 32, 50,000 nodes) before Zod runs (`src/server/api/jsonBounds.ts`; `tests/api/json-bounds.test.ts`). Sign-in route also bounds. `POST /api/desktop/print-agent` (desktop-only, per-launch bearer token) parsed without the walker until the Phase 1 session; it now caps at 16 KB and runs `assertJsonBounds` too (`docs/phase1/PHASE_1_MASTER_QUALIFICATION.md` §4) | **Not upgraded** (breaking; not authorized blindly). Proposed: accept with mitigation for this release; plan the Zod 4 migration as a separate change with full CI | Low. Formal acceptance needed from the Owner (listed in the acceptance matrix, P1-26) |

No other high / critical production advisory.

## 6. Code changes made in this session (all uncommitted)

| File | Change | Verification |
|---|---|---|
| `src/server/api/rateLimit.ts` | T1: rate-limit keys `policy:HMAC-SHA256("restora-rate-limit-v1:"+AUTH_SECRET, policy‖subject)` instead of unsalted `sha256(subject)` | `tests/api/rate-limit-key.test.ts` (new, 6; red before, green after) + `rate-limit-store*` 20 + full suite |
| `tests/api/rate-limit-key.test.ts` | New | — |
| `tests/auth/session-security.test.ts` | 60 s timeout for the 31-scrypt re-auth rate-limit test (root cause in the regression report) | 48/48, group 629/629 |
| `.github/workflows/ci.yml` | PG17 matrix; Windows NSIS + portable + SHA-256 + artifact | YAML parsed; jobs/steps listed |
| `desktop/scripts/verify-package.ts` | Packaged checks: 421 for foreign Host (page + sign-in API), loopback served; session cookie `HttpOnly` + `SameSite=Lax` | esbuild + file-scoped `tsc` exit 0. **Runs only in CI** (needs the package) |
| `e2e/login.spec.ts` | Browser asserts `sameSite === "Lax"`, `secure === true`, `path === "/"` | **Runs only in CI** (needs a build) |
| Docs | This file + the FINAL_* set + matrix; T1 marked resolved in the security audit and the PG qualification | — |
