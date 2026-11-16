# RESTORA V6 master feature inventory

The authoritative V6 feature register. Reconciled 2026-11-13 against `feat/password-recovery` @ `41fc796` plus the
uncommitted token work (see `INTERRUPTED_WORK_RECOVERY_REPORT.md`).

## Sources

- Code: `src/app` (121 pages, 53 API route files), `src/server/services` (103 modules), `prisma/schema.prisma` (137
  models; 44 SQLite and 34 PostgreSQL migrations), `src/lib/edition.ts`, `src/lib/nav.ts`, `src/integrations/*`.
- Earlier audits used as evidence, not as truth:
  - `docs/audit-2026-11-13/RESTORA_FEATURE_TRUTH_MATRIX.md`: 97 capabilities with browser evidence, re-graded after
    Phase 1.
  - `docs/feature-availability.md`: edition availability.
  - `docs/master-feature-audit.md`: 187 rows against the original proposal.
  - `docs/acceptance-2026-11-13/FINAL_ACCEPTANCE_REPORT.md`.
- Branch ancestry checked: `origin/engineering/mega` and `origin/feat/production-hardening` are both ancestors of HEAD.
  No feature exists on another branch that this one lacks.

## How to read this register

**Status** (one primary status per row):

| # | Status | Bar |
|---|---|---|
| 1 | **Working** | The end-to-end workflow passed in a real browser against a production build, with its effect read back. The date of that evidence is shown. *Working* rows must be re-run at Stage 16 before release; old evidence is not release evidence. |
| 2 | **Disabled** | Implemented and tested, but switched off in an edition (shows which one). |
| 3 | **Partial** | A named part is missing. |
| 4 | **UI only** | Screens without the real behaviour behind them. |
| 5 | **Mock** | Only a mock or emulator provider exists. |
| 6 | **Not implemented** | No working implementation. |
| 7 | **External** | Built, but needs a provider account or hardware to go live. |
| 8 | **Unverified** | Service and API tests pass, but no one has driven the workflow on screen. |
| 9 | **Deferred** | Out of scope by an explicit decision (see `DEFERRED_FEATURES.md`). |

**Stage** is the stage of `RESTORA_V6_IMPLEMENTATION_PLAN.md` that owns the V6 work.

**Edition switches** (`src/lib/edition.ts`): hosted serves everything. The desktop edition turns off `cloudSync`,
`guestQr`, `onlinePayments`, `growth`, `aggregators`, `mobileApps` and `hostedOps` unless they are re-enabled
explicitly. Those switches exist because a desktop serves only `127.0.0.1` and has no public address: phones, guests and
webhooks cannot reach it. **They are technical, not licensing, gates.** V6 will not remove them blindly. Each one
becomes available on the desktop once Desktop Cloud Mode gives the desktop a public counterpart (Stage 11), which is
the reason it is off.

**What this register leaves out.** For brevity it omits the per-row file lists, test names and routes. Those are in
the truth matrix and in `feature-availability.md`, which cite the routes, services and specs for every row. This
register adds the V6 status, the gap and the owning stage.

---

## A. Restaurant operations

