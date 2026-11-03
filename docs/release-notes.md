# RESTORA release notes

## Unreleased: Stage A security hardening (A1–A5), 2026-11-03

Not a release and not a statement of production readiness: later Stage A steps are still open. Code-level changes only:
no schema change, no migration.

**Changed (who may do what).**
- Only the Owner approves or re-activates suppliers, lifts a supplier blacklist, changes or sees supplier bank account,
  IFSC, UPI and GSTIN, approves or retires recipe versions, switches batch production, and sees or downloads the whole
  customer and loyalty lists. Admins and Area managers no longer do these.
- Managers no longer create staff accounts, assign roles, issue set-up links, deactivate accounts or reset staff PINs
  (this applies to every Manager until role templates exist). They keep the roster, shifts, attendance, leave decisions
  and tasks, and these screens work again for them.
- Managers (and counter staff) find a guest by the full phone number; the customer list, its search, segments and the
  referral list are the Owner's.
- Managers set this outlet's price and mark dishes sold out or not offered; base prices, tax and the menu structure stay
  with the Owner / Admin.
- In a restaurant with one outlet the Manager edits materials, units, suppliers (not their bank details) and recipe
  drafts; with several outlets, only someone who covers every outlet (or an organization-wide role) does.

**Added.** Staff dialogs offer only valid role / outlet combinations and show "This person will be able to…". The Team
page lists access that does not work (for example a cashier with no outlet) with the fix. A draft recipe shows "awaiting
Owner approval".

**Fixed.** A Manager saving an outlet's phone or hours no longer fails because the outlet has a GSTIN.

**Security (A6).** Looking a guest up by phone number (or opening one by id) is limited to 60 lookups per 10 minutes
for everyone except the Owner, so the customer list cannot be rebuilt one number at a time; the counter's normal use is
far below it. A refused action now says why (for example, that suppliers and materials are shared by every outlet).

**Verification.** SQLite: full suite passed (3,341 tests; 13 skipped: 12 PostgreSQL-only, 1 POSIX-only). PostgreSQL:
**not yet run** (no PostgreSQL test database was available); required before a release candidate. Record:
`docs/engineering-master/STAGE_A_ACCEPTANCE.md`.

**Rollback.** Each Stage A step is a separate commit with no migration; reverting in reverse order restores the previous
behaviour against the same database. `RBAC_CATALOGUE_SCOPE=strict` restores "organization-wide roles only" for the
shared catalogue without reinstalling.

## Unreleased: everything since 1.0.0-rc.1 (Groups 1-9), 2026-10-09

Not tagged yet: it ships when the release checklist (`docs/release-checklist.md`) is done on the release candidate, in particular the external items
(hosting, providers, signing). Feature-by-feature state: `docs/master-feature-audit.md`; evidence: `docs/stabilization-report.md` §8.

**Added.** Inventory and purchasing: reorder engine with POs and indents from it, vendor approval gate, department-to-department issues, purchase-order approval
rules (small orders approve themselves, large ones need two people) and line review, one queue for POs and indents, expiry list, CSV import, brand / vendor
contacts / cuisine tags. Kitchen and money: production batches and worksheet, manual sales, consumption variance, money desk and day close, menu
engineering, department P&L, daily costing, stock matrix, QR labels. Integrations: Tally / Zoho / Google Sheets sync, aggregator finance and on / off, nightly
POS re-pull, control room. Growth: consent-gated messaging and e-mail (Resend), loyalty tiers, coupons, referrals, feedback loop, campaigns, lifecycle
automations, 9 AM summary, guest offers and rating pages. Floor and mobile: held bills, move / merge / split a bill, booking notes on tickets, "table ready"
message, measured dish prep times and late-ticket alerts, upsell hints, universal search, owner approvals on the phone. Staff: roster, checklists, hours and
sales-per-staff reports, invitation e-mail. Guests: order the same again and split the bill between phones. Alerts: purchase approval, reservation, low stock
and overdue vendor bills. Reports: sales by cuisine tag.

**Fixed.** Kitchen tickets now record when they were accepted, started, made ready and served; before, nothing wrote those times, so the dish prep-time report and the
late-ticket alerts had nothing to measure on real tickets.

**Changed.** `AuditLog` and `InventoryLedger` are now refused by the database itself (triggers). Rate limits can be shared between instances. Password forms keep
what was typed before the page finished loading. Graceful shutdown keeps answering 503 briefly after the drain instead of resetting unread connections. Vendor-due
alerts go to people who can pay vendors (`vendor.pay`), not to everyone with `finance.view`. The browser E2E suites on SQLite and PostgreSQL are CI release gates.

