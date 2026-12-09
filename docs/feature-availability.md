# RESTORA feature availability

What is actually available, where, and what it depends on. Reconciled on 2026-11-12 against the code at
`feat/password-recovery` (`0b776af` plus the working tree), the navigation (`src/lib/nav.ts`), the edition
switches (`src/lib/edition.ts`), the API route tables, the adapters in `src/integrations/` and the test suites.
The row-by-row audit against the original proposal (187 rows) remains `docs/master-feature-audit.md`; this file is
the availability view by product area.

## How to read it

**Source history.** Every branch of both GitHub repositories was compared with this branch by commit ancestry:
`snehitdesu/restora` (`main`, `engineering/mega`, `feat/production-hardening`, `fix/windows-release-gates`,
`release/coders-cafe-2026-10-13`, `claude/serene-ramanujan-rmvdss`) and `snehitdesu/aharoas` (`main`; the earlier
name of the same history, reachable, not a 404). All of them are ancestors of this branch except two
documentation / configuration commits on `fix/windows-release-gates` (`4515160`, `26aad68`: RC.5 evidence notes and
a Vercel setting). **No feature exists on another branch that this branch lacks.**

**Deployed.** The hosted application runs commit `c14baac`. This branch is `c14baac` plus one commit (`0b776af`,
password recovery, version 1.0.0-rc.6) plus the uncommitted work of 2026-11-12. So everything below is in the
deployed code **unless the row says "not deployed (rc.6)"**. "Deployed" means the code is in the running build and
is covered by the automated tests named; nothing was exercised against the live deployment or its data.

**Status** (one per row):

| | Meaning |
|---|---|
| **A** | Built and deployed (hosted). |
| **B** | Built, switched off in one edition (says which). |
| **C** | Built; works only with an external provider account, credentials or hardware that is not set up. Tested against a mock, emulator or sandbox, **not** against the live provider. |
| **D** | Built after the deployed commit: not deployed. |
| **E** | Partly built: the row says what is missing. |
| **F** | Deliberately deferred. |
| **G** | Not built. |

**Hosted / Desktop** columns: yes, no, or the switch that turns it off on the desktop (`docs/archived-features.md`).
RESTORA Desktop release qualification remains **NO-GO** pending its own gates; "yes" under Desktop means the
feature is in the desktop edition's build, not that the installer is released.

## Operations

| Feature | Status | Hosted | Desktop | Where | Tests |
|---|---|---|---|---|---|
| Dashboard | A | yes | yes | Operations > Dashboard | `e2e/dashboard.spec.ts` |
| POS (dine-in, takeaway, delivery, split bills, discounts, rounds) | A | yes | yes | Operations > POS | `e2e/pos.spec.ts`, `split-billing`, `order-lifecycle`, `tests/api/order-ops-routes` |
| KOT (one ticket per station) and KDS | A | yes | yes | Operations > Kitchen | `e2e/kitchen-integration.spec.ts`, `tests/db/kot-concurrency` |
| Reservations and waitlist | A | yes | yes | Operations > Reservations | `e2e/reservations.spec.ts`, `tests/api/reservation-routes` |
| Floors and tables | A | yes | yes | Operations > Floors & tables | `e2e/floor-ops.spec.ts`, `tests/api/floor-routes` |
| Table QR codes, guest menu, guest ordering, order tracking | B | yes | off (`guestQr`) | Tables (QR), public `/t` `/o` | `e2e/storefront`, `qr-transaction`, `common-qr` |
| Captain app (phone) | B | yes | off (`mobileApps`) | Operations > Captain (mobile) | `e2e/staff-mobile.spec.ts`, `tests/api/mobile-routes` |
| Manager app (phone) | B | yes | off (`mobileApps`) | Operations > Manager (mobile) | same |

## Menu

| Feature | Status | Hosted | Desktop | Where | Tests |
|---|---|---|---|---|---|
| Menu items, categories, variants, modifiers | A | yes | yes | Menu | `e2e/catalog.spec.ts`, `modifiers.spec.ts` |
| Outlet pricing, sold-out controls | A | yes | yes | Menu > Menu items | `tests/api/kitchen-menu-routes` |
| Recipes, versions, approval, costing | A | yes | yes | Menu > Recipes | `e2e/costing.spec.ts`, `tests/domain/recipes.test.ts`, `recipe-cycle.test.ts` |
| Discounts and staff discount limits (cashier / manager / owner) | A | yes | yes | POS; People > Staff (limits card) | `tests/api/discount-policy-routes` |
| Approval controls (step-up password for refunds, voids, settings) | A | yes | yes | prompts on the action | `tests/auth/session-security`, `e2e/reauth.spec.ts` |
| Menu engineering | A | yes | yes | Insights > Menu engineering | `e2e/analytics.spec.ts` |
| Upselling (suggestions at the POS and in the Captain app) | A | yes | yes (POS) | inside POS; no separate screen | `tests/domain/upsell.test.ts`, `tests/ui/upsell-strip.test.tsx` |

