# RESTORA workflow audit

> **Update 2026-11-13 (Phase 1 increment 1).** Now browser-verified: stock count, transfers and issues (H), RFQ (I),
> refunds (G), cash drawer and petty cash (K), attendance / leave / tasks (B and staff operations). Evidence and the three
> defects fixed: `PHASE1_TEST_EVIDENCE.md`. The gaps marked **G** below for those steps are closed; the rest stand.

Audit date 2026-11-13, code `872fefe`. Each workflow is traced from the screen to the database. "Browser-verified"
means a named browser test drove it through the real screens against the production build and passed on this commit on
2026-11-12; anything else is said to be service / API-tested only, or not tested. Paths are under `src/`; `svc/` is
`server/services/`.

Legend for gaps: **G** = a step of the workflow nobody has driven on screen, **D** = a defect or missing behaviour,
**C** = depends on configuration that is not in place.

## A. Owner setup, sign-in, sessions, recovery

| | |
|---|---|
| Actions | Create the restaurant and Owner once; sign in; work from several devices; change password; recover a lost password. |
| Outcome | One organization, one Owner; each sign-in its own session; recovery replaces the password, ends every session, audits it. |
| API | `/api/auth/login`, `logout`, `me`, `reauth`, `password/change`, `password/reset`, `recovery/*`, `recovery/assisted/*`; desktop setup over IPC; hosted setup by `scripts/bootstrap-owner.ts`. |
| Database | `Organization`, `Outlet`, `User`, `Membership`, `Session` (token hash only), `PasswordToken`, `RecoveryCode`, `OwnerRecoveryRequest`, `AuditLog`. |
| Authorization | None before sign-in; rate limits per account and per address; step-up for security settings. |
| Failure cases covered | Wrong password, unknown account (same answer), expired / idle session, replayed cookie, off-site return address, weak password, reused or expired link, replayed or wrongly signed recovery authorization, two simultaneous recoveries. |
| Evidence | Browser: `login.spec`, `session.spec`, `multi-device.spec`, `password-lifecycle.spec`; desktop: `desktop.spec` first run, `recovery.spec`. Service: `tests/auth/*` on SQLite and PostgreSQL. |

Gaps:
- **C** The hosted Owner does not exist. Until `bootstrap:owner` is run against production nobody can sign in there.
- **C** No e-mail provider: "forgot password" by e-mail is unavailable (the page says so); recovery is by code or by support.
- **G** Redeeming a recovery code on `/recover` succeeds only in service tests; the browser tests cover the refusal.
- **C** Support-authorized recovery needs the support private key held offline; custody was not verified.

## B. Staff: invite, password setup, roles, sign-in, deactivation

| | |
|---|---|
| Actions | People > Staff > Add staff (name, email, role, outlet) > confirm own password > copy the one-time link > the person sets a password on their own device > signs in. Later: change roles, issue or cancel a link, deactivate. |
| Outcome | The person lands in the Owner's organization with exactly the granted role; deactivation ends every session at once. |
| API | `POST /api/staff`, `GET /api/staff/invite-options`, `POST /api/staff/users/:id/{password-link,invite,active}`, `POST/DELETE /api/staff/memberships`, `/api/auth/password/reset`. |
| Database | `User`, `Membership`, `PasswordToken` (hash only, single use, 72 h), `AuditLog`, `IntegrationDelivery` (invitation outcome, never the link). |
| Authorization | `staff.manage` or `role.manage`, plus a fresh password confirmation; nobody grants above their own level; outlet roles create no accounts. |
| Evidence | Browser: PWD-001..004, DEV-002, DEV-005, ADMIN-001, MOB-002b. Service: `tests/domain/staff-invite.test.ts`, `tests/auth/password-lifecycle.test.ts`. |

Gaps:
- **C** Invitation e-mail unavailable until a provider is connected; handled truthfully on screen.
- **C** Production `PUBLIC_BASE_URL` value not confirmed (the name is set; the API does not return values).
- **G** Changing a person's roles through the Access dialog is service-tested, not browser-tested.

## C. Menu, categories, modifiers, pricing, recipes