**Upgrade notes.** Five new migrations in both histories (`growth_crm`, `floor_ops`, `purchasing_rules_expiry`, `staff_ops`, `append_only_rate_limit`): apply
with `npm run db:pg:deploy` (never `db push`). The last one adds triggers, so the migrating role must own the tables, and a disposable-database wipe (demo seed,
test fixtures) must go through `withAppendOnlyGuardsOff`; never run the demo seed on a real database. New environment variables: `RATE_LIMIT_STORE`
(`database` recommended with more than one instance), `SHUTDOWN_REFUSE_GRACE_MS` (default 300). Provider connections (messaging, e-mail, accounting, Sheets,
aggregators) are per-organization settings in Integrations; nothing is sent until one is connected, and `PUBLIC_BASE_URL` must be set for links in messages.

**Known limitations.** Only mocks and emulators have run for every external provider (`docs/stabilization-report.md` §8.4). Row-level security is not applied.
The desktop apps are unsigned. 20 audit rows are not built (native apps, offline captain, e-invoice, own ordering website, optional modules).

## DRAFT 1.0.0-rc.2 — changes since Production's build `a80caa9` (2026-10-10)

**Not released, not tagged, version not bumped** (`package.json` still says
`1.0.0-rc.1`). Written 2026-10-21 from `git log a80caa9..HEAD`; it ships only after
the owner authorizes rc.2 (`docs/launch-readiness-2026-10-21.md` §7, release gate).
Everything in the section above is also new relative to `a80caa9`.

**Changed (guest-visible).** Table-QR orders are **online-payment only**: a guest
cannot choose pay-at-the-counter, and an order reaches the kitchen only after its
payment is verified. With no live online provider (SBI UPI is not built yet) guest QR
ordering is refused with "please order with the staff". Production's current build
`a80caa9` still accepts QR orders paid at the counter. Razorpay is retired for new
checkouts (kept server-side only to settle and refund older Razorpay payments).

**Added.** SBI UPI adapter **stub** (refuses every call until built from SBI's
specification), a UPI bank emulator for tests, the authenticated pending-payment
recovery tick `/api/cron/payments`, a late-payment hold (payments verified more than
`GUEST_FULFILMENT_WINDOW_MINUTES` after ordering are held for staff; default 10 —
**pending owner approval**). Cloud Sync for linked desktops and table-QR scanning;
verified-email password recovery, owner recovery codes and a second trusted owner;
draft recipes flagged *estimated* (cannot be approved until confirmed).

**Added (2026-10-21, later).** One **restaurant QR** for every table
(`docs/common-qr-ordering.md`): guests order without choosing a table, staff
assign it (POS → Open orders → QR tables), the kitchen shows "no table yet"
until then. Table QR codes keep working. Migration `20261026100000_outlet_common_qr`.

**Security.** Table QR tokens are 144-bit random; the seeds no longer store
derivable tokens; `qr:audit` reports derivable tokens (exit 2) and an empty database
(exit 3); production label generation refuses while derivable tokens remain.
**Existing tokens are not changed by an upgrade** — Production's must be rotated
(`docs/qr-token-rotation.md`).

**Fixed.** Kitchen-board polls no longer stall SQLite writes; a guest order replay that
races its original returns that order; a slow guest order is never reported as failed;
partly refunded payments count when settling; line discounts need `order.discount`;
the packaged desktop server no longer preloads every route at start-up; unavailable
costs show as unavailable, never ₹0.00.

**Upgrade notes.** Ten PostgreSQL migrations after `a80caa9`, all additive
(`20261017100000_growth_crm` … `20261026100000_outlet_common_qr`): schema before code,
`npm run db:pg:deploy`, following `docs/production-migration-preflight.md` (verify the
pre-upgrade backup with `--expect-migration 20261016100000_integrations_control_room`).
Environment: `PAYMENT_PROVIDER` (`sbi_upi` in Production; `mock` / `upi_emulator` are
refused there), `CRON_SECRET` (also guards `/api/cron/payments`), optional
`GUEST_FULFILMENT_WINDOW_MINUTES`, `SBI_UPI_ENVIRONMENT`; `.env.example` lists all.

**Known limitations.** No online guest payment exists until SBI UPI is implemented and
certified. Desktop installers unsigned (Windows) / ad-hoc signed, not notarized (macOS).
Capacity measured only on a laptop lab. Recipe quantities are estimates; no ingredient
prices.

---

# RESTORA 1.0.0-rc.1 — release notes

_Release candidate, 2026-10-05. "The Operating System for Restaurants."_

## What RESTORA V1 is
A restaurant operating system for one restaurant group (one organization, one or
more outlets), as a web application on PostgreSQL and a Windows desktop
application (embedded SQLite, single terminal).

