# RESTORA V6 production-readiness matrix

First version 2026-11-14 (autonomous execution prompt §22). Updated as increments land; the evidence behind every
TESTED / VERIFIED row is in `RESTORA_V6_EXECUTION_TRACKER.md` (command, exit code, counts) or the named document.

**Statuses** (only these): NOT STARTED · IN PROGRESS · IMPLEMENTED (code exists, verification incomplete) · TESTED
(relevant automated tests ran and passed) · VERIFIED (sufficient evidence incl. required manual / physical
qualification) · BLOCKED (external or environmental dependency) · DEFERRED (outside approved scope).

**Evidence levels** (`RESTORA_V6_ACCEPTANCE_CRITERIA.md`): L2 SQLite automated, L3 PostgreSQL automated, L4 browser
(hosted build), L5 desktop, L6 hosted Cloud Mode, L7 physical hardware, L8 provider sandbox, L9 live provider, L10
Owner / real user. A row is VERIFIED only at the level its criteria require; a physical, provider or real-user level
that has not happened keeps the row below VERIFIED, whatever the code does.

To keep the table readable, the prompt's columns are merged: *Implementation* = location; *Evidence* = tests,
commands and levels reached; *Open* = defects, risk, external dependency and Owner action.

## 1. V6 increments

| ID | Requirement | Source | Implementation | Evidence | Open | Status | Date |
|---|---|---|---|---|---|---|---|
| INC-01 | One effective-dated business day per outlet (D-1) | Inc 1 | `OutletDayRule`, `domain/time` | `1a682d4`: SQLite 117 files, PostgreSQL all business-day tests (L2, L3) | No screen flow of its own | TESTED | 2026-11-13 |
| INC-02 | Customer order tokens per outlet and business day | Inc 2 | `domain/token.ts`, `services/orderToken.ts` | `90eec0f`: SQLite 3,532; PostgreSQL 170 files; browser 159/159 (L2–L4) | — | VERIFIED (L2–L4) | 2026-11-13 |
| INC-03 | Per-outlet KOT numbers, PostgreSQL concurrency | Inc 3 | `services/counters.ts`; per-outlet kitchen-send queue (`97ea625`) | `42b810b`; a residual (1 of 20 round-sends exhausting retries) seen again 2026-11-14 and fixed: PostgreSQL loop 5/5 × 26/26, 0 serialization failures | KOT gaps on rollback (PostgreSQL, by design) | TESTED | 2026-11-14 |
| INC-03B | KOT grouping, rounds, VOID slips, 58/80 layout, non-ASCII fallback | 3b | `domain/kotPrint.ts`, `escpos.ts`, `printing.ts`, `kot.ts` | `8bb7e91`: SQLite 3,570; PostgreSQL 2,473 / 0 failed; browser 159/159; receipt hashes unchanged (L2–L4) | Paper (L7) needs printers | TESTED (L7 pending) | 2026-11-14 |
| INC-03C | Printer-aware 58/80 mm profiles; KOT-D6 station routing | 3c | `profile.ts`, `Printer.kotDoubleSize`, `printing.ts` | `9d2fe33`: SQLite, PostgreSQL 0 failed, browser 159 passed (L2–L4) | Paper (L7) | TESTED (L7 pending) | 2026-11-14 |
| INC-04 | Tenant isolation: scope.ts truth, static ratchet, cross-tenant record tests | Inc 4 | `scope.ts`, `tests/security/*` | `6bd7b96`: both databases (L2, L3) | No database RLS (V6.1 decision) | TESTED | 2026-11-14 |
| INC-05 | Cashier least privilege (B-11) | Inc 5 | `rbac.ts`, drawer list, nav | `6934bbf`: L2, L3, L4 | — | VERIFIED (L2–L4) | 2026-11-14 |
| INC-06 | Hosted first run; Owner recovery in the browser | Inc 6 | CLI bootstrap, `/recover` | `60388e9`: concurrent bootstrap → 1 Owner (L2); OWNREC-001/002 (L4) | Hosted bootstrap B-01 is the Owner's | TESTED (L2, L4) | 2026-11-14 |
| INC-06B | Authentication security acceptance (existing architecture; Better Auth rejected 2026-11-16) | 6b | `BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`; AUTH-01/02 `a0188ec`; AUTH-03..08 working tree | See `docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md` | PostgreSQL rate-limit run, packaged-desktop Host E2E and Antideploy proxy hops outstanding | IN QUALIFICATION | 2026-11-16 |
| INC-07 | Payment hardening | Inc 7 | `payment.ts`, `keyedLock` | `c8e0d6b`: races + 4,500 split cases (L2, L3) | — | TESTED | 2026-11-14 |
| INC-08 | Bill / receipt template editor (58 / 80 / A4) | Inc 8 | `receiptTemplates.ts`, `a4.ts`, `escpos.ts` | `e0321f3`: L2, L3; golden receipts unchanged; browser TEMPLATE-001 (full suite 05:57) and TEMPLATE-002 (06:36) passed (L4) | Rule 46 wording review (tax) | TESTED (L2–L4) | 2026-11-14 |
| INC-09 | ACC-D4 roster hydration (PostgreSQL) | Inc 9 | — | Static review clean; dev build on PostgreSQL, 36 fresh tablet loads (normal / slow roster API / all APIs slow): 0 console errors | Root cause not established; not reproducible on current code; QUALITY-001 guards it | IN PROGRESS (not reproduced) | 2026-11-14 |
| INC-10 | Forecasting | Inc 10 | `domain/forecast.ts`, `forecasting.ts`, screen | `07c6ede`: L2, L3; FORECAST-001/002 passed (L4, 06:36) | E2E seed has no 14-day history: browser shows the honest empty / insufficient states | TESTED (L2–L4) | 2026-11-14 |
| INC-11 | UNVERIFIED rows → browser tests | Inc 11 | `e2e/setup-screens`, `reservation-noshow`, `indent-workflow`, `terminals`, `modifier-groups`, `discount-limits`, `outlet-settings`, `reorder-alerts`, `vendor-payments`, `production-batches`, `segments`, `anomalies`, `variance`, `upsell`, `prep-times`, `departments`, `aggregator-payouts`, `department-costing`, `reconciliation` | Passed in targeted browser runs (L4): SETUP-001/002, RES-005, INDENT-001/002, TERM-001, MOD-SCREEN-001, DISC-LIMIT-001, OUTLET-001, OWNREC-001/002, REORDER-001/002, VENDOR-PAY-001/002, PROD-BATCH-001, SEGMENT-001, ANOMALY-001/002, VARIANCE-001, UPSELL-001, PREP-001, DEPT-001, AGG-PAY-001, DEPT-COST-001. RECON-002 exposed a client defect (enveloped `null` returned as the envelope), fixed in `client.ts` (`d276c0d`) with a unit test; RECON-001/002 2/2 on the rebuilt app | Customer retention / campaign analytics: no screen exists (Partial). Daily reconciliation draft with a difference cannot be driven on the seed (today locked, no earlier payments); service tests cover it. Hosted support-authorized recovery blocked on B-05. OBS-V6-02, OBS-V6-03 recorded | TESTED L4 (every row promoted except the Partial / blocked ones named; full suites on the final tree pending) | 2026-11-14 |
| INC-12 | B-17 not-found | Inc 12 | `States.tsx` NotFoundState; stock, menu item, customer route fixes (`ff4cd86`, `a4127ed`) | Component tests; NOTFOUND-001 (17 detail routes) and NOTFOUND-002 (foreign id = made-up id) passed (L4, 07:24); customer 404 on API (L2) | — | VERIFIED (L2, L4) | 2026-11-14 |
| INC-13 | Growth reversal | Inc 13 | Existing reversal code | `0793879`: L2, L3 | D-4 policy (Owner) | TESTED | 2026-11-14 |
| INC-14 | Durable exports + scheduler design | Inc 14 | `exportStorageS3.ts` | `5c542b1`: L2, L3; S3 double; AWS SigV4 vector | Bucket + scheduler (Owner / hosting) | BLOCKED (activation) | 2026-11-14 |
| INC-15 | Razorpay sandbox; aggregator hardening | Inc 15 | Not implemented (excluded) | — | **EXPLICITLY EXCLUDED** from V6 execution by the Owner (2026-11-14): not implemented, Razorpay checkout stays retired, provider activation unchanged, D-2 not pursued; not a prerequisite for any other increment | EXPLICITLY EXCLUDED | 2026-11-14 |
| INC-16 | Desktop Cloud Mode + Sync V2 | Inc 16 | Cloud Mode `a5f75eb` (`cloudMode.ts`, `main.ts`, `mode.html`, `offline.html`); Sync V2 design only | Cloud Mode: policy 10/10; desktop build 0; desktop E2E CLOUD-01..04 4/4 and the 15 existing desktop flows with the new first-run page (L5, unpacked build) | DC-03..06, DC-08 need the real hosted app; DC-12 clean VM; Sync V2 BLOCKED on per-device numbering (Owner + tax reviewer) | Cloud Mode TESTED (L5 unpacked); Sync V2 BLOCKED | 2026-11-14 |
| INC-17 | Hardware checklist refresh | Inc 17 | `HARDWARE_QUALIFICATION_CHECKLIST.md` | Document | Devices (B-20) | BLOCKED (hardware) | 2026-11-14 |
| INC-18 | Final testing, readiness, handover | Inc 18 | This matrix, handover | — | — | IN PROGRESS | 2026-11-14 |