## Customers and growth

| Feature | Status | Hosted | Desktop | Where | Tests |
|---|---|---|---|---|---|
| Customers, history, manual loyalty points | A | yes | yes | Customers | `e2e/guests.spec.ts` |
| Segments | A | yes | yes | Customers > Segments (Owner) | `tests/domain/crm-loyalty.test.ts` |
| Loyalty tiers and referrals | B | yes | off (`growth`) | Customers > Loyalty & referrals | `e2e/growth.spec.ts`, `tests/api/growth-routes` |
| Coupons | B | yes | off (`growth`) | Customers > Coupons | same |
| Feedback | B | yes | off (`growth`) | Customers > Feedback | same |
| Campaigns, marketing consent, retention offers, growth settings | B + C | yes | off (`growth`) | Customers > Campaigns / Growth settings | same; sending needs a messaging provider (below) |
| Customer messaging (SMS, WhatsApp, e-mail) | C | yes | yes (connection) | Settings > Integrations > Messaging | `tests/integrations/resend-email`, `phase7-units`; mock provider in tests |

## Inventory

| Feature | Status | Hosted | Desktop | Where | Tests |
|---|---|---|---|---|---|
| Stock on hand, stock matrix, append-only ledger | A | yes | yes | Inventory | `e2e/inventory-procurement.spec.ts`, `tests/db/append-only` |
| Transfers, issues, stock counts, wastage | A | yes | yes | Inventory | `tests/api/inventory-routes`, `e2e/backoffice-ops` |
| Dish production worksheet, sub-recipe production | A | yes | yes | Inventory > Dish production / Production | `tests/api/group3-routes` |
| Batches and expiry (FEFO, FSSAI lot) | A | yes | yes | Inventory > Expiry | `e2e/expiry-import.spec.ts` |
| Variance (expected vs actual, leakage) | A | yes | yes | Inventory > Variance | `tests/api/group4-routes` |
| Stock labels (QR shelf labels, scan) | A | yes | yes | Inventory > Stock labels | `tests/domain/advanced-inventory.test.ts`, `e2e/costing.spec.ts` |
| Reorder and replenishment alerts (reorder points, morning alert) | A | yes | yes | Purchasing > Reorder | `tests/api/reorder-routes`, `replenishment-routes` |
| Opening stock | A | yes | yes | Admin > Restaurant setup | `tests/api/setup-recipes-stock` |
| Stock **forecasting** (demand prediction) | G | no | no | - | Reorder uses fixed reorder points and recent usage, not a forecast |

## Purchasing

| Feature | Status | Hosted | Desktop | Where | Tests |
|---|---|---|---|---|---|
| Procurement queue, indents, purchase orders, approvals by amount | A | yes | yes | Purchasing; Admin > Purchasing rules | `e2e/procurement-queue`, `purchasing-rules`, `tests/api/purchasing-routes` |
| RFQs and supplier quotations | A | yes | yes | Purchasing > Quotations (RFQ) | `tests/api/rfq-routes` |
| Supplier prices and purchase price history | A | yes | yes | Purchasing > Supplier prices | `tests/domain/advanced-inventory.test.ts`, `tests/api/group4-routes`, `e2e/costing.spec.ts` |
| Goods receipts, purchase bills | A | yes | yes | Purchasing | `e2e/inventory-procurement.spec.ts` |
| Vendor payments, dues, aging, statement | A | yes | yes | Purchasing > Vendor payments | `tests/api/finance-routes` |

## Master data

| Feature | Status | Hosted | Desktop | Where |
|---|---|---|---|---|
| Materials, vendors, units and conversions, departments, customers | A | yes | yes | Master data; Admin > Departments; Customers |

## People