| Area | Included |
|---|---|
| POS | dine-in / takeaway / delivery orders, menu with variants and modifiers, rounds, discounts, split and partial payments, refunds, bills / receipts, idempotent retries |
| QR ordering | guest menu and ordering from a table QR, prepaid online payment (gateway), order tracking, staff acceptance |
| Kitchen | KOTs per station, kitchen display (accept → preparing → ready → served), voids, automatic KOT printing |
| Captain & manager apps | phone-first table board, rounds, bill request; manager's live day, alerts and staff screens |
| Inventory | materials, units and conversions, recipes with versions / approval / costing, recipe-based consumption on settlement, unmapped-sale queue, opening stock, adjustments, transfers, issues, stock counts, wastage, production, append-only ledger, weighted-average cost |
| Procurement | indents, purchase orders, GRNs, vendor bills, vendor payments, dues and aging |
| Finance | GST-ready invoices and credit notes (gap-free per FY), expenses, petty cash, cash drawer with expected cash / variance, daily reconciliation and closing, P&L |
| Analytics & reports | sales, menu, inventory, finance analytics; 14+ reports with CSV and background exports |
| Integrations | Razorpay (adapter, contract-tested), network ESC/POS receipt / KOT printers and cash drawer, Twilio SMS / WhatsApp (adapter, contract-tested), accounting export (CSV, Tally XML), Petpooja / aggregator webhooks (mock aggregators) |
| Security | roles per outlet and organization, step-up re-authentication, session security, CSRF / CSP / headers, audit log, encrypted integration secrets |
| Operations | health / readiness / metrics, alerts, structured redacting logs, graceful shutdown, outbox worker, encrypted verified backups, restore and PITR tooling, smoke test |

## New since the previous internal build
### Reliability under load (Phase 9)
- New-order placement no longer aborts under concurrent load (READ COMMITTED with a written proof; 20 concurrent kitchen orders: 73 → 200 of 200 succeed).
- Missing foreign-key indexes added (migration **`20261011100000_fk_indexes`**) — the biggest was `KotItem.orderItemId` (every round / bill read scanned all tickets).
- Settlements, payments and refunds queue per outlet; edits queue per order; SQLite (desktop) transactions queue — no more retry storms; correctness unchanged (SERIALIZABLE).
- The browser retries a "busy" / "unavailable" 503 automatically for safe requests (reads and requests with an Idempotency-Key).
- Fixes: kitchen display could hide new tickets behind 200 stale ones; accounting export could include a voucher twice under simultaneous exports; raw-query conflicts returned 500; a settled POS import with a payment shortfall was silent (now an anomaly).
### Operations
- Executed backup → destroy → restore drill, PITR drill and post-restore smoke test; new `scripts/ops/smoke-test.mjs`; drill tooling fixes.
- Database outage now answers **503 Unavailable** (not 500) and the app reconnects by itself.
### Product
- **New RESTORA identity and design system** — warm ivory paper, espresso ink, terracotta actions, editorial display type, new icon and installer name.
- A table is released only when its **last** open order closes (several QR orders per table no longer free it early).

## Upgrade notes
- **Database:** one new migration, additive (indexes only). `npm run db:pg:deploy`. On a large database index creation locks writes per table briefly — run in a quiet window.
- **Readiness** now expects migration `20261011100000_fk_indexes`.
- **Desktop:** installs as "RESTORA"; upgrades existing "Aharos" installations in place — same data folder (`%APPDATA%\Aharos`), same app id; you may need to sign in again once.
- **Config:** no new required variables. New metric `restora_keyed_lock_waits_total`.
- **Version:** `1.0.0-rc.1`.

## Known limitations
- One app instance per deployment (in-memory rate limits, in-process queues, local export files).
- Settlements are processed one at a time per outlet (~4.5–5 per second measured — far above restaurant volume).
- 20 simultaneous rounds on different orders at one outlet: 3–5% need a client retry.
- KOT numbers may skip after a rolled-back order (PostgreSQL); invoice numbers never skip.
- No MFA; no PostgreSQL row-level security (single-organization deployments only); `script-src 'unsafe-inline'` in the CSP.
- Windows installer is **not code-signed** in this candidate.
- Password-reset links are handed over by a manager (no email / SMS delivery).
- Razorpay and Twilio adapters have never run against live accounts.

## Compliance limitations
RESTORA produces **GST-ready records**; it is **not** a certified GST invoicing
system: no e-invoicing (IRN / signed QR), no digital signature, no RCM /
composition / exempt handling, no debit notes or invoice cancellation, no GSTR
filing. No consent capture or erasure workflow for guest data. See
`docs/compliance-readiness.md` — professional review required.

## Deferred (not in V1)
- **Multi-Outlet / Multi-Restaurant** (cross-restaurant, multi-tenant operation) — Phase 8, deferred.
- Zomato / Swiggy partner APIs (mock adapters only), Petpooja pull API, live accounting API sync (Tally / Zoho / QuickBooks), Google Sheets sync, email notifications.
- e-Invoicing / GSTR, debit notes, ITC / TDS.
- Shared rate-limit store and object storage (multi-instance), RLS, MFA, nonce CSP, customer-data erasure workflow, dark mode.
