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