| Feature | Status | Hosted | Desktop | Where | Tests |
|---|---|---|---|---|---|
| Staff, roles and permissions, outlet access | A | yes | yes | People > Staff | `tests/auth/auth-matrix`, `stage-a-rbac`, `e2e/rbac.spec.ts` |
| Password setup links, link status and cancel | A (status / cancel: D) | yes | yes | People > Staff | `tests/auth/password-lifecycle`, `e2e/password-lifecycle` |
| Invitation e-mail | C | yes | no (no public address) | People > Staff > Invite | `tests/domain/staff-invite` |
| Invitation options shown up front (e-mail availability, link address) | D | not deployed | yes | People > Staff | `tests/domain/staff-invite` J1-J4 |
| Roster, attendance, leave | A | yes | yes | People | `e2e/staff-ops.spec.ts`, `tests/api/staff-ops-routes` |
| Tasks and checklists | A | yes | yes | People | same |
| Terminals and till PINs | A | yes | yes | Admin > Terminals; Staff > PIN | `tests/auth/staff-pin` |
| Several devices per account | A | yes | n/a (one computer) | - | `tests/auth/multi-device` (D), `e2e/multi-device` (D) |
| Account recovery: reset e-mail, recovery codes | A (e-mail: C) | yes | yes | Sign in > Forgot password | `tests/auth/owner-recovery`, `password-reset-email` |
| Account recovery: support-authorized Owner recovery | D | not deployed (rc.6) | yes (rc.6) | Sign in > Forgot password > Recover with RESTORA support | `tests/auth/assisted-recovery`, `tests/desktop/rc1-owner-recovery`, `desktop/e2e/recovery.spec.ts` |

## Finance

| Feature | Status | Hosted | Desktop | Where | Tests |
|---|---|---|---|---|---|
| Money desk, daily close and reopen | A | yes | yes | Finance > Money desk | `e2e/money-desk.spec.ts`, `tests/db/day-close-concurrency` |
| Finance overview, P&L | A | yes | yes | Finance | `e2e/finance.spec.ts` |
| Payments, refunds, credit notes, GST invoices | A | yes | yes | Finance > Payments & refunds | `e2e/payment.spec.ts`, `tests/db/settlement-concurrency` |
| Expenses, petty cash, cash drawer sessions | A | yes | yes | Finance | `tests/api/finance-routes` |
| Daily cash and vendor reconciliation | A | yes | yes | Finance > Reconciliation | same |
| Gateway / POS / aggregator reconciliation runs | B + C | yes | off | Finance > Reconciliation | provider files or accounts needed |
| Aggregator settlement (Zomato / Swiggy payout files against orders) | B | yes | off (`aggregators`) | Finance > Aggregators | `tests/domain/aggregator-finance.test.ts`; the screen is only in the page sweep (`e2e/quality-sweep`) |
| Tax summary | A | yes | yes | Insights > Reports | `tests/domain/reports.test.ts`, `tax-without-gstin.test.ts` |

## Insights

| Feature | Status | Hosted | Desktop | Where | Tests |
|---|---|---|---|---|---|
| Analytics, rule-based insights | A | yes | yes | Insights > Analytics | `e2e/analytics.spec.ts` |
| Dish prep times | A | yes | yes | Insights > Dish prep times | `tests/api/group3-routes` |
| Department costing | A | yes | yes | Insights > Department costing | jsdom test; no browser test |
| Reports | A | yes | yes | Insights > Reports | `tests/api/routes`, `e2e/quality-sweep` |
| Exports and export jobs (background CSV) | A | yes | yes | Insights > Exports | `tests/domain/export-jobs.test.ts`, `export-lifecycle`, `export-security` |
| Anomalies, notifications | A | yes | yes | Insights | `tests/api/routes` |

## Integrations

None of the providers below has live credentials configured by engineering. "C" rows were never run against the
real provider; a mock or emulator stands in during tests and **is refused in production** unless
`ALLOW_MOCK_PROVIDERS=true` is set on a non-public test deployment.

| Integration | Status | What exists | What it needs |
|---|---|---|---|
| SBI UPI (dynamic QR, status check) | C | Real adapter, bank emulator in tests | Bank merchant onboarding and credentials; hosted only (`onlinePayments`) |
| Razorpay | C | Per restaurant: each restaurant's own Razorpay account and keys (`docs/per-restaurant-payments.md`); hosted only (`onlinePayments`) | The restaurant's own Razorpay account and KYC; `RESTORA_LIVE_PAYMENTS=enabled` on the approved production deployment |
| Counter payments (cash, card terminal, till UPI) | A | Core; no provider involved | - |
| Petpooja POS import | C | Real adapter + nightly re-pull (hosted) | Petpooja account and API access |
| Zomato / Swiggy **orders** (live order push, status, menu availability) | E | Interfaces, webhook entry, outbox and a **mock provider only**: no partner API is called | Partner API access and a real adapter per platform |
| Twilio (SMS, WhatsApp) | C | Real adapter | Twilio account, approved WhatsApp sender and templates |
| E-mail (Resend) | C | Real adapter; used for campaigns, invitations, reset e-mail, security notices | Resend API key and a verified sender domain; `PUBLIC_BASE_URL` for links |
| Tally | C | XML voucher export (file) and Tally gateway sync client | A Tally installation reachable by the gateway; file export works without one |
| Zoho Books | C | File format and API client | Zoho credentials |
| Google Sheets | C | Real client, scheduled sync | A Google service account and a sheet |
| Receipt / kitchen printers (ESC/POS), HTML print | C | ESC/POS encoder, print-job queue, desktop print agent, browser print | Physical printer acceptance (`HARDWARE_ACCEPTANCE_CHECKLIST.md`) is not signed off |
| Cash drawer kick | C | Via the printer | Same hardware acceptance |
| Inbound webhooks (payment, aggregator, POS) | A | Signature check, tenant resolution, replay protection | Hosted only (`hostedOps`); useful only once a provider is connected |
| Integration outbox, delivery retries, provider health | A | `IntegrationDelivery`, worker retries, health recorded per connection, Integrations control room | - |

