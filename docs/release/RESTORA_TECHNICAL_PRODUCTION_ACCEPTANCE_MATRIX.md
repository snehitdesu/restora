# RESTORA technical production acceptance matrix

| | |
|---|---|
| Date | 2026-11-16 |
| Tree | `engineering/mega` @ `0e847bc` + uncommitted working tree (nothing committed / pushed / deployed) |
| Supersedes for technical qualification | `RESTORA_PRODUCTION_READINESS_MATRIX.md` (kept; its P2 business items remain there) |
| **Verdict** | **NOT YET PRODUCTION READY** |

**Levels** (column "Lvl"): I implemented · U unit/L2 (SQLite, vitest) · N integration on PostgreSQL · B browser ·
P packaged desktop · F infrastructure-verified · S staging-tested · R production-verified. Upper case = achieved on this
tree with evidence; lower case = required but not achieved; `-` = not applicable.
**Impact:** SB staging blocker · PB production blocker · NB non-blocking.
**Evidence keys:** REG = `docs/qa/FINAL_REGRESSION_REPORT.md`; BASE = `TECHNICAL_QUALIFICATION_BASELINE.md`;
DBQ = `docs/database/FINAL_DATABASE_QUALIFICATION.md`; BDQ = `BROWSER_AND_DESKTOP_QUALIFICATION.md`;
ADQ = `docs/deployment/FINAL_ANTIDEPLOY_QUALIFICATION.md`; BRQ = `docs/operations/FINAL_BACKUP_AND_RESTORE_QUALIFICATION.md`;
OPQ = `docs/operations/FINAL_OPERATIONAL_QUALIFICATION.md`.

## P0

