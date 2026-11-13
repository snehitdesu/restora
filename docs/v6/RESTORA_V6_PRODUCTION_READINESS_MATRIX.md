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
| INC-03 | Per-outlet KOT numbers, PostgreSQL concurrency | Inc 3 | `services/counters.ts` (2-connection autocommit pool) | `42b810b`: 20/20 concurrent round-sends, 0 failed on PostgreSQL (L2, L3) | KOT number gaps on rollback (PostgreSQL, by design) | TESTED | 2026-11-14 |
| INC-03B | KOT grouping, rounds, VOID slips, 58/80 layout, non-ASCII fallback | 3b | `domain/kotPrint.ts`, `escpos.ts`, `printing.ts`, `kot.ts` | `8bb7e91`: SQLite 3,570; PostgreSQL 2,473 / 0 failed; browser 159/159; receipt hashes unchanged (L2–L4) | Paper (L7) needs printers | TESTED (L7 pending) | 2026-11-14 |
| INC-03C | Printer-aware 58/80 mm profiles; KOT-D6 station routing | 3c | `integrations/printer/profile.ts`, `Printer.kotDoubleSize`, `printing.ts` | SQLite targeted 18 + full suite; PostgreSQL / browser: see tracker | Paper (L7) needs printers | IN PROGRESS | 2026-11-14 |
| INC-04 | Tenant isolation: scope.ts truth, static ratchet, cross-tenant record tests | Inc 4 | `scope.ts`, `tests/security/*` | SQLite: cross-tenant 3/3 (20 HTTP attempts 404), ratchet 2/2 | No database RLS (SEC-V6-01 c, V6.1 decision) | IN PROGRESS | 2026-11-14 |
| INC-05 | Cashier least privilege (B-11) | Inc 5 | `rbac.ts`, drawer list, nav | SQLite: cashier 4/4 (403 on 16 finance reads, till day completes), golden file reviewed | — | IN PROGRESS | 2026-11-14 |
| INC-06 | Hosted first run; Owner recovery code redeem in the browser | Inc 6 | `bootstrap.ts` (CLI only, no web bootstrap), `/recover` | Concurrent bootstrap → 1 Owner (SQLite); OWNREC-001/002 browser spec written | Hosted Owner bootstrap is an Owner action (B-01) | IN PROGRESS | 2026-11-14 |
| INC-06B | Better Auth (partial adoption) | 6b | Assessment documents (gate A) | — | **Gate B: Owner approval and package versions**; no package installed | BLOCKED (approval) | 2026-11-14 |
| INC-07 | Payment hardening: concurrent tills, split rounding properties | Inc 7 | Existing `payment.ts` (binding check in verify), `keyedLock` | `payment-balance`, `payment-hardening`, `split-billing` (L2, L3 in earlier runs); new `payment-race` 3/3 and `bill-split-property` 3/3 (4,500 random cases) on SQLite | — | IN PROGRESS | 2026-11-14 |
| INC-08 | Bill / receipt template editor (58 / 80 / A4) | Inc 8 | Spec `RECEIPT_TEMPLATE_SPECIFICATION.md`; code in progress | — | Compliance wording review (Rule 46) | IN PROGRESS | 2026-11-14 |
| INC-09 | ACC-D4 roster hydration (PostgreSQL) | Inc 9 | — | Static review: no non-deterministic render found | Needs the non-minified PostgreSQL build loop | IN PROGRESS | 2026-11-14 |
| INC-10 | Forecasting with explanation, confidence, overrides, MAPE, draft indents | Inc 10 | `domain/forecast.ts` (model) | Model 8/8 (pure) | Service, screen, accuracy store to build | IN PROGRESS | 2026-11-14 |
| INC-11 | UNVERIFIED rows → browser tests (B-21, inventory list) | Inc 11 | — | — | — | NOT STARTED | — |
| INC-12 | B-17 not-found sweep | Inc 12 | `src/app/not-found.tsx` exists | — | — | NOT STARTED | — |
| INC-13 | Growth reversal (coupon / loyalty / referral on refund) | Inc 13 | `coupons.ts`, `loyalty.ts` reversal code exists | — | Tests to add | NOT STARTED | — |
| INC-14 | Durable exports + external cron design | Inc 14 | `ExportStorage` interface + local storage exist | — | Object storage and scheduler are Owner / hosting items | NOT STARTED | — |
| INC-15 | Razorpay sandbox re-enable; aggregator pipeline hardening | Inc 15 | Adapter disabled for new checkouts | — | D-2 decision; Razorpay test keys | NOT STARTED | — |
| INC-16 | Desktop Cloud Mode + Sync V2 | Inc 16 | Existing cloud sync (`docs/cloud-sync-status.md`) | — | — | NOT STARTED | — |
| INC-17 | Hardware checklist refresh | Inc 17 | `docs/handover/coders-cafe-hardware-acceptance.md` | — | Devices (B-20) | NOT STARTED | — |
| INC-18 | Final testing, readiness, handover | Inc 18 | This matrix, handover | — | — | IN PROGRESS | 2026-11-14 |

## 2. Release-critical workstreams