| Feature | Status | Evidence | V6 gap / work | Stage |
|---|---|---|---|---|
| Dashboard, outlet switch | Working (2026-11-12) | `dashboard.spec` | Re-verify; make sure figures use the agreed business day (see D-1 below) | 14 |
| POS order create / rounds / modifiers / order types (dine-in, takeaway, delivery) | Working (2026-11-12) | `pos.spec`, FLOW-001 | Show the token on the POS | 4 |
| Order cancel with reason | Working | FLOW-002 | Token retired on cancel (test) | 4 |
| Duplicate-tap / lost-response protection | Working | POS-002/003, PAYMENT-004a/b | — | — |
| **Customer order token** | **VERIFIED** (L2 SQLite, L3 PostgreSQL, L4 browser; V6 increment 2, 2026-11-13) | `ORDER_TOKEN_NUMBERING_SPECIFICATION.md`; `order-token` tests; TOKEN-001 | Notifications and desktop offline issuing are not part of increment 2 (Cloud Mode, 11) | 4 |
| KOT per station; KDS lifecycle | Working | POS-001, `kitchen-integration.spec` | — | — |
| **Per-restaurant KOT numbering on PostgreSQL (ACC-D3)** | **VERIFIED** (L2, L3; increments 2 + 3) | `counters.ts`; `order-token`, `kot-concurrency` | Done: per outlet, 20/20 concurrent round-sends and 50/50 placements on PostgreSQL; KOT gaps possible on rollback (PostgreSQL, by design) | 4 |
| **KOT printing intelligence & readability (3b)**: grouping of identical preparations, round marking, VOID print, 58/80 mm layout | **VERIFIED L2 + L3** (2026-11-14; KOT-D1..D5 fixed; KOT-D6 handed to 3c) | `KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md`, `tests/integrations/kot-print.test.ts` (24), `tests/db/kot-print.test.ts` (13) | Physical print needs hardware (L7) | 4 / 13 |
| **Printer-aware print architecture, 58 mm and 80 mm (3c)** | **NOT STARTED** (approved 2026-11-13). Today: `Printer.width` / `paperWidthMm` exist and `escpos.ts` / `html.ts` take the width, but layouts are hard-coded per document | `KOT_PRINTING_INTELLIGENCE_SPECIFICATION.md` §8 | Implement after 3b; template editor (8) builds on it; physical sign-off B-20 | 4 / 6 / 13 |
| Move table, merge, split bill, held bills | Working | `floor-ops.spec`, `split-billing.spec` | — | — |
| Floors and tables: create / edit on screen | Working | `setup-screens.spec` SETUP-001 (V6 inc 11) | — | 8 |
| Reservations: book, confirm, check-in, change, seat, complete, late, cancel, walk-in | Working | RES-001..004 | — | — |
| Reservation no-show | Working | `reservation-noshow.spec` RES-005 (V6 inc 11) | — | 8 |
| Waitlist "table ready" message | Working (mock message) | FLOOR-003 | Real message needs a provider | 12 |
| Search (Ctrl+K) | Working | `search.spec` | Search by token | 4 |
| Captain / Manager phone apps | Working (hosted) / Disabled (desktop) | `staff-mobile.spec` | Desktop: through Cloud Mode | 11 |
| Guest QR ordering and order tracking | Working (hosted) / Disabled (desktop) | `storefront`, `qr-transaction`, `common-qr` | Token on tracking; desktop through Cloud Mode | 4, 11 |
| Daily opening / closing workflow | Working (money-desk close) | G3-MD-001 | Re-verify on a single business-day definition | 5 |

## B. Menu

| Feature | Status | Evidence | V6 gap / work | Stage |
|---|---|---|---|---|
| Menu items, outlet price, sold-out | Working | MENU-001 | — | — |
| Categories create / edit | Working | `setup-screens.spec` SETUP-002 (V6 inc 11) | — | 14 |
| Modifier groups (rules enforced) | Working | `modifiers.spec`; creating a group on screen `modifier-groups.spec` MOD-SCREEN-001 (V6 inc 11) | — | 14 |
| Recipes, versions, approval, costing | Working | RECIPE-001 | — | — |
| Tax configuration per item | Working (in item create / invoice) | FIN-P4-002 | — | — |
| Discounts; staff discount limits | Working | FLOW-001; limits `discount-limits.spec` DISC-LIMIT-001 (V6 inc 11) | — | 5 |
| Menu engineering | Working | G4-ME-001 | — | — |
| Dish prep times | Working | `prep-times.spec` PREP-001: a ticket taken through the KDS lifecycle appears with the server's numbers (V6 inc 11) | — | 14 |
| Upselling strip | Working | `upsell.spec` UPSELL-001: the strip shows the server's suggestions; a tap adds the dish (V6 inc 11) | — | 14 |
| Menu scheduling (dayparts) | Not implemented | No model | V6 decision: build or defer (open, see D-3) | 1 |

## C. Inventory