## 2. Release-critical workstreams

| ID | Requirement | Implementation | Evidence | Open | Status | Date |
|---|---|---|---|---|---|---|
| FIN-01 | A payment is never captured twice by retries / duplicate submission | `payment.ts` idempotency keys, verify re-check | `payment-balance`, `idempotency-refunds`, PAYMENT-004 (L2–L4, earlier runs) | — | TESTED | 2026-11-13 |
| FIN-02 | Duplicate / out-of-order / invalid provider callbacks have no duplicate effect | `webhooks.ts` (signature, event id dedupe) | `payment-balance` webhook cases, `webhook-tenant` | Live providers not connected | TESTED | 2026-11-13 |
| FIN-03 | Concurrent tills never overpay or double-settle | Binding check in `verifyPayment` (SERIALIZABLE on PostgreSQL), per-outlet settlement lock | 2-, 3-, 8-way races on both databases | — | TESTED | 2026-11-14 |
| FIN-04 | Split allocations reconcile exactly | `domain/billSplit.ts` | Grid test + 4,500 seeded random cases incl. counter payments | — | TESTED (L2) | 2026-11-14 |
| FIN-05 | Refunds never exceed refundable value; duplicate refund refused | `refundPayment` | PH1 races, `idempotency-refunds` | — | TESTED | 2026-11-13 |
| FIN-06 | Money arithmetic is decimal | `domain/money.ts` (Decimal.js via Prisma) | Code review; property tests use integer paise | — | TESTED | 2026-11-14 |
| FIN-07 | Reports reconcile with transactions | `financialIntegrity` check, A3 split reporting | PH4, `split-billing` A3 | — | TESTED | 2026-11-13 |
| SEC-01 | Server-side authorization on every route | `createRouter` gate + service `assertCan` | Route authorization sweep (every route × 11 callers) | — | TESTED | 2026-11-13 |
| SEC-02 | Cross-tenant access answers 404 with real ids | Application-layer scope (no RLS) | `cross-tenant` on both databases | RLS not in place | TESTED | 2026-11-14 |
| SEC-03 | Cashier least privilege | B-11 fix | See INC-05 | — | VERIFIED (L2–L4) | 2026-11-14 |
| SEC-04 | Electron hardening (context isolation, sandbox, no node integration, print window without JS) | `desktop/main/main.ts`, `hardware.ts`; Cloud Mode: no preload for remote content, IPC refused | Code inspection; desktop E2E 15 + CLOUD-02 (no bridge, off-origin navigation blocked) | Signed installer: no certificate | TESTED | 2026-11-14 |
| SEC-05 | Independent penetration test | — | — | **Must be an independent party**; Claude's review is not independent | BLOCKED (external) | — |
| AUTH-01 | Owner recovery codes: single use, rate limited, sessions revoked | `recoveryCodes.ts`, `/api/auth/recovery` | Unit suite; OWNREC-001/002 browser 7/7 | — | VERIFIED (L2, L4) | 2026-11-14 |
| AUTH-02 | First Owner bootstrap: one Owner under concurrency, CLI only | `bootstrap.ts` | `bootstrap` incl. 4-way concurrency (SQLite) | Hosted bootstrap B-01 is the Owner's | TESTED (L2) | 2026-11-14 |
| DB-01 | Migrations apply fresh and as an upgrade on both databases; schema matches | Committed histories | `migrate deploy` / `status` / `diff` clean (PostgreSQL), SQLite history builds every test DB | — | TESTED | 2026-11-14 |
| DB-02 | OBS-V6-01: retried serialization conflicts logged as errors | `db/client.ts` `classifyDbClientError` (`5bfd7c8`) | Unit 3/3; PostgreSQL run 06:22: 17 commit-time pivots, 0 `db_error` lines | — | VERIFIED (L2, L3) | 2026-11-14 |
| SYNC-01 | Offline operation and sync durability | Existing cloud sync | `tests/sync/*` (earlier runs) | Sync V2 design (increment 16) | TESTED (existing scope) | 2026-11-13 |
| DESK-01 | Installed desktop: fresh install, upgrade, restart, recovery | Electron app | RC.5 installer tests in the protected VM (historical) | Clean-Windows run for V6, signed artifact | BLOCKED (environment) | — |
| HW-01 | 58 / 80 mm printing on paper, drawer, reconnection | Printing stack | Simulated + driver tests only | Devices (B-20) | BLOCKED (hardware) | — |
| BDR-01 | Backups and isolated restore | `docs/handover/backup-and-recovery-procedure.md` | Local cold-copy rehearsal (Nov 4) | Provider-level PITR rehearsal (B-02) | BLOCKED (provider access) | — |
| PERF-01 | Measured performance targets | `tests/perf/core-latency.test.ts` | SQLite baseline (one process): order + KOTs p95 127 ms, payment + settlement p95 127 ms, bill p95 25 ms, sales summary p95 5 ms, forecast p95 38 ms | Production targets need the hosted database; load / concurrency at scale not measured | TESTED (local baseline only) | 2026-11-14 |
| OBS-01 | Structured logs without secrets; alerts | `server/observability` | Existing log tests | OBS-V6-01 | IN PROGRESS | — |
| COMP-01 | Privacy, GST invoice wording, licensing review package | `docs/compliance-readiness.md`, `docs/data-retention.md` | — | Qualified legal / tax review | BLOCKED (external review) | — |
| PILOT-01 | Real restaurant pilot | — | — | Cooperating restaurant | BLOCKED (people) | — |

## 3. Release gates

| Gate | Status | Why |
|---|---|---|
| 1 Functional correctness | NOT TESTED (V6 scope incomplete) | Browser 169 + targeted reruns green; ~13 inventory rows still Unverified; Sync V2 blocked |
| 2 Financial integrity | NOT TESTED (final run pending) | Strong automated evidence; final PostgreSQL run of the V6 additions pending |
| 3 Security | BLOCKED | No independent penetration test |
| 4 Database | NOT TESTED (final run pending) | — |
| 5 Offline and synchronization | NOT TESTED | Sync V2 not started |
| 6 Desktop | BLOCKED | Clean-Windows V6 run and a signed installer |
| 7 Hardware | BLOCKED | Devices |
| 8 Backup and disaster recovery | BLOCKED | Provider-level restore rehearsal |
| 9 Performance | NOT TESTED | — |
| 10 Infrastructure | NOT TESTED | No production deployment is in scope |
| 11 Monitoring | NOT TESTED | — |
| 12 Compliance | BLOCKED | Qualified review |
| 13 Restaurant pilot | BLOCKED | People |
| 14 Release authorization | BLOCKED | Owner |