| ID | Requirement | Implementation | Evidence | Open | Status | Date |
|---|---|---|---|---|---|---|
| FIN-01 | A payment is never captured twice by retries / duplicate submission | `payment.ts` idempotency keys, verify re-check | `payment-balance`, `idempotency-refunds`, PAYMENT-004 (L2–L4, earlier runs) | — | TESTED | 2026-11-13 |
| FIN-02 | Duplicate / out-of-order / invalid provider callbacks have no duplicate effect | `webhooks.ts` (signature, event id dedupe) | `payment-balance` webhook cases, `webhook-tenant` | Live providers not connected | TESTED | 2026-11-13 |
| FIN-03 | Concurrent tills never overpay or double-settle | Binding check in `verifyPayment` (SERIALIZABLE on PostgreSQL), per-outlet settlement lock | 2-, 3-, 8-way races (`payment-balance`, `payment-race`) | PostgreSQL run of `payment-race` pending (tracker) | IN PROGRESS | 2026-11-14 |
| FIN-04 | Split allocations reconcile exactly | `domain/billSplit.ts` | Grid test + 4,500 seeded random cases incl. counter payments | — | TESTED (L2) | 2026-11-14 |
| FIN-05 | Refunds never exceed refundable value; duplicate refund refused | `refundPayment` | PH1 races, `idempotency-refunds` | — | TESTED | 2026-11-13 |
| FIN-06 | Money arithmetic is decimal | `domain/money.ts` (Decimal.js via Prisma) | Code review; property tests use integer paise | — | TESTED | 2026-11-14 |
| FIN-07 | Reports reconcile with transactions | `financialIntegrity` check, A3 split reporting | PH4, `split-billing` A3 | — | TESTED | 2026-11-13 |
| SEC-01 | Server-side authorization on every route | `createRouter` gate + service `assertCan` | Route authorization sweep (every route × 11 callers) | — | TESTED | 2026-11-13 |
| SEC-02 | Cross-tenant access answers 404 with real ids | Application-layer scope (no RLS) | `cross-tenant` (SQLite) | PostgreSQL run pending; RLS not in place | IN PROGRESS | 2026-11-14 |
| SEC-03 | Cashier least privilege | B-11 fix | See INC-05 | — | IN PROGRESS | 2026-11-14 |
| SEC-04 | Electron hardening (context isolation, sandbox, no node integration, print window without JS) | `desktop/main/main.ts`, `hardware.ts` | Code inspection 2026-11-14; desktop E2E suites (earlier) | Signed installer: no certificate | TESTED (code + earlier E2E) | 2026-11-14 |
| SEC-05 | Independent penetration test | — | — | **Must be an independent party**; Claude's review is not independent | BLOCKED (external) | — |
| AUTH-01 | Owner recovery codes: single use, rate limited, sessions revoked | `recoveryCodes.ts`, `/api/auth/recovery` | `owner-recovery` unit suite; OWNREC browser spec (see tracker) | — | IN PROGRESS | 2026-11-14 |
| AUTH-02 | First Owner bootstrap: one Owner under concurrency, CLI only | `bootstrap.ts` | `bootstrap` incl. 4-way concurrency (SQLite) | Hosted bootstrap B-01 is the Owner's | TESTED (L2) | 2026-11-14 |
| DB-01 | Migrations apply fresh and as an upgrade on both databases; schema matches | Committed histories | `migrate deploy` / `status` / `diff` clean (PostgreSQL), SQLite history builds every test DB | — | TESTED | 2026-11-14 |
| DB-02 | OBS-V6-01: retried serialization conflicts logged as errors | `db/client.ts` | Finding only | Fix pending | NOT STARTED | — |
| SYNC-01 | Offline operation and sync durability | Existing cloud sync | `tests/sync/*` (earlier runs) | Sync V2 design (increment 16) | TESTED (existing scope) | 2026-11-13 |
| DESK-01 | Installed desktop: fresh install, upgrade, restart, recovery | Electron app | RC.5 installer tests in the protected VM (historical) | Clean-Windows run for V6, signed artifact | BLOCKED (environment) | — |
| HW-01 | 58 / 80 mm printing on paper, drawer, reconnection | Printing stack | Simulated + driver tests only | Devices (B-20) | BLOCKED (hardware) | — |
| BDR-01 | Backups and isolated restore | `docs/handover/backup-and-recovery-procedure.md` | Local cold-copy rehearsal (Nov 4) | Provider-level PITR rehearsal (B-02) | BLOCKED (provider access) | — |
| PERF-01 | Measured performance targets | — | Concurrency tests only | Load tests at ≥ 4 GB free RAM | NOT STARTED | — |
| OBS-01 | Structured logs without secrets; alerts | `server/observability` | Existing log tests | OBS-V6-01 | IN PROGRESS | — |
| COMP-01 | Privacy, GST invoice wording, licensing review package | `docs/compliance-readiness.md`, `docs/data-retention.md` | — | Qualified legal / tax review | BLOCKED (external review) | — |
| PILOT-01 | Real restaurant pilot | — | — | Cooperating restaurant | BLOCKED (people) | — |

## 3. Release gates

| Gate | Status | Why |
|---|---|---|
| 1 Functional correctness | NOT TESTED (V6 scope incomplete) | Increments 8–18 in progress or not started |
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