| Feature | Status | Evidence | V6 gap / work | Stage |
|---|---|---|---|---|
| Opening stock, reasoned adjustment | Working | INV-P3-001 | — | — |
| Goods receipt to ledger | Working | PROC-001 | — | — |
| Recipe consumption on sale, exactly once | Working | FLOW-001, PAYMENT-004b, SPLIT-002 | Document *when* consumption occurs (at settlement, `payment.settleOrderTx`) and how a cancellation after payment reverses it | 7, 15 |
| Wastage | Working | INV-001 | — | — |
| Batches / expiry | Working | EXPIRY-001 | — | — |
| Stock matrix, labels | Working | G4-MX/LB | — | — |
| Dish production worksheet | Working | G3-KP-001 | — | — |
| Stock counts | Working (2026-11-13) | COUNT-001 | — | — |
| Transfers | Working (2026-11-13) | TRANSFER-001 | — | — |
| Issues to departments | Working (2026-11-13) | ISSUE-001 | — | — |
| Sub-recipe production batches | Working | `production-batches.spec` PROD-BATCH-001: plan, start, complete on screen; stock in and out checked (V6 inc 11) | — | 7 |
| Variance and leakage | Working | `variance.spec` VARIANCE-001: wasted stock as variance and leakage, totals equal the server (V6 inc 11) | — | 7 |
| Ledger (append-only) | Working (read) | DB triggers | — | — |
| Reorder rules / suggestions | Working | `reorder-routes`; `reorder-alerts.spec` REORDER-002 (V6 inc 11) | — | 7 |
| Low-stock alerts | Working (on screen); scheduled run hosted depends on B-14 | `reorder-alerts.spec` REORDER-001 (V6 inc 11) | Job wake source (B-14) | 7, 12 |
| Stock valuation | Working (matrix / P&L) | G4-MX-001 | — | — |
| **Demand forecasting, explanations, accuracy, draft indents** | **Not implemented** | Reorder uses fixed points and recent usage, and is *not* labelled as forecasting | Build (spec §15) | 7 |

## D. Procurement

| Feature | Status | Evidence | V6 gap / work | Stage |
|---|---|---|---|---|
| Vendors, supplier price lists, price history | Working | G4-SP-001 | — | — |
| RFQ, quotes, comparison, award, PO | Working (2026-11-13) | RFQ-001 | — | — |
| Indents | Working | `indent-workflow.spec` INDENT-001/002 (V6 inc 11) | — | 7 |
| PO, partial goods receipt | Working | PROC-001 | — | — |
| Vendor bills (no double billing) | Working | PROC-P3-001 | — | — |
| Approval rules by amount | Working | `purchasing-rules.spec` | — | — |
| Vendor payments, dues, aging, statement | Working (payments, dues, aging on screen); statement API-only by design | `vendor-payments.spec` VENDOR-PAY-001/002 (V6 inc 11); `finance-routes` | — | 7 |
| Purchase returns / discrepancy notes | To be checked against the code at Stage 7 (damage on goods receipt is kept out of stock: TRANSFER-001) | — | Confirm or build | 7 |

## E. Customers and growth

| Feature | Status | Evidence | V6 gap / work | Stage |
|---|---|---|---|---|
| Customers, history, loyalty points on a paid order | Working | CRM-001 | — | — |
| Segments | Working | `segments.spec` SEGMENT-001 (V6 inc 11) | — | 9 |
| Loyalty tiers, rewards, redemption, expiry | Working (hosted, with the mock messaging provider) / Disabled (desktop) | `growth.spec` | Reversal on refund (verify); desktop through Cloud Mode | 9, 11 |
| Referrals | Working (hosted) / Disabled (desktop) | `growth.spec` | Abuse rules and reversal (verify) | 9 |
| Coupons | Working (hosted) / Disabled (desktop) | `growth.spec` | Refund reversal, stacking policy (verify) | 9 |
| Feedback | Working (hosted) / Disabled (desktop) | `growth.spec` | — | 9 |
| Campaigns, consent, unsubscribe | Working (hosted, **mock** provider) / Disabled (desktop) | `growth.spec` | Real sending needs a provider (External) | 9, 12 |
| Customer messaging SMS / WhatsApp / e-mail | External (Twilio and Resend adapters, contract-tested only) | `resend-email`, `phase7-units` | Live provider (B-12) | 12 |

