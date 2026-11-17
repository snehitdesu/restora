# RESTORA production readiness matrix (master)

| | |
|---|---|
| Date | 2026-11-16 |
| Code | `engineering/mega` @ `0e847bc` + uncommitted working tree (not committed, pushed or deployed) |
| Supersedes for release decisions | `docs/v6/RESTORA_V6_PRODUCTION_READINESS_MATRIX.md` (kept as the V6 history) |
| **Verdict** | **NOT YET PRODUCTION READY** |
| Update | Technical qualification continues in `RESTORA_TECHNICAL_PRODUCTION_ACCEPTANCE_MATRIX.md` (same day, second pass: full SQLite suite, lint, audit, desktop rehearsal, T1, CI PG17 + NSIS). P2 rows below remain authoritative |

Levels: **Code** implemented · **Unit/L2** tested on SQLite · **Int/L3** PostgreSQL · **Browser/L4** · **Desktop/L5** packaged
app · **Infra** verified on the real infrastructure · **Ops** operated in production.
Cell values: PASS · PARTIAL · BLOCKED · NOT RUN · n/a. Release impact: **SB** = staging blocker, **PB** = production
blocker, **NB** = non-blocking.

## P0

| ID | Area | Requirement | Implementation | Code | L2 | L3 | L4 | L5 | Infra | Status | Remaining work | Dependency | Impact |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| P0-01 | Auth | AUTH-06 rollback cannot lock users out | Marker migration + readiness guard + forward-only policy (this session) | PASS | PASS | NOT RUN | n/a | NOT RUN | n/a | PARTIAL | CI PG run; packaged downgrade W5 | CI approval; Windows machine | PB |
| P0-02 | Auth | AUTH-01..08 signed off | Existing auth architecture | PASS | PASS | NOT RUN | NOT RUN | NOT RUN | BLOCKED | PARTIAL | L3/L4/L5, D1–D3 | CI; Owner; machine | PB |
| P0-03 | Auth | A-04 cookies, A-05 token storage, A-27 secret rotation | Tests added | PASS | PASS | NOT RUN | NOT RUN | NOT RUN | n/a | PARTIAL | Browser cookie check (CI web-e2e / staging S20) | CI | SB |
| P0-04 | DB | PostgreSQL 16 qualification (migrations, drift, full suite) | CI job exists | PASS | n/a | NOT RUN | NOT RUN | n/a | NOT RUN | NOT RUN | Push + PR | Owner approval | SB |
| P0-05 | DB | AUTH-03 shared rate limit on PostgreSQL (40-way exact, fail closed, 429/Retry-After) | `rateLimitDb.ts` | PASS | PASS | NOT RUN | n/a | n/a | NOT RUN | PARTIAL | CI PG run | Owner approval | SB |
| P0-06 | Deploy | `RATE_LIMIT_STORE=database` on Antideploy | Runbook updated | n/a | PASS (startup gate) | n/a | n/a | n/a | BLOCKED | BLOCKED | Owner sets the variable | Owner | PB |
| P0-07 | Deploy | `TRUSTED_PROXY_HOPS` from real topology | — | PASS | PASS | n/a | n/a | n/a | BLOCKED | BLOCKED | Proxy-chain evidence | Owner / Antideploy | PB |
| P0-08 | QA | Full TypeScript `tsc --noEmit` exit 0 | — | — | — | — | — | — | — | NOT RUN | CI or a ≥ 3 GB machine | CI approval | SB |
| P0-09 | QA | Full regression | — | — | See `FINAL_REGRESSION_REPORT.md` | NOT RUN | NOT RUN | NOT RUN | — | PARTIAL | L3/L4/L5 in CI | CI approval | SB |
| P0-10 | QA | Production build (`next build`) | — | — | — | — | — | — | — | NOT RUN | CI `sqlite` job | CI approval | SB |
| P0-11 | Security | No open critical / high vulnerability; tenant isolation | Audit this session | PASS | PASS | NOT RUN | NOT RUN | NOT RUN | n/a | PARTIAL | L3 run; independent test (P2-20) | CI | PB |
| P0-12 | DR | Hosted backup scheduled, durable, encrypted; restore rehearsed | Tooling only | PASS | PASS (scripts tests) | NOT RUN | n/a | n/a | BLOCKED | BLOCKED | Runner, storage, key custody, rehearsal | Owner / provider | PB |
| P0-13 | DR | Desktop backup + restore | Existing | PASS | PASS | n/a | n/a | NOT RUN | n/a | PARTIAL | W-series on Windows | Machine | PB (desktop) |
| P0-14 | DB | App ↔ DB compatibility + migration rollback policy | Policy + guards | PASS | PASS | NOT RUN | n/a | NOT RUN | n/a | PARTIAL | As P0-01 | — | PB |

