# RESTORA feature truth matrix

> Updated 2026-11-13 after Phase 1 increment 1 (commits `8f629ef`, `45f1cc9`, `7f1f758`): the ten prioritised UNVERIFIED
> capabilities were driven end to end in a real browser and are now WORKING; three defects found on the way were fixed.
> Evidence per row; the full list of new specs is in `PHASE1_TEST_EVIDENCE.md`.

Audit date 2026-11-13, code `872fefe` (the commit the hosted application runs). Audit only.

## How a feature earned its class

A page that opens, an API that answers 200, a table that exists or a passing unit test did **not** make a feature
WORKING. The bar:

| Class | Bar used here |
|---|---|
| **WORKING** | The user workflow was driven end to end through the real screens in a real browser against the production build, and its effect was read back from the server. Evidence: a named browser test that **passed on this commit on 2026-11-12** (148/148 hosted, 15/15 desktop), and the screen loaded without a failed API call in the 2026-11-13 crawl. |
| **UNVERIFIED** | Built: screen, API, service, tables, authorization and automated service / API tests exist and pass, and the screen loads with data in the crawl. But **nobody and nothing has driven the whole workflow through the screen**. It may well work; that has not been shown. (This class is added to the six requested ones because calling these WORKING would be a guess and calling them PARTIAL would be an accusation.) |
| **PARTIAL** | Something real works; a named part is missing or depends on something not in place. |
| **UI ONLY** | The interface and plumbing exist, but there is no real backend behind it (a mock stands in). |
| **DISABLED** | Implemented and tested, deliberately not served in one edition. |
| **NOT IMPLEMENTED** | No working implementation. |
| **BROKEN** | Fails in use. |

"Hosted" = the web edition (PostgreSQL). "Desktop" = the installed Windows app (SQLite). Desktop release qualification
is still NO-GO, so "desktop: yes" means "in the desktop build", not "released".

## Counts

| Class (primary) | 2026-11-13 audit | After Phase 1 increment 1 |
|---|---|---|
| WORKING | 55 | 65 |
| UNVERIFIED | 27 | 17 |
| PARTIAL | 8 | 8 |
| UI ONLY | 1 | 1 |
| DISABLED | 1 | 1 |
| NOT IMPLEMENTED | 5 | 5 |
| BROKEN | 0 | 0 |
| **Total** | **97** | **97** |

Counted by script from the rows below (one row = one capability; the deferred multi-outlet row is excluded). A row with
two states is counted by its first: 17 rows carry a qualifier, for example "WORKING (hosted) / DISABLED (desktop)"
(4 rows) or "WORKING (discount) / UNVERIFIED (limits)". The DISABLED count is Razorpay; the features switched off
only in the desktop edition are counted as WORKING here because they work on hosted (list at the end).


No feature was found BROKEN. The honest weak spot was the 27 UNVERIFIED rows (plus the UNVERIFIED halves of
mixed rows): over a quarter of the product has never been walked through on screen by a test or a recorded manual pass.

## Account, access, sessions

| Capability | Class | Evidence / what is missing | Files |
|---|---|---|---|
| Sign in, sign out, session expiry, safe return address | WORKING | `login.spec` LOGIN-001..005, `session.spec` SESSION-001..004 | `src/server/auth/login.ts`, `session.ts` |
| Several devices on one account | WORKING | `multi-device.spec` DEV-001..005; PostgreSQL too | `session.ts` |
| Roles, outlet isolation, step-up password confirmation | WORKING | `rbac.spec`, `reauth.spec`; route sweep 69 tests | `src/server/auth/rbac.ts`, `reauth.ts` |
| Add staff, one-time setup link, set password on another device | WORKING | `password-lifecycle.spec` PWD-001/002, DEV-002 | `services/staff.ts`, `staffInvite.ts` |
| Deactivate staff (all sessions end) | WORKING | `rbac.spec` ADMIN-001, DEV-005 | `services/staff.ts` |
| Change password; reset link issued by the Owner | WORKING | PWD-003/004 | `auth/account.ts` |
| Invitation by e-mail | PARTIAL | Works with a connected provider (mock in tests). **No provider is configured anywhere**; the screen says so and gives the link. | `staffInvite.ts` |
| Forgot password by e-mail | PARTIAL | Same dependency; the page says truthfully that e-mail is not set up (PWD-005). | `auth/passwordTokens.ts` |
| Owner recovery codes (generate, redeem) | UNVERIFIED | Service and API tested (`tests/auth/owner-recovery.test.ts`); desktop wizard shows them (desktop E2E). Redeeming a code through `/recover` has only a refusal case in a browser. | `auth/recoveryCodes.ts` |
| Support-authorized Owner recovery | WORKING on desktop; UNVERIFIED on hosted | Desktop E2E 3/3. On hosted: API-tested on PostgreSQL, deployed, never used. **Depends on the support private key being held offline** (not checked). | `auth/assistedRecovery.ts` |
| Till PIN sign-in on enrolled terminals | UNVERIFIED | `tests/auth/staff-pin.test.ts`; no browser workflow test | `auth/staffPin.ts`, `backoffice/terminals.tsx` |
| First Owner of the hosted restaurant | PARTIAL | The bootstrap command is verified on PostgreSQL (2026-11-12). **It has not been run in production: nobody can sign in to the hosted restaurant yet.** | `scripts/bootstrap-owner.ts` |
| Restaurant setup wizard (menu, recipes, opening stock, finish) | WORKING | Desktop E2E first run, `starter.spec`; `IMPORT-001` | `backoffice/setup.tsx`, `services/setup.ts` |