The previous report said "coupons and feedback implemented but disabled". **That was edition-specific:** both are
served and browser-tested on hosted, and are off only in the desktop edition.

## F. Finance and billing

| Feature | Status | Evidence | V6 gap / work | Stage |
|---|---|---|---|---|
| Payments: cash / change / partial / mixed | Working | `payment.spec` | — | — |
| Split billing (equal, by item, custom shares) | Working | SPLIT-001..003 | Re-verify allocation of tax and discount, and rounding | 5 |
| Overpayment / duplicate payment prevention | Working | PAYMENT-004, `idempotency-refunds` | Concurrent-cashier test on PostgreSQL | 5 |
| Refunds (partial, over-refund refused, step-up) | Working (2026-11-13) | REFUND-001 | Provider-confirmed refunds (gateway) | 5, 10 |
| Bill / receipt print, GST invoice, reprint as issued | Working (ACC-D1/D2 fixed in `41fc796`, not deployed) | BILL-ACC-01..03 | — | — |
| **Bill and receipt template editor (58 mm / 80 mm / A4)** | **Not implemented** | Fixed layout in `escpos.ts` | Build (spec §8) | 6 |
| Money desk, cash drawer sessions, petty cash | Working (2026-11-13) | G3-MD-001, DRAWER-001, PETTY-001 | Physical drawer (External, hardware) | 13 |
| Expenses, P&L, tax summary | Working | FIN-001, FIN-P4-001/002 | — | — |
| Daily and vendor reconciliation | Working | `reconciliation.spec` RECON-001 (completed day read-only, matches the server; a day without one says so), RECON-002 (vendor run flags an unallocated payment) (V6 inc 11). A draft with a difference is not drivable on the seed; `finance.test`, `group3-routes` cover it | — | 5 |
| Gateway / POS / aggregator reconciliation | Partial | Needs provider files | Complete with provider data | 10 |
| Aggregator payouts (settlement files) | Working (hosted) / Disabled (desktop) | `aggregator-payouts.spec` AGG-PAY-001: bad line refused, import, check against orders (V6 inc 11); `aggregator-finance` | Real platform statement formats (pilot) | 10 |
| Department costing, dish profitability | Working | `department-costing.spec` DEPT-COST-001 (V6 inc 11); dish profitability `costing.spec` G4-ME-001; department stock values G4-MX-001/002 | — | 14 |
| **Cashier least privilege (B-11)** | **Defect** (Cashier has `finance.view`) | `rbac.ts` | Split permissions | 3 |

## G. People and administration

| Feature | Status | Evidence | V6 gap / work | Stage |
|---|---|---|---|---|
| Staff add, one-time setup link, deactivate (sessions end) | Working | PWD-001/002, ADMIN-001 | — | — |
| Invitation by e-mail | External (no provider configured) | — | Provider | 12 |
| Roles, outlet isolation, step-up | Working | `rbac.spec`, `reauth.spec` | B-11 | 3 |
| **Authentication security acceptance (6b, redefined 2026-11-16)** | **IN QUALIFICATION**. Better Auth evaluated and rejected (Owner decision 2026-11-16, `BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`); the existing architecture is qualified against the acceptance matrix (`docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md`). Existing: own sessions (opaque token, SHA-256 hash stored, 7-day TTL, 15-min idle), scrypt passwords with legacy bcrypt verified and rehashed on sign-in (AUTH-06; was bcryptjs), staff PIN terminal sessions, step-up re-auth, recovery codes / Owner recovery key, device bearer tokens for Cloud Mode | Plan row 6b | Assessment documents → Owner approval → implementation; desktop part with Cloud Mode (11) | 3 / 11 |
| Roster | Working, **with intermittent hydration error ACC-D4 on PostgreSQL** | STAFFOPS-001 | Find the root cause | 8 |
| Attendance, leave, tasks, checklists | Working (2026-11-13) | ATT/LEAVE/TASK-001, STAFFOPS-002 | — | — |
| Terminals (enrol, revoke); till PIN | Working | `terminals.spec` TERM-001 (V6 inc 11) | — | 8 |
| Organization settings | Working | REAUTH-001 | — | — |
| Outlets, departments | Working | `outlet-settings.spec` OUTLET-001, `departments.spec` DEPT-001 (V6 inc 11) | — | 4 |
| Purchasing rules | Working | — | — | — |
| Audit log | Working (read); append-only by trigger | — | — | — |
| Owner recovery codes | Working | `owner-recovery.spec` OWNREC-001/002 (V6 inc 6/11); `owner-recovery.test` | — | 3 |
| Support-authorized Owner recovery | Working (desktop) / Unverified (hosted) | Desktop E2E 3/3 | B-05 key custody (Owner) | 3 |
| Forgot password by e-mail | External (no provider) | PWD-005 | Provider | 12 |
| First hosted Owner | Partial: command verified; not run in production | B-01 | Owner action | 3 |
| Setup wizard | Working (desktop E2E, `starter.spec`) | IMPORT-001 | Hosted first-run screen to be re-checked | 3 |