| | |
|---|---|
| Actions | Create categories, items and variants; attach modifier groups; set an outlet price; mark sold out; write a recipe, cost it, approve it. |
| Outcome | The POS sells the item at the server's price with valid modifiers; an approved recipe drives plate cost and stock consumption. |
| API | `/api/menu/*`, `/api/recipes/*`. |
| Database | `MenuCategory`, `MenuItem`, variants, modifier groups and options, outlet overrides, `Recipe`, `RecipeVersion`, lines; `AuditLog`. |
| Authorization | `menu.view` to read; organization-level menu changes for organization roles; an outlet manager may only 86 an item at their outlet (RBAC-003). |
| Evidence | Browser: MENU-001, RECIPE-001, MOD-001..003. |

Gaps:
- **G** Creating a category and a modifier group on screen is not browser-tested (their rules are).
- **D** `/menu/items/<unknown id>` shows an empty frame instead of "not found" (route audit R-3).

## D. Floors and tables

| | |
|---|---|
| Actions | Create floors and tables, set seats, deactivate; see live status; move, merge, hold. |
| API | `/api/master/tables`, `/api/master/floors`, `/api/orders/:id/{table,merge,transfer}`. |
| Evidence | Browser: FLOOR-001..004 (operations on existing tables), RES-004 (walk-in occupancy). |

Gaps:
- **G** Creating, editing and deactivating a table or floor on screen is not browser-tested.
- Table QR codes are hosted-only (off on desktop).

## E. POS: create, modify, discount, tax, submit, cancel

| | |
|---|---|
| Actions | Choose order type and table, add items and modifiers, attach a customer, apply a discount, send to the kitchen, add a round, cancel with a reason. |
| Outcome | Exactly one order, one set of lines, one KOT per station per round; prices, tax and discount computed by the server. |
| API | `POST /api/orders`, `/:id/items`, `/:id/discount`, `/:id/submit`, `/:id/rounds`, `/:id/cancel` (step-up). |
| Database | `Order`, `OrderItem`, modifiers, `Kot`, `KotItem`, idempotency keys, `AuditLog`. |
| Authorization | `order.create` / `order.modify` / `order.discount`; cancel needs `order.void` and a password confirmation. |
| Failure cases covered | Double tap, lost response and retry, dine-in without a table, a table of another outlet, invalid modifiers, sold-out item. |
| Evidence | Browser: `pos.spec` (10), FLOW-001, FLOW-002, `modifiers.spec`. |

Gaps:
- **G** Staff discount **limits** (cashier 5 %, manager 20 %) are API-tested only, and are off until the Owner enforces them.
- **G** Removing a line after it was sent to the kitchen (void item) is service-tested only.

## F. Kitchen: receipt, preparation, completion

| | |
|---|---|
| Actions | Ticket appears per station; Accept > Start > Ready > Served; late tickets flagged. |
| API | `GET /api/kitchen/kots`, `POST /api/kitchen/kots/:id/status`. |
| Database | `Kot.status` with a fixed transition table; prep-time measurements. |
| Authorization | `kot.view`, `kot.update`; floor staff may only mark a READY ticket SERVED. |
| Evidence | Browser: POS-001, FLOW-001, CK-001, DEV-003, RBAC-002; concurrency: `tests/db/kot-concurrency.test.ts`. |

Gaps: none found in the core path. Station set-up on screen is not browser-tested.

## G. Billing, split billing, payment, refunds

| | |
|---|---|
| Actions | Request the bill, split or merge, take cash / card / UPI (full, partial, mixed), print, refund. |
| Outcome | A payment is recorded once; the order settles when paid in full; stock is consumed once at settlement; the invoice number is gap-free; a refund never exceeds what was paid. |
| API | `/api/payments`, `/:id/verify`, `/:id/refund` (step-up), `/api/orders/:id/{split,merge,bill,invoice}`. |
| Database | `Payment`, `Refund`, `Invoice` and counters, `InventoryLedger` (consumption), `AuditLog`. |
| Failure cases covered | Lost response on create and on verify, paying a settled order, overpaying by card, a share begun before a restart, two concurrent settlements (`tests/db/settlement-concurrency.test.ts`). |
| Evidence | Browser: `payment.spec` (6), `split-billing.spec` (3), `bill-print.spec`, FIN-P4-002. |

Gaps:
- **G** The refund dialog as an operator workflow has no dedicated browser test (one full refund is exercised by ANA-001; partial refund and over-refund refusal are service tests).
- **C** Online payment: only the UPI emulator and the legacy Razorpay adapter exist; no live gateway.

## H. Inventory: receipt, changes, ledger, count, wastage, consumption