## Admin and platform

| Feature | Status | Hosted | Desktop | Where |
|---|---|---|---|---|
| Organization profile, outlets (basic administration) | A | yes | yes | Admin |
| Restaurant setup wizard | A | yes | yes | Admin > Restaurant setup |
| Purchasing rules, departments, terminals | A | yes | yes | Admin |
| Integrations control room | A | yes | yes (deferred kinds refused) | Admin > Integrations |
| Printers and drawer | C | yes | yes | Admin > Printers & drawer |
| Backups and restore | A | n/a (the host's database backups) | yes | Admin > Backups |
| Audit log (append-only) | A | yes | yes | Admin > Audit log |
| Account security (password, recovery codes, e-mail confirmation) | A | yes | yes | menu under your name |
| Cloud sync (online-order link between a desktop and hosted) | B + E | cloud side served | off (`cloudSync`) | Admin > Cloud sync. **Not** general data synchronization: see `docs/cloud-sync-status.md` |
| Desktop online mode (desktop app on the hosted restaurant) | G | - | - | Designed, not built: `docs/cloud-sync-status.md` section 3 |
| Offline synchronization between desktop and hosted | G | - | - | Design only: section 4 |
| Multi-outlet portfolio, central kitchen across outlets, franchise | F | - | - | Deferred. Outlets can be created and administered; that is not a multi-outlet operating system |

## The 22 items checked individually

| # | Item | In deployed code | Works | Note |
|---|---|---|---|---|
| 1 | Campaign management | yes (hosted) | with a messaging provider | off on desktop |
| 2 | Coupons | yes (hosted) | yes | off on desktop |
| 3 | Loyalty points | yes | yes | tiers hosted only |
| 4 | Referrals | yes (hosted) | yes | off on desktop |
| 5 | Customer feedback | yes (hosted) | yes | feedback requests need messaging |
| 6 | Discount management and role limits | yes | yes | limits are off until the Owner enforces them |
| 7 | Customer messaging | yes | only with Twilio / Resend credentials | none configured |
| 8 | Cloud sync pairing | yes (hosted side) | pairing works; it links **online orders only** | off in installed desktops |
| 9 | Captain mobile app | yes (hosted) | yes | a phone cannot reach a desktop's local server |
| 10 | Manager mobile app | yes (hosted) | yes | same |
| 11 | Export jobs | yes | yes | set `EXPORT_DIR` on hosted or files are lost on restart |
| 12 | Aggregator reconciliation | yes (hosted) | from payout files | no live platform connection |
| 13 | Tally XML export | yes | file export yes; gateway sync needs Tally | - |
| 14 | Print-job queue | yes | queue yes; physical printing not accepted | hardware checklist open |
| 15 | Cash drawer operations | yes | sessions yes; physical kick not accepted | same |
| 16 | Purchase price history | yes | yes | - |
| 17 | Department costing | yes | yes | no browser test |
| 18 | Dish preparation-time analytics | yes | yes | needs KDS usage to have data |
| 19 | Staff attendance and leave | yes | yes | - |
| 20 | Tasks and checklists | yes | yes | - |
| 21 | Integration outbox and delivery retries | yes | yes | exercised with mock providers |
| 22 | Organization and outlet administration | yes | yes | basic administration only |

## Navigation

Every operator page under `src/app/(app)` has a navigation entry (`src/lib/nav.ts`); the pages without one are
detail pages reached from their list (`.../[id]`), the stock detail and the table QR scanner. Account security is
under the user menu. Features that live inside another screen rather than in the sidebar: waitlist (Reservations),
table QR (Floors & tables), upselling (POS), staff discount limits and till PINs (Staff), tax summary (Reports),
purchase price history (Supplier prices), vendor dues (Vendor payments), credit notes (Payments & refunds).

**No navigation entry was added.** Nothing built and user-facing is missing from the sidebar; the entries a user
does not see are hidden by their permissions or by the edition switch, which is the intended behaviour. Backend
services (outbox, webhooks, worker jobs) are deliberately not menu items.