## Operations

| Capability | Class | Evidence / what is missing | Files |
|---|---|---|---|
| Dashboard, outlet switch | WORKING | `dashboard.spec` | `features/dashboard` |
| POS: order, rounds, modifiers, customer, order types | WORKING | `pos.spec` (10), `modifiers.spec`, `order-lifecycle.spec` FLOW-001 | `features/pos`, `services/orders.ts` |
| POS: discount, staff discount limits | WORKING (discount) / UNVERIFIED (limits) | FLOW-001; limits: `tests/api/discount-policy-routes.test.ts` only | `services/orderDiscountPolicy.ts` |
| POS: cancel an order with a reason | WORKING | FLOW-002 | `services/orders.ts` |
| Duplicate-tap and lost-response protection | WORKING | POS-002, POS-003, PAYMENT-004a/b | `services/idempotency.ts` |
| KOT per station, KDS lifecycle | WORKING | POS-001, FLOW-001, `kitchen-integration.spec` | `services/kot.ts`, `backoffice/kitchen.tsx` |
| Move table, merge, split bill, held bills | WORKING | `floor-ops.spec`, `split-billing.spec` | `services/orderOps.ts` |
| Payments: cash with change, exact, partial, mixed | WORKING | `payment.spec` (6) | `services/payment.ts` |
| Bill and receipt printing (browser), GST invoice | WORKING | `bill-print.spec`, `finance.spec` FIN-P4-002 | `features/billing`, `services/invoicing.ts` |
| Refunds | WORKING | `e2e/cash-and-refunds.spec.ts` REFUND-001 (2026-11-13): part refund through the dialog with password confirmation, listed with reason and refunder, idempotent retry, over-refund refused (422), the rest refunded, no further refund offered; a cashier has no refund action and the API refuses. | `services/payment.ts`, `backoffice/finance.tsx` |
| Reservations: book, confirm, check in, change, seat, complete, late, cancel, walk-in | WORKING | `reservations.spec` RES-002..004, `guests.spec` RES-001 | `services/reservations.ts` |
| Reservations: mark no-show | UNVERIFIED | Button and service exist; no browser test marks one | `backoffice/reservations.tsx` |
| Waitlist and "table ready" message | WORKING (mock message) | FLOOR-003 | `services/waitlistNotify.ts` |
| Floors and tables: create / edit / deactivate | UNVERIFIED | Screen loads; tables are used by every POS test, but creating and editing them on screen is not tested | `backoffice/tables.tsx` |
| Search (Ctrl+K) | WORKING | `search.spec` | `services/search.ts` |
| Captain and Manager phone apps | WORKING (hosted) / DISABLED (desktop) | `staff-mobile.spec` (5) | `features/mobile` |
| Guest QR ordering, order tracking | WORKING (hosted) / DISABLED (desktop) | `storefront.spec`, `qr-transaction.spec`, `common-qr.spec` | `features/guest`, `services/guestOrdering.ts` |

## Menu and recipes

| Capability | Class | Evidence / what is missing |
|---|---|---|
| Menu items, outlet price override, sold-out | WORKING | `catalog.spec` MENU-001 |
| Categories: create / edit | UNVERIFIED | Screen loads; no browser test creates one |
| Modifier groups: rules enforced | WORKING | `modifiers.spec`; creating a group on screen is not tested |
| Recipes: draft, cost, approve | WORKING | `catalog.spec` RECIPE-001 |
| Menu engineering | WORKING | `costing.spec` G4-ME-001 |
| Upselling strip at the POS | UNVERIFIED | Service and component tests only |