| | |
|---|---|
| Actions | Opening stock; receive goods; adjust with a reason; issue to a department; transfer between outlets; count and post the variance; record wastage; sales consume by recipe. |
| Outcome | Every movement is one append-only ledger row at weighted average cost; stock on hand is the sum of the ledger. |
| API | `/api/inventory/{stock,movements,adjustments,issues,transfers,counts,wastage,production}`. |
| Database | `InventoryLedger` (append-only by database trigger), batches, documents and their lines. |
| Evidence | Browser: INV-P3-001, PROC-001, INV-001, EXPIRY-001, FLOW-001 (consumption once). Service: `tests/db/append-only`, `stock-post-concurrency`. |

Gaps (the largest cluster in this audit):
- **G** **Stock count** has never been driven on screen (count, variance, post).
- **G** **Transfers** have never been driven on screen; the transfer detail page has never been opened in a browser.
- **G** **Issues** to departments: the same.
- **G** Sub-recipe production batches and the variance screen: API-tested only.

## I. Reorder, procurement, quotations, purchase orders, goods receipts

| | |
|---|---|
| Actions | See what to reorder; raise an indent or a purchase order; (optionally) ask suppliers for quotes, compare, award; approve by amount; receive goods; enter the vendor bill; pay the vendor. |
| API | `/api/procurement/{reorder,indents,rfqs,purchase-orders,grns,bills,payments,prices,queue}`. |
| Database | `Indent`, `Rfq` and quotes, `PurchaseOrder`, `Grn`, `PurchaseBill`, `VendorPayment`, ledger rows on receipt. |
| Authorization | `purchase.view` / create / approve; approval thresholds from Purchasing rules; two approvers above a limit. |
| Evidence | Browser: PROC-001, PROC-P3-001, PROC-Q-001, PURCH-RULES-001, G4-SP-001, MOB-004. |

Gaps:
- **G** **RFQ / quotations** have never been driven on screen (issue, quote, compare, award, raise the PO); API tests only.
- **G** Reorder suggestions to a purchase order on screen: API-tested only.
- **G** Vendor payment, dues and statement screens: API-tested only.

## J. Reservations, walk-ins, arrivals, rescheduling, no-shows

| | |
|---|---|
| Actions | Book, confirm, check in, change the stay, seat at a table, complete; flag late guests; cancel with a reason; seat a walk-in; waitlist and "table ready". |
| API | `/api/reservations/*`. |
| Evidence | Browser: RES-001..004, FLOOR-003, FLOOR-004. |

Gaps:
- **G** Marking a **no-show** is not browser-tested (the control and service exist).
- **C** Booking confirmations and reminders are messages: with no provider they are recorded, not delivered.

## K. Expenses, cash drawer, reconciliation, reporting

| | |
|---|---|
| Actions | Record and void expenses; open the drawer, record movements, close it; declare and count cash, deposit, close the day, reopen; reconcile; read reports; export. |
| API | `/api/finance/*`, `/api/reports/*`, `/api/exports/*`. |
| Evidence | Browser: FIN-001, FIN-P4-001, G3-MD-001, REPORT-001, SEC-EXP-001, ANA-001/002. Concurrency: `tests/db/day-close-concurrency.test.ts`. |

Gaps:
- **G** Cash drawer **sessions** (open, movements, close) and petty cash: API-tested only.
- **G** The reconciliation screen: API-tested only.
- **D** On the hosted server export files are written to a disk that every deploy erases.

## Cross-cutting findings

| # | Finding | Effect |
|---|---|---|
| W-1 | 27 capabilities are built and API-tested but have never been driven on screen (list in the feature matrix). | They cannot be called usable end to end yet. The risk is concentrated in inventory documents, RFQ, vendor payments, drawer and petty cash, attendance / leave / tasks. |
| W-2 | No recorded **manual** acceptance pass of the hosted edition exists, and none is possible until an Owner exists there. | Everything hosted is verified on synthetic data only. |
| W-3 | Every customer-facing message (receipts, reminders, campaigns, invitations, reset e-mail) depends on a messaging provider; none is connected. | Those steps complete in the system and reach nobody. The screens say so where it matters (invitations, forgot password). |
| W-4 | Background work on the hosted server runs inside the web process, and the host puts the app to sleep when idle. | Time-based jobs (reminders, campaign sends, retries, daily summaries, export runner) only run while someone is using the app. |