| ID | Category | Requirement | Lvl | Environment | Evidence | Status | Remaining work | Dependency | Impact |
|---|---|---|---|---|---|---|---|---|---|
| T-01 | CI | `tsc --noEmit -p .` exit 0 | I·u | — | Not run (needs ≥ 3 GB; PC < 1 GB) | NOT RUN | CI `sqlite` + `postgres` | Push/PR approval | SB |
| T-02 | CI | ESLint 0 errors / 0 warnings | I·U | Dev PC | `npm run lint` exit 0, "No ESLint warnings or errors" (REG §2) | **PASS** | Re-confirm in CI | — | SB |
| T-03 | QA | Full regression, all groups, isolated | I·U·n·b·p | Dev PC SQLite | 326/326 files, 3,829 passed, 13 skipped, 0 failed (REG §1); 1 timeout root-caused and fixed | **PARTIAL** (SQLite PASS; PG/browser/packaged NOT RUN) | CI | Push/PR approval | SB |
| T-04 | Build | `next build` (hosted) + desktop payload build | I | — | Not run (memory) | NOT RUN | CI `sqlite`, `web-e2e*`, `desktop` | Push/PR approval | SB |
| T-05 | Security | No unaccepted high/critical dependency advisory | I·U | Dev PC | `npm audit --omit=dev --audit-level=high` exit 1: zod 3.25.76 high, mitigated by `assertJsonBounds` (BASE §5) | **PARTIAL** | Owner accepts risk for this release (P1-26) or schedule Zod 4 migration | Owner | PB |
| D-01 | DB | PostgreSQL 16: migrate deploy, status, drift ×2, full suite | I·U·n | — | CI job exists | NOT RUN | CI `postgres (16)` | Push/PR approval | SB |
| D-02 | DB | PostgreSQL 17: same + Prisma compat | I·n | — | CI matrix entry added (BASE §4) | NOT RUN | CI `postgres (17)` | Push/PR approval | PB |
| D-03 | DB | App start + readiness on PG17 | I·U·n·s | — | DBQ DB-12 | NOT RUN | Disposable PG17 / staging | Approval | PB |
| D-04 | DB | AUTH-03 shared rate limit (40-way exact, 429 + Retry-After, fail closed, no memory fallback, startup gate) | I·U·n·f | Dev PC SQLite | `rate-limit-store*`, `env-validation` PASS (DBQ DB-06) | **PARTIAL** | PG run (D-01/02); Antideploy C1 | CI; Owner | PB |
| D-05 | DB | Rate-limit keys not reversible (T1) | I·U | Dev PC | `rate-limit-key.test.ts` 6/6; design DBQ §3 | **PASS** (code) | Ships with the commit | Commit approval | NB |
| D-06 | DB | SQLite drift; migrator ordering / checksum / newer-DB refusal / interrupted migration | I·U | Dev PC | Drift exit 0; `tests/desktop` + `tests/db` PASS | **PASS** | — | — | — |
| D-07 | DB | 8 pending migrations rehearsed on a restored production copy | I·n·r | — | DBQ DB-13 | NOT RUN | Preflight on restored copy | Owner; backup (O-01) | PB |
| A-01 | Auth | AUTH-01..08 + A-01..A-30 signed off | I·U·n·b·p·f | Dev PC | `tests/auth` 629/629; sign-off doc says not signed off | **PARTIAL** | L3, L4, L5, D1–D3 | CI; Owner; machine | PB |
| A-02 | Auth | AUTH-06 forward-only hashing; older build refuses newer DB; hash never reverted | I·U·n·p | Dev PC | `auth06-downgrade-guard`, `password-rollback-compat`, `infrastructure` PASS | **PARTIAL** | PG (CI); packaged W4/W5 | CI; machine | PB |
| A-03 | Auth | Cookie attributes in a real browser (HttpOnly, SameSite=Lax, Secure, Path) | I·U·b·s | — | Assertions added to `e2e/login.spec.ts` | NOT RUN | CI `web-e2e`; staging S20 | Push/PR approval | SB |
| B-01 | Browser | All 66 browser specs green (SQLite + PG16) | I·b | — | — | NOT RUN | CI `web-e2e`, `web-e2e-postgres` | Push/PR approval | SB |
| P-01 | Desktop | Packaged Windows: fuses, asar integrity, upgrade, launch attacks, lifecycle, restaurant day | I·U·p | — | `desktop:verify` (CI) | NOT RUN | CI `desktop` | Push/PR approval | PB (desktop) |
| P-02 | Desktop | Packaged 421 for foreign Host + cookie attributes (W8, W10) | I·U·p | — | Checks added to `verify-package.ts` (BDQ §3) | NOT RUN | CI `desktop` | Push/PR approval | PB (desktop) |
| P-03 | Desktop | NSIS installer + portable built from the verified folder, SHA-256, artifact | I·p | — | `ci.yml` steps added | NOT RUN | CI `desktop` | Push/PR approval | PB (desktop) |
| P-04 | Desktop | Clean Windows W1–W14 (install, bootstrap, restart, upgrade, downgrade refusal, uninstall/reinstall, data kept, backup/restore, error recovery) | I·U·p | — | `DESKTOP_RELEASE_QUALIFICATION.md` §3 | NOT RUN | Isolated Windows machine | Machine; approval | PB (desktop) |
| F-01 | Infra | `RATE_LIMIT_STORE=database` on Antideploy | I·U·f | — | ADQ §1 | BLOCKED | Owner sets it | Owner | PB |
| F-02 | Infra | `TRUSTED_PROXY_HOPS` from the real proxy chain; spoofed XFF ignored live | I·U·f·s | — | ADQ §2 | BLOCKED | Provider facts or approved staging diagnostic | Owner | PB |
| F-03 | Infra | `PUBLIC_BASE_URL` https origin; HTTPS + Secure cookie at the edge | I·U·f·s | — | ADQ §3 | NOT VERIFIED | Owner sets; S20 | Owner | PB |
| O-01 | DR | Scheduled, durable, encrypted hosted backup with alerting; key custody decided | I·U·f | — | BRQ §1 | BLOCKED | Storage, runner, key owner | Owner | PB |
| O-02 | DR | Hosted restore rehearsal (backup → validate → restore → schema/counts/relations → app start → smoke → failed restore refused) | I·U·n | — | BRQ §2 | NOT RUN | Disposable PG | Approval / environment | PB |
| O-03 | DR | Desktop backup / restore / corrupt / tamper / version refusal | I·U·p | Dev PC SQLite | Rehearsal exit 0 PASSED; `tests/desktop` 147 PASS (BRQ §2) | **PARTIAL** (L2 PASS; W7/W12 NOT RUN) | Clean machine | Machine | PB (desktop) |
| O-04 | Ops | Monitoring running (probe, metrics, platform resources) | I·U·f | — | OPQ §1 | NOT RUN | Configure on staging, then prod | Owner | PB |
| O-05 | Ops | Alert delivery to the operator tested (outage, DB, backup, error rate, auth failures, resources) | I·U·f·s | — | OPQ §2 | NOT RUN | Receiver + staging test | Owner | PB |
| O-06 | Ops | Health / readiness accurate; logs redacted | I·U | Dev PC | `tests/ops` 102, auth/api redaction tests PASS (OPQ §3–4) | **PASS** (L2) | Live confirmation in S2 | — | NB |
| S-01 | Staging | S1–S24 all PASS | s | — | `STAGING_RELEASE_ACCEPTANCE.md` (0/24) | NOT RUN | Commit → CI → deploy staging → run | Owner approval | PB |
| R-01 | Release | Checklist complete (version, notes, SHA, CI, backup-before-release, rollback, contacts) | r | — | `FINAL_PRODUCTION_RELEASE_CHECKLIST.md` | NOT RUN | All above | Owner | PB |