## Inventory

| Capability | Class | Evidence / what is missing |
|---|---|---|
| Opening stock, reasoned adjustment | WORKING | `inventory-procurement.spec` INV-P3-001 |
| Goods receipt puts stock on the ledger | WORKING | `backoffice-ops.spec` PROC-001 |
| Sale consumes stock through the recipe, once | WORKING | FLOW-001, PAYMENT-004b, SPLIT-002 |
| Wastage | WORKING | INV-001 |
| Batches, expiry | WORKING | `expiry-import.spec` EXPIRY-001 |
| Stock matrix, stock labels | WORKING | `costing.spec` G4-MX-001/002, G4-LB-001 |
| Dish production worksheet | WORKING | `money-desk.spec` G3-KP-001 |
| **Stock count** (count, variance, post) | WORKING | `e2e/stock-movements.spec.ts` COUNT-001 (2026-11-13): Store keeper counts and submits, cannot approve; Manager approves; one COUNT_ADJUSTMENT of the variance. Fixed on the way: a rejected entry said only "Validation failed". |
| **Transfers** between outlets | WORKING | TRANSFER-001 (2026-11-13): created by an org-wide role (an outlet manager reaches no other outlet, and the dialog says so), dispatched at the source, received only at the destination, damage kept out of stock. Fixed on the way: the other outlet showed as "Outlet #id". |
| **Issues** to departments | WORKING | ISSUE-001 (2026-11-13): Store to Kitchen, one ISSUE row out and one in at the same rate, outlet total unchanged, over-issue refused. |
| Sub-recipe production batches | UNVERIFIED | API tests (`group3-routes`) |
| Variance and leakage | UNVERIFIED | API tests (`group4-routes`); screen loads |
| Ledger screen | WORKING (read) | Loads for 5 roles; append-only enforced by database triggers (`tests/db/append-only.test.ts`) |
| Stock forecasting | NOT IMPLEMENTED | Reorder uses fixed reorder points and recent usage |

## Purchasing

| Capability | Class | Evidence / what is missing |
|---|---|---|
| Purchase order through goods receipt | WORKING | PROC-001 |
| Vendor bill, received quantity never billed twice | WORKING | PROC-P3-001 |
| Approval queue, approval rules by amount | WORKING | `procurement-queue.spec`, `purchasing-rules.spec`, MOB-004 |
| Supplier prices, purchase price history | WORKING | G4-SP-001 |
| **RFQ / quotations** (issue, quote, compare, award, raise PO) | WORKING | `e2e/rfq.spec.ts` RFQ-001 (2026-11-13): two suppliers, lowest landed cost (price + tax + freight) marked, award, one DRAFT PO at the quoted rate, no duplicate PO, cashier refused. |
| Indents (kitchen requests) | UNVERIFIED | Appear in the approval queue test; raising and fulfilling one on screen is not tested |
| Reorder suggestions | UNVERIFIED | `tests/api/reorder-routes.test.ts`; screen loads |
| Vendor payments, dues, aging, statement | UNVERIFIED | `tests/api/finance-routes.test.ts`; screens load |

## Customers and growth

| Capability | Class | Evidence / what is missing |
|---|---|---|
| Customers, history, loyalty points on a paid order | WORKING | `guests.spec` CRM-001, `pos.spec` CUSTOMER |
| Segments | UNVERIFIED | Service tests; screen loads |
| Coupons, tiers, referrals, feedback, campaigns, consent, unsubscribe | WORKING (hosted) / DISABLED (desktop) | `growth.spec` (6), with the **mock** messaging provider |
| Real customer messaging (SMS, WhatsApp, e-mail) | PARTIAL | Twilio and Resend adapters exist; never run against the provider; no credentials |

## People

| Capability | Class | Evidence / what is missing |
|---|---|---|
| Roster | WORKING | `staff-ops.spec` STAFFOPS-001 |
| Checklists | WORKING | STAFFOPS-002 |
| Attendance (check in / out, correction) | WORKING | `e2e/staff-time.spec.ts` ATT-001 (2026-11-13) |
| Leave (request, approve, reject) | WORKING | LEAVE-001 (2026-11-13) |
| Tasks | WORKING | TASK-001 (2026-11-13). Fixed on the way: a task (or checklist) could be given to a Cashier, Captain or Accountant, roles that can never see tasks; now refused on the field. |
| Terminals (enrol, revoke) | UNVERIFIED | Service tests |