## H. Insights

| Feature | Status | Evidence | V6 gap / work | Stage |
|---|---|---|---|---|
| Analytics, estimated P&L | Working | `analytics.spec` | — | — |
| Reports and CSV | Working | REPORT-001 | Token column | 4 |
| Background exports | Working locally; **Partial on hosted** (temp disk, B-15) | SEC-EXP-001 | Durable storage | 12 |
| Anomalies, notifications | Working | `anomalies.spec` ANOMALY-001/002 (V6 inc 11). Observed: the price-spike message names vendor and material by id (OBS-V6-02) | Readable names in anomaly messages | 14 |
| Customer retention / campaign analytics | Partial: no dedicated retention or campaign-analytics screen exists. Campaign outcome (sent / waiting / skipped) is on the campaign page | Campaign outcome `growth.spec` GROWTH-004 (status Sent on screen, counts via API); segments `segments.spec` SEGMENT-001 | Decide whether a retention screen is in scope (product) | 9 |

## I. Platform, integrations, infrastructure

| Feature | Status | Evidence | V6 gap / work | Stage |
|---|---|---|---|---|
| Cloud multi-device browser access | Working | `multi-device.spec` (PostgreSQL too) | — | — |
| Independent sessions | Working | `multi-device.test` | — | — |
| CSRF / origin checks, rate limits | Implemented (`server/api/router.ts`, `rateLimit*.ts`) | auth suites | Re-verify in the security plan | 3 |
| Tenant isolation | Working (app layer; **no RLS**, see security plan SEC-V6-01) | `org-isolation`, `webhook-tenant`, RBAC-004 | Decide on RLS as defence in depth | 2 |
| Background jobs | Partial: the in-process worker and once-per-day `JobRun` claims exist; hosted runs them **only while the app is awake** (B-14) | worker tests | Wake source (Vercel / Antideploy cron to `/api/cron`) | 12 |
| Desktop backup / restore | Working (desktop E2E) | — | — | — |
| Hosted DB backup / restore | Not implemented by RESTORA; provider's job; never rehearsed (B-02) | — | Runbook plus rehearsal (Owner access) | 12 |
| Printers (Windows driver, retries, spooling) | Working (simulated / driver); physical External | Desktop E2E | Hardware session (B-20) | 13 |
| SBI UPI | External (adapter plus bank emulator; no bank access) | Acceptance with the emulator | Bank access | 10 |
| Razorpay | Disabled (refused for new checkouts; legacy refunds only). Increment 15 (re-enablement) explicitly excluded by the Owner | `payment/index.ts`, `webhooks.ts` | Deferred (inc 15 excluded) | 10 |
| Zomato / Swiggy | **Mock** | `integrations/aggregator/index.ts` (mock only, HMAC-verified) | Real adapters need partner API access | 10 |
| Petpooja, Tally, Zoho, Google Sheets | External (adapters, never run live); Tally file export Working | INT-002 | — | 10 |
| Cloud sync (desktop to hosted) | Partial + Disabled: a mirror of **online orders only**, with 3 actions back, and conflict marking for those | `tests/sync/*`, `sync/runner.ts` | Generalise (Stage 11) | 11 |
| Desktop Cloud Mode | Working (unpacked build): thin client of the hosted app, nothing stored locally, offline page reconnects | `desktop/e2e/cloud.spec.ts` CLOUD-01..04 (V6 inc 16) | Clean-VM install and signed installer (External) | 11 |
| Full offline sync and conflict policy | Not implemented: Sync V2 BLOCKED on per-device invoice / KOT numbering (Owner + tax reviewer) | — | Build once numbering is decided | 11 |
| Desktop-to-hosted migration | Not implemented | — | Build | 11 |
| Unknown-id detail pages (B-17) | Fixed: every detail route shows Not found; unknown and foreign ids answer alike | `not-found.spec` NOTFOUND-001/002 (V6 inc 12) | — | 14 |
| Monitoring / error tracking | Implemented (`server/observability`, readiness) | — | Review in Stage 12 | 12 |