## P1

| ID | Category | Requirement | Status | Remaining work | Dependency | Impact |
|---|---|---|---|---|---|---|
| P1-15 | Modules | POS, KDS, reservations, inventory, procurement, billing at L3/L4 | PARTIAL (L2 PASS: domain 1,327 / ui+integrations 791) | CI + staging S10–S16 | CI; staging | SB |
| P1-16 | Auth | Owner bootstrap + recovery at L4/staging | PARTIAL (L2 PASS) | S3; W1 | Staging | SB |
| P1-26 | Security | Zod GHSA-mrhx-c7xc-m3w5 formally accepted for this release, Zod 4 migration scheduled | OPEN | Owner decision | Owner | PB until accepted |
| P1-27 | Ops | Incident contacts recorded | OPEN | Owner fills `docs/incident-response.md` | Owner | PB |
| P1-28 | Desktop | Previous **packaged** release available for installer-to-installer upgrade (W4) | OPEN | Keep rc.5 / rc.6 installer artifacts | Owner | PB (desktop) |

P2 items (printers, pilot, independent security assessment, tax/legal, load test, signed installer) are unchanged:
`RESTORA_PRODUCTION_READINESS_MATRIX.md` P2.

## Definition of done (prompt §15)

| Criterion | Met |
|---|---|
| TypeScript passes | No (not run) |
| ESLint passes | **Yes** (local) |
| Full regression passes | SQLite yes; PG / browser / packaged no |
| Production builds pass | No (not run) |
| Dependency findings addressed or accepted | Mitigated; acceptance pending (P1-26) |
| PostgreSQL 16 / 17 pass | No / No |
| AUTH-03 passes | L2 yes; L3 + infra no |
| Authentication signed off | No |
| Browser qualification | No |
| Packaged desktop qualification | No |
| Antideploy configuration verified | No |
| Scheduled hosted backups work | No |
| Restore rehearsal | Desktop L2 yes; hosted no |
| Monitoring + alerts operational | No |
| Staging smoke all pass | No (0/24) |
| Deployment + rollback verified | Documented; not verified |

→ **NOT YET PRODUCTION READY.**