## Finance

| Capability | Class | Evidence / what is missing |
|---|---|---|
| Money desk: declare, count, deposit, close, reopen | WORKING | `money-desk.spec` G3-MD-001 |
| Expenses, void with confirmation, P&L | WORKING | FIN-001, FIN-P4-001 |
| Tax summary | WORKING | FIN-P4-002 |
| Payments and refunds list | WORKING (read) | Loads; see Refunds above |
| Petty cash | WORKING | `e2e/cash-and-refunds.spec.ts` PETTY-001 (2026-11-13): top-up, expense, refusal above the balance and of an unexplained adjustment, balance exact, cashier refused. |
| Cash drawer sessions (open, movements, close) | WORKING | DRAWER-001 (2026-11-13): float, oversized pay-out refused, pay-out, pay-in, a cash sale, close short: expected / counted / variance exact, second close refused, kitchen refused. (The physical drawer kick is a separate hardware item.) |
| Daily and vendor reconciliation | UNVERIFIED | API tests; screen loads |
| Gateway / POS / aggregator reconciliation | PARTIAL | Needs provider files or accounts; DISABLED on desktop |
| Aggregator payouts (Zomato / Swiggy settlement files) | UNVERIFIED (hosted) / DISABLED (desktop) | `tests/domain/aggregator-finance.test.ts`; screen only in the page sweep |

## Insights

| Capability | Class | Evidence / what is missing |
|---|---|---|
| Analytics, estimated P&L, refund netting | WORKING | `analytics.spec` |
| Reports and CSV | WORKING | REPORT-001 |
| Background exports | WORKING locally; PARTIAL on hosted | SEC-EXP-001. On the hosted server files go to a temp disk that every deploy erases (`EXPORT_DIR` unset). |
| Dish prep times, department costing | UNVERIFIED | API tests; screens load |
| Anomalies, notifications | UNVERIFIED | API tests; screens load |

## Admin, platform, integrations

| Capability | Class | Evidence / what is missing |
|---|---|---|
| Organization settings | WORKING | `reauth.spec` REAUTH-001 |
| Outlets, departments, purchasing rules | WORKING (rules) / UNVERIFIED (outlets, departments) | `purchasing-rules.spec` |
| Audit log | WORKING (read) | Loads; written by every tested workflow; append-only by trigger |
| Integrations control room, outbox, retries | WORKING with mock providers | `integrations.spec` INT-001..003 |
| Desktop backups and restore | WORKING (desktop) | Desktop E2E "restart" and "restore from backup" |
| Hosted database backups | NOT IMPLEMENTED (by RESTORA) | The screen says the operator backs it up. **No backup or restore procedure for the hosted database has been set up or rehearsed.** |
| Printers: Windows driver printing, retries, spooling | WORKING in the desktop E2E | With a real Windows printer driver in the test; **physical printer and cash drawer acceptance is not signed off** |
| SBI UPI online payments | PARTIAL | Adapter + bank emulator; no bank credentials; never run against the bank |
| Razorpay | DISABLED | Refused for new checkouts (legacy refunds only) |
| Petpooja import, Tally gateway, Zoho Books, Google Sheets | PARTIAL | Real adapters, never run against the provider; no credentials. Tally XML **file** export works without one (INT-002). |
| **Zomato / Swiggy live orders** | UI ONLY | Connection screen, webhook entry, outbox and a **mock provider only**. No partner API is ever called. |
| Cloud sync (link a desktop to hosted) | PARTIAL + DISABLED | Mirrors **online orders only**; switched off in installed desktops. Not general synchronization. |
| Desktop online mode (desktop on the hosted restaurant) | NOT IMPLEMENTED | Designed: `docs/cloud-sync-status.md` |
| Offline synchronization | NOT IMPLEMENTED | Design outline only |
| Migration of a desktop restaurant to hosted | NOT IMPLEMENTED | Described only |
| Multi-outlet portfolio / franchise | (deferred, out of scope) | Not counted |

## What is switched off in the desktop edition

Captain app, Manager app, guest QR ordering and tracking, coupons, campaigns, loyalty tiers and referrals, feedback,
aggregator payouts, cloud sync. All are served on hosted. On a desktop their sidebar entries are hidden and their
addresses answer 404 (`docs/archived-features.md`).