## P1

| ID | Area | Requirement | Code | L2 | L3 | L4 | L5 | Infra | Status | Remaining work | Dependency | Impact |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| P1-11 | Desktop | Packaged Windows qualification W1–W14 | PASS | PASS (equivalents) | n/a | n/a | NOT RUN | n/a | NOT RUN | Fresh package + clean Windows | Machine; approval | PB (desktop) |
| P1-12 | Desktop | Install / upgrade / downgrade refusal / recovery | PASS | PASS | n/a | n/a | NOT RUN | n/a | PARTIAL | W4–W7 | Machine | PB (desktop) |
| P1-13 | Ops | Logging, monitoring, alerting operational | PASS | PASS | n/a | n/a | n/a | NOT RUN | PARTIAL | Probe, alert webhook, log shipping | Owner | PB |
| P1-14 | Release | Staging deployed + S1–S24 | — | — | — | — | — | NOT RUN | NOT RUN | Commit, push, CI, deploy | Owner approval | PB |
| P1-15 | Modules | POS, KDS, reservations, inventory, procurement, billing reliability | PASS | PASS | NOT RUN | NOT RUN | NOT RUN | n/a | PARTIAL | L3/L4 in CI; staging S10–S16 | CI; staging | SB |
| P1-16 | Auth | Owner bootstrap + recovery | PASS | PASS | NOT RUN | NOT RUN | NOT RUN | NOT RUN | PARTIAL | Staging S3; packaged W1 | Staging | SB |
| P1-17 | Release | Artifacts + runbook | Runbook written | n/a | n/a | n/a | n/a | n/a | PARTIAL | Version number, artifacts, release notes | Owner | PB |
| P1-18 | Desktop | Host / DNS-rebinding 421 in the packaged app (D3) | PASS | PASS | n/a | n/a | NOT RUN | n/a | NOT RUN | W8 | Machine | PB (desktop) |

## P2

| ID | Requirement | Status | Dependency | Impact |
|---|---|---|---|---|
| P2-18 | Printer / cash drawer qualification (if promised) | BLOCKED | Devices | PB if promised, else NB |
| P2-19 | Restaurant pilot | BLOCKED | A cooperating restaurant | Owner decision |
| P2-20 | Independent security assessment | BLOCKED | External party | Owner decision (recommended before public hosted launch) |
| P2-21 | Tax / legal review of invoices and privacy | BLOCKED | Qualified reviewer | Owner decision |
| P2-22 | Support procedures + staff guides | PARTIAL (`docs/handover/staff-guides`) | — | NB |
| P2-23 | Load test at launch scale | NOT RUN on this tree (`scripts/ops/load-test.mjs`) | Staging | NB for a single-restaurant launch |
| P2-24 | Signed installer | BLOCKED (no certificate) | Certificate | NB if the unsigned-installer limitation is accepted in writing |

## Definition of done: current position

| Criterion | Met? |
|---|---|
| All P0 PASS | **No** (0 of 14 fully PASS across all applicable levels) |
| Authentication signed off | No |
| AUTH-06 rollback safely resolved | Code yes; qualification at L3 / L5 pending |
| PostgreSQL + rate limit qualified | No (CI run pending approval) |
| Trusted proxy verified | No |
| Full regression + `tsc` | No: 4 of 13 groups re-run on the final tree (1,073 passed, 0 failed); the rest were stopped by the memory guard; `tsc` not run |
| Production build | No |
| Critical security issues resolved | Yes in code; config D1/D2 open |
| Backup / restore rehearsed | Desktop L2 yes; hosted no |
| Desktop release in scope | No |
| Staging smoke | No |
| Deployment + rollback documented **and verified** | Documented; not verified |
| No issue can cause data loss / unauthorized access / lockout | Not demonstrable until the above |