## Reconciliation of the previously reported table (prompt §4.3)

| Feature | Reported | Found | V6 action |
|---|---|---|---|
| Cloud multi-device access | Working | Working | Preserve |
| Desktop-to-cloud sync | Not implemented | Partial (an online-order mirror only) | Build general sync (11) |
| Full offline sync | Not implemented | Not implemented | Build (11) |
| Zomato / Swiggy | Mock | Mock | Real adapters; live is External (10) |
| Aggregator reconciliation | Partial | Partial (settlement-file import tested; provider data missing) | Complete (10) |
| Campaigns | Unverified | Working on hosted with the mock provider; real sending External | Provider (12) |
| Loyalty | Partial | Working (points, tiers on hosted); desktop Disabled | Verify reversal (9) |
| Referrals | Disabled / not ready | Working on hosted; Disabled on desktop | Abuse and reversal checks (9) |
| Coupons | Implemented but disabled | Working on hosted; Disabled on desktop only | (9), desktop through Cloud Mode (11) |
| Customer feedback | Implemented but disabled | Same as coupons | Same |
| SBI UPI | Not implemented | Adapter plus emulator exist; External (bank) | (10) |
| Razorpay | Disabled | Disabled for new checkouts | Decision D-2 (10) |
| Stock-demand forecasting | Not implemented | Not implemented | Build (7) |
| E-mail notifications | No production provider | Resend adapter; no credentials | Provider (12) |
| Scheduled jobs | Partial | Partial (awake-only on hosted) | (12) |
| Durable exports | Not implemented | Partial: works locally; on hosted written to temp | Storage abstraction (12) |
| Order token numbering | Verified (SQLite) | Verified (PostgreSQL) | Done (4); desktop offline issuing with Cloud Mode (11) |
| Manual bill-template editor | Not implemented | Not implemented | Build (6) |
| Desktop Cloud Mode | Not implemented | Not implemented | Build (11) |

## Open product decisions

These do not block Stage 2 or Stage 3. Each has a recommended default, which applies unless the Owner says otherwise.

- **D-1 Business day.** The finance, report and day-lock day runs midnight to midnight in outlet time
  (`domain/time.ts`, `services/businessDay.ts`). The uncommitted token work adds `Outlet.businessDayStartsAt`
  (default 04:00) for tokens only. Two definitions of "the day" would make a 01:30 sale belong to different days in
  the token series and in the daily report.
  - *Recommendation:* keep one field, `Outlet.businessDayStartsAt`, and use it for both.
  - Ship it with the default **00:00** so that finance and report boundaries are unchanged for existing data.
  - A restaurant that wants a 04:00 day sets it once. That changes the token boundary and, from that date forward,
    the report boundary, and the change is audited.
  - This needs a migration default change from '04:00' to '00:00' in the uncommitted migration (not yet applied
    anywhere) and a Stage 2 task to route `businessDay.ts` through it.
- **D-2 Razorpay.** Either re-enable it for new checkouts after a sandbox run, or keep it off and rely on SBI UPI.
  *Recommendation:* re-enable it behind a sandbox-verified connection. The adapter and webhooks exist.
- **D-3 Menu scheduling (dayparts).** It is in the module list of the prompt but in no earlier specification.
  *Recommendation:* defer to V6.1 unless the Owner needs it for launch.
