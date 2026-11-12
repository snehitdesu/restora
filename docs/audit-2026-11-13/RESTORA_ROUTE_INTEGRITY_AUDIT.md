# RESTORA route integrity audit

Audit date 2026-11-13. Code: `feat/password-recovery` at `872fefe` (clean working tree), the same commit the hosted
application runs. Audit only: no source file was changed.

## Method (what was actually done)

1. **Inventory.** Every `page.tsx` and `route.ts` under `src/app`: **121 page routes**, 53 API route files.
2. **Static link check.** Every internal link target written in the source (`href`, `router.push`, `redirect`, navigation
   tables): 165 distinct targets, each resolved against the page and route files. **0 unresolved.**
3. **Live crawl of the hosted edition.** The production build (`next build`, `next start`) on a local port with the
   synthetic demo seed (SQLite, `prisma/seed.ts`; never real data), driven by a real browser (Playwright / Chromium):
   - signed out: every static page (99 visits);
   - signed in through the real sign-in form as each of 8 roles (Owner, Admin, Area manager, Manager, Cashier, Kitchen,
     Captain, Store): every sidebar entry that role is shown; for the Owner also every static operator page by direct
     address and the detail links found on the pages (443 visits);
   - for each visit: HTTP status, final address, "Page not found" / "Not available" / error screens, every `/api` response
     of 400 or above, console and page errors.
4. **Invalid-id probes** (Owner): each detail route with an id that does not exist, and each guest link with a bad token.
5. **Row-opened detail pages** with a real id taken from the list API.

Not done here: the desktop edition was not crawled in this pass (its own suite, `desktop/e2e/desktop.spec.ts` "every menu
entry loads; deferred features are absent", passed 12/12 on this commit on 2026-11-12). The live hosted deployment was not
crawled signed in: it has no Owner account yet, and creating one is a production change. Its public and sign-in pages
were checked from outside on 2026-11-12 (all 200; protected routes redirect; anonymous API 401).

## Result

| | Count |
|---|---|
| Page routes | 121 |
| Opened in a real browser in this audit (crawl 101 + 5 row-opened detail pages with real ids) | 106 |
| Not opened in this audit, but opened by a browser test that passed on this commit on 2026-11-12 | 12 |
| **Not verified in any browser** (`/inventory/issues/[id]`, `/inventory/transfers/[id]`, `/procurement/rfqs/[id]`) | 3 |
| Broken routes (404, 500, blank, wrong redirect) | **0** |
| Sidebar entries shown to a role that then refused that role ("Not available" / 403) | **0** (all 8 roles) |
| Pages that rendered with a failed API call | **0** |
| Unresolved internal links (static) | **0** |
| Defects found | 3 minor (below) |

**No broken route was found in the hosted edition on seeded data.** If a screen shows "Page not found" in real use, it is
one of the four designed cases in the next section, or something that depends on that installation's data; the exact
address and edition are needed to say which.

## Why a screen can say "Page not found", "Not available" or bounce (by design)

| What the person sees | Cause | Where it is decided |
|---|---|---|
| **Page not found (404)** on Captain / Manager apps, Customers > Feedback / Loyalty & referrals / Coupons / Campaigns / Growth settings, Finance > Aggregators, Settings > Cloud sync, any guest link (`/t`, `/o`, `/f`, `/r`, `/u`), table QR scan | **RESTORA Desktop**: these features are switched off in the desktop edition. Their sidebar entries are hidden, but an old bookmark, a typed address or a link from documentation written for the hosted edition lands on a 404. | `src/lib/edition.ts`, `src/lib/auth/gate.tsx` (`requireFeature`), `docs/archived-features.md` |
| **Not available** | The signed-in role does not hold the screen's permission at the selected outlet (for example a Manager opening Staff). | `gate.tsx` (`ForbiddenPage`) from the entry in `src/lib/nav.ts` |
| Sent to **Restaurant setup** from most screens | An Owner whose organization has not completed setup. Menu, recipes, inventory, master data, staff, settings and account stay reachable. | `src/lib/auth/setupCheck.ts` |
| Sent to **sign-in** | No session, or it expired (15 minutes idle, 7 days absolute). The address is kept and reopened after sign-in. | `src/middleware.ts`, `requireShell` |
| Marketing site instead of the app at `/` on the **desktop build** | Regression introduced by `dd65819`, fixed in `872fefe` (build-time redirect in `next.config.mjs`). A desktop installer built **before** `872fefe` (including the published RC.5) is not affected by that regression: it predates `dd65819`. Builds made between the two commits are. | `next.config.mjs`, `tests/config/desktop-home-redirect.test.ts` |

## Defects found

| # | Severity | Route(s) | What happens | Root-cause fix |
|---|---|---|---|---|
| R-1 | P2 (wording) | 15 detail routes: `/recipes/[id]`, `/customers/[id]`, `/customers/campaigns/[id]`, `/master/materials/[id]`, `/master/vendors/[id]`, `/inventory/{counts,issues,transfers,wastage,production}/[id]`, `/procurement/{purchase-orders,grns,bills,indents,rfqs}/[id]` | An id that does not exist (deleted record, mistyped or stale link) shows **"Something went wrong: <record> not found"** with a **Retry** button. The page is HTTP 200, nothing crashes, but it reads as a fault and Retry can never succeed. `/pos/bill/[id]` and `/pos/payment/[id]` already do it properly ("Bill not available ... Back to dashboard"). | In the shared error state (`src/components/ui/States.tsx` `ErrorState`): when the API error code is `NotFoundError`, render a "not found" state (title, no Retry, a link back to the list). One change covers all 15. No placeholder pages. |
| R-2 | P2 (coverage, not a fault) | `/menu/items/[id]`, `/customers/campaigns/[id]`, `/inventory/{issues,transfers,wastage}/[id]`, `/procurement/{indents,rfqs}/[id]` | Not opened with a real record in this crawl: the seed has none of those records (or the row opens it without a link). They are exercised by the browser suite where a spec creates the record (`MENU-001`, `INV-001`, `GROWTH-004`, `PROC-Q-001`); `rfqs`, `transfers` and `issues` detail pages have **no** browser test at all. | Add seed rows or browser specs for RFQ, transfer and issue documents (see the workflow audit). |
| R-3 | P2 | `/menu/items/[id]`, `/inventory/stock/[materialId]`, `/r/[code]` | An id or code that does not exist is **not reported at all**: the menu item page shows its "Menu item" frame, the stock page shows "Material #NOPE / Movements" with nothing in it, and an unknown referral code still shows "A friend invited you". No data is exposed and nothing can be changed, but the person is not told the record does not exist. | Same treatment as R-1: these pages must check the record exists (the API already answers 404 for the item; the stock page should ask for the material first; the referral page should validate the code before the greeting). |

## Invalid ids and bad tokens (probes)

| Address | Result |
|---|---|
| `/does-not-exist` (signed out) | HTTP 404; 404 page |
| `/menu/items/nope` (signed out) | HTTP 200; to sign-in |
| `/o/invalid` (signed out) | HTTP 200; "Order link incomplete" |
| `/product/nope` (signed out) | HTTP 404; 404 page |
| `/menu/items/nope` (Owner) | HTTP 200; "Menu item" |
| `/recipes/nope` (Owner) | HTTP 200; "Recipe" Something went wrong: Recipe not found [Retry] |
| `/customers/nope` (Owner) | HTTP 200;  Something went wrong: Customer not found [Retry] (shown twice on the page) |
| `/customers/campaigns/nope` (Owner) | HTTP 200;  Something went wrong: Campaign not found [Retry] |
| `/master/materials/nope` (Owner) | HTTP 200; "Material" Something went wrong: Material not found [Retry] |
| `/master/vendors/nope` (Owner) | HTTP 200; "Vendor" Something went wrong: Vendor not found [Retry] |
| `/inventory/counts/nope` (Owner) | HTTP 200;  Something went wrong: Stock count not found [Retry] |
| `/inventory/issues/nope` (Owner) | HTTP 200;  Something went wrong: Issue not found [Retry] |
| `/inventory/transfers/nope` (Owner) | HTTP 200;  Something went wrong: Transfer not found [Retry] |
| `/inventory/wastage/nope` (Owner) | HTTP 200;  Something went wrong: Wastage document not found [Retry] |
| `/inventory/production/nope` (Owner) | HTTP 200;  Something went wrong: Production batch not found [Retry] |
| `/inventory/stock/nope` (Owner) | HTTP 200; "Material #NOPE / Movements" |
| `/procurement/purchase-orders/nope` (Owner) | HTTP 200;  Something went wrong: Purchase order not found [Retry] |
| `/procurement/grns/nope` (Owner) | HTTP 200;  Something went wrong: GRN not found [Retry] |
| `/procurement/bills/nope` (Owner) | HTTP 200;  Something went wrong: Bill not found [Retry] |
| `/procurement/indents/nope` (Owner) | HTTP 200;  Something went wrong: Indent not found [Retry] |
| `/procurement/rfqs/nope` (Owner) | HTTP 200; "Request for quotation" Something went wrong: Request for quotation not found [Retry] |
| `/pos/bill/nope` (Owner) | HTTP 200; "Bill not available" Bill not availableThis order doesn't exist or isn't at an outlet you can access.Back to da |
| `/pos/payment/nope` (Owner) | HTTP 200; "Payment not available" Payment not availableThis payment doesn't exist or isn't at an outlet you can access.Back  |
| `/t/invalidtoken` (Owner) | HTTP 200; "This QR code isn't working" |
| `/o/invalid` (Owner) | HTTP 200; "Order link incomplete" |
| `/f/invalid` (Owner) | HTTP 200; "This link doesn't work" |
| `/r/invalid` (Owner) | HTTP 200; "A friend invited you" |
| `/u/invalid` (Owner) | HTTP 200; "This link doesn't work" |

(The first signed-out run showed a 500 on `/t/<bad token>`. That was the audit's own server started with a wrong database
path, not the product; with the database connected the page answers normally.)

## Redirects and middleware

| Rule | Behaviour | Checked |
|---|---|---|
| `src/middleware.ts`: operator pages without a session cookie | 307 to `/login?next=<path>` | 79 pages signed out, all correct |
| `/api/*` without a session or device token (except `/api/auth`, `/api/health`, `/api/webhooks`, `/api/qr/`, `/api/cron/`, `/api/sync/`) | 401 JSON | `tests/api/route-perimeter.test.ts`, production check 2026-11-12 |
| Post-sign-in return address | Only a same-site path is honoured | `e2e/session.spec.ts` SESSION-004 |
| `/` on the desktop build | to `/dashboard` (then sign-in) | `tests/config/desktop-home-redirect.test.ts`, desktop E2E |
| Owner onboarding | to `/setup?next=` until setup is complete | `tests/auth/setup-guard-placement.test.ts` |

## API routes

53 route files; the operator APIs are declared in route tables (method, path, permission, step-up scope). Every declared
route is called as 12 kinds of caller by `tests/api/route-authz-sweep.test.ts` (69 tests, passing on this commit): no
session gives 401, another organization gives 403/404, and the route gate and the service agree. No page in the crawl
rendered with a failed API call.

## Every page route

Permission is what the sidebar entry (and the page gate) requires; every API re-checks on its own.

| Route | Page file | Kind | Opened from | Requires | Edition | Crawl result |
|---|---|---|---|---|---|---|
| `/` | `(site)/page.tsx` | Public website | Website navigation / footer | none | both | Renders (signed out) |
| `/account/password` | `account/password/page.tsx` | Operator | User menu | signed in | both | Renders, data loads, no failed API call (owner); signed out: to sign-in |
| `/account/security` | `account/security/page.tsx` | Operator | User menu | signed in | both | Renders, data loads, no failed API call (owner); signed out: to sign-in |
| `/analytics` | `(app)/analytics/page.tsx` | Operator | Sidebar: Insights > Analytics | any of reports.view, finance.view, inventory.view, purchase.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, store); signed out: to sign-in |
| `/analytics/departments` | `(app)/analytics/departments/page.tsx` | Operator | Sidebar: Insights > Department costing | reports.view | both | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/analytics/menu-engineering` | `(app)/analytics/menu-engineering/page.tsx` | Operator | Sidebar: Insights > Menu engineering | reports.view + any of recipe.view | both | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/analytics/prep-times` | `(app)/analytics/prep-times/page.tsx` | Operator | Sidebar: Insights > Dish prep times | kot.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, captain); signed out: to sign-in |
| `/anomalies` | `(app)/anomalies/page.tsx` | Operator | Sidebar: Insights > Anomalies | anomaly.view | both | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/audit` | `(app)/audit/page.tsx` | Operator | Sidebar: Admin > Audit log | audit.view | both | Renders, data loads, no failed API call (owner, admin, area); signed out: to sign-in |
| `/captain` | `captain/page.tsx` | Operator | Sidebar: Operations > Captain (mobile) | order.create | hosted only (`mobileApps` is off on desktop: 404) | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, captain); signed out: to sign-in |
| `/customers` | `(app)/customers/page.tsx` | Operator | Sidebar: Customers > Customers | customer.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, captain); signed out: to sign-in |
| `/customers/[id]` | `(app)/customers/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | customer.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, captain); signed out: to sign-in |
| `/customers/campaigns` | `(app)/customers/campaigns/page.tsx` | Operator | Sidebar: Customers > Campaigns | growth.view | hosted only (`growth` is off on desktop: 404) | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/customers/campaigns/[id]` | `(app)/customers/campaigns/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | growth.view | hosted only (`growth` is off on desktop: 404) | Not opened (no campaign in the seed); `e2e/growth.spec.ts` GROWTH-004 (passed 2026-11-12) |
| `/customers/coupons` | `(app)/customers/coupons/page.tsx` | Operator | Sidebar: Customers > Coupons | growth.view | hosted only (`growth` is off on desktop: 404) | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/customers/feedback` | `(app)/customers/feedback/page.tsx` | Operator | Sidebar: Customers > Feedback | customer.view | hosted only (`growth` is off on desktop: 404) | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, captain); signed out: to sign-in |
| `/customers/growth-settings` | `(app)/customers/growth-settings/page.tsx` | Operator | Sidebar: Customers > Growth settings | growth.view | hosted only (`growth` is off on desktop: 404) | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/customers/loyalty` | `(app)/customers/loyalty/page.tsx` | Operator | Sidebar: Customers > Loyalty & referrals | customer.view | hosted only (`growth` is off on desktop: 404) | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, captain); signed out: to sign-in |
| `/customers/segments` | `(app)/customers/segments/page.tsx` | Operator | Sidebar: Customers > Segments | customer.export | both | Renders, data loads, no failed API call (owner); signed out: to sign-in |
| `/dashboard` | `(app)/dashboard/page.tsx` | Operator | Sidebar: Operations > Dashboard | signed in | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, captain, store); signed out: to sign-in |
| `/download` | `(site)/download/page.tsx` | Public website | Website navigation / footer | none | both | Renders (signed out) |
| `/exports` | `(app)/exports/page.tsx` | Operator | Sidebar: Insights > Exports | export.run | both | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/f/[token]` | `f/[token]/page.tsx` | Guest (token in the link) | Opened from its list / a link carrying the id | none (valid token) | hosted only (`guestQr` / `growth` off on desktop: 404) | Bad token handled ("This link doesn't work"); real flow: `e2e/growth.spec.ts` GROWTH-002 |
| `/finance` | `(app)/finance/page.tsx` | Operator | Sidebar: Finance > Finance overview | finance.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/finance/aggregators` | `(app)/finance/aggregators/page.tsx` | Operator | Sidebar: Finance > Aggregators | finance.view | hosted only (`aggregators` is off on desktop: 404) | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/finance/drawer` | `(app)/finance/drawer/page.tsx` | Operator | Sidebar: Finance > Cash drawer | finance.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/finance/expenses` | `(app)/finance/expenses/page.tsx` | Operator | Sidebar: Finance > Expenses | finance.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/finance/money-desk` | `(app)/finance/money-desk/page.tsx` | Operator | Sidebar: Finance > Money desk | finance.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/finance/payments` | `(app)/finance/payments/page.tsx` | Operator | Sidebar: Finance > Payments & refunds | finance.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/finance/petty-cash` | `(app)/finance/petty-cash/page.tsx` | Operator | Sidebar: Finance > Petty cash | any of finance.view, finance.petty_cash | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/finance/reconciliation` | `(app)/finance/reconciliation/page.tsx` | Operator | Sidebar: Finance > Reconciliation | finance.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/forgot-password` | `forgot-password/page.tsx` | Account (no session needed) | Sign-in screen links / e-mailed or copied link | none | both | Renders (signed out) |
| `/inventory` | `(app)/inventory/page.tsx` | Operator | Sidebar: Inventory > Stock | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/counts` | `(app)/inventory/counts/page.tsx` | Operator | Sidebar: Inventory > Stock counts | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/counts/[id]` | `(app)/inventory/counts/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | inventory.view | both | Renders, data loads, no failed API call (owner, manager) |
| `/inventory/expiry` | `(app)/inventory/expiry/page.tsx` | Operator | Sidebar: Inventory > Expiry | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/issues` | `(app)/inventory/issues/page.tsx` | Operator | Sidebar: Inventory > Issues | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/issues/[id]` | `(app)/inventory/issues/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | inventory.view | both | **Not verified**: no record in the seed and no browser test opens it |
| `/inventory/labels` | `(app)/inventory/labels/page.tsx` | Operator | Sidebar: Inventory > Stock labels | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/ledger` | `(app)/inventory/ledger/page.tsx` | Operator | Sidebar: Inventory > Ledger | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/matrix` | `(app)/inventory/matrix/page.tsx` | Operator | Sidebar: Inventory > Stock matrix | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/production` | `(app)/inventory/production/page.tsx` | Operator | Sidebar: Inventory > Production | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/production/[id]` | `(app)/inventory/production/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | inventory.view | both | Renders, data loads, no failed API call (owner, manager) |
| `/inventory/stock/[materialId]` | `(app)/inventory/stock/[materialId]/page.tsx` | Operator | Opened from its list / a link carrying the id | inventory.view | both | Renders, data loads, no failed API call (owner, manager) |
| `/inventory/transfers` | `(app)/inventory/transfers/page.tsx` | Operator | Sidebar: Inventory > Transfers | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/transfers/[id]` | `(app)/inventory/transfers/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | inventory.view | both | **Not verified**: no record in the seed and no browser test opens it |
| `/inventory/variance` | `(app)/inventory/variance/page.tsx` | Operator | Sidebar: Inventory > Variance | reports.view | both | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/inventory/wastage` | `(app)/inventory/wastage/page.tsx` | Operator | Sidebar: Inventory > Wastage | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/inventory/wastage/[id]` | `(app)/inventory/wastage/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | inventory.view | both | Not opened (no document in the seed); `e2e/backoffice-ops.spec.ts` INV-001 (passed 2026-11-12) |
| `/inventory/worksheet` | `(app)/inventory/worksheet/page.tsx` | Operator | Sidebar: Inventory > Dish production | inventory.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/kitchen` | `kitchen/page.tsx` | Operator | Sidebar: Operations > Kitchen | kot.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, captain); signed out: to sign-in |
| `/lock` | `lock/page.tsx` | Account (no session needed) | Sign-in screen links / e-mailed or copied link | none | both | Renders (signed out) |
| `/login` | `login/page.tsx` | Account (no session needed) | Sign-in screen links / e-mailed or copied link | none | both | Renders (signed out) |
| `/manager` | `manager/page.tsx` | Operator | Sidebar: Operations > Manager (mobile) | any of reports.view, finance.view | hosted only (`mobileApps` is off on desktop: 404) | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/master/materials` | `(app)/master/materials/page.tsx` | Operator | Sidebar: Master data > Materials | master.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/master/materials/[id]` | `(app)/master/materials/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | master.view | both | Renders with a real record (Owner) |
| `/master/units` | `(app)/master/units/page.tsx` | Operator | Sidebar: Master data > Units | master.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/master/vendors` | `(app)/master/vendors/page.tsx` | Operator | Sidebar: Master data > Vendors | vendor.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/master/vendors/[id]` | `(app)/master/vendors/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | vendor.view | both | Renders with a real record (Owner) |
| `/menu` | `(app)/menu/page.tsx` | Operator | Sidebar: Menu > Menu items | menu.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, captain); signed out: to sign-in |
| `/menu/categories` | `(app)/menu/categories/page.tsx` | Operator | Sidebar: Menu > Categories | menu.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, captain); signed out: to sign-in |
| `/menu/items/[id]` | `(app)/menu/items/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | menu.view | both | Not opened by the crawl; opened by `e2e/catalog.spec.ts` MENU-001 (passed 2026-11-12) |
| `/menu/modifiers` | `(app)/menu/modifiers/page.tsx` | Operator | Sidebar: Menu > Modifiers | menu.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, captain); signed out: to sign-in |
| `/notifications` | `(app)/notifications/page.tsx` | Operator | Sidebar: Insights > Notifications | signed in | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, captain, store); signed out: to sign-in |
| `/o/[orderId]` | `o/[orderId]/page.tsx` | Guest (token in the link) | Opened from its list / a link carrying the id | none (valid token) | hosted only (`guestQr` / `growth` off on desktop: 404) | Bad link handled ("Order link incomplete"); real flow: `e2e/qr-transaction.spec.ts` |
| `/pos` | `pos/page.tsx` | Operator | Sidebar: Operations > POS | order.create | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, captain); signed out: to sign-in |
| `/pos/bill/[orderId]` | `pos/bill/[orderId]/page.tsx` | Operator | Opened from its list / a link carrying the id | order.create | both | Renders with a real order (Owner): "Receipt" |
| `/pos/payment/[paymentId]` | `pos/payment/[paymentId]/page.tsx` | Operator | Opened from its list / a link carrying the id | order.create | both | Not opened with a real payment; bad id handled ("Payment not available"); `e2e/split-billing.spec.ts` SPLIT-002 prints it |
| `/privacy` | `(site)/privacy/page.tsx` | Public website | Website navigation / footer | none | both | Renders (signed out) |
| `/procurement/bills` | `(app)/procurement/bills/page.tsx` | Operator | Sidebar: Purchasing > Purchase bills | purchase.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/procurement/bills/[id]` | `(app)/procurement/bills/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | purchase.view | both | Renders, data loads, no failed API call (owner, manager) |
| `/procurement/grns` | `(app)/procurement/grns/page.tsx` | Operator | Sidebar: Purchasing > Goods receipts | purchase.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/procurement/grns/[id]` | `(app)/procurement/grns/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | purchase.view | both | Renders, data loads, no failed API call (owner, manager) |
| `/procurement/indents` | `(app)/procurement/indents/page.tsx` | Operator | Sidebar: Purchasing > Indents | any of purchase.view, indent.create | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/procurement/indents/[id]` | `(app)/procurement/indents/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | any of purchase.view, indent.create | both | Not opened (no indent in the seed); `e2e/procurement-queue.spec.ts` (passed 2026-11-12) |
| `/procurement/payments` | `(app)/procurement/payments/page.tsx` | Operator | Sidebar: Purchasing > Vendor payments | finance.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/procurement/prices` | `(app)/procurement/prices/page.tsx` | Operator | Sidebar: Purchasing > Supplier prices | purchase.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/procurement/purchase-orders` | `(app)/procurement/purchase-orders/page.tsx` | Operator | Sidebar: Purchasing > Purchase orders | purchase.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/procurement/purchase-orders/[id]` | `(app)/procurement/purchase-orders/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | purchase.view | both | Renders, data loads, no failed API call (owner, manager) |
| `/procurement/queue` | `(app)/procurement/queue/page.tsx` | Operator | Sidebar: Purchasing > Procurement queue | any of purchase.view, indent.create | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/procurement/reorder` | `(app)/procurement/reorder/page.tsx` | Operator | Sidebar: Purchasing > Reorder | purchase.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/procurement/rfqs` | `(app)/procurement/rfqs/page.tsx` | Operator | Sidebar: Purchasing > Quotations (RFQ) | purchase.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/procurement/rfqs/[id]` | `(app)/procurement/rfqs/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | purchase.view | both | **Not verified** in a browser: no record in the seed, no browser test (API: `tests/api/rfq-routes.test.ts`) |
| `/product` | `(site)/product/page.tsx` | Public website | Website navigation / footer | none | both | Renders (signed out) |
| `/product/[slug]` | `(site)/product/[slug]/page.tsx` | Public website | Opened from its list / a link carrying the id | none | both | Not crawled individually; unknown slug gives the 404 page; `tests/site/website.test.ts` |
| `/r/[code]` | `r/[code]/page.tsx` | Guest (token in the link) | Opened from its list / a link carrying the id | none (valid token) | hosted only (`guestQr` / `growth` off on desktop: 404) | Unknown code still shows "A friend invited you" (see R-3); real flow: `e2e/growth.spec.ts` GROWTH-006 |
| `/recipes` | `(app)/recipes/page.tsx` | Operator | Sidebar: Menu > Recipes | recipe.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/recipes/[id]` | `(app)/recipes/[id]/page.tsx` | Operator | Opened from its list / a link carrying the id | recipe.view | both | Renders with a real record (Owner, id from the list API) |
| `/recover` | `recover/page.tsx` | Account (no session needed) | Sign-in screen links / e-mailed or copied link | none | both | Renders (signed out) |
| `/recover/support` | `recover/support/page.tsx` | Account (no session needed) | Sign-in screen links / e-mailed or copied link | none | both | Renders (signed out) |
| `/reports` | `(app)/reports/page.tsx` | Operator | Sidebar: Insights > Reports | any of the report permissions | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, store); signed out: to sign-in |
| `/reservations` | `(app)/reservations/page.tsx` | Operator | Sidebar: Operations > Reservations | reservation.manage | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, captain); signed out: to sign-in |
| `/resources` | `(site)/resources/page.tsx` | Public website | Website navigation / footer | none | both | Renders (signed out) |
| `/resources/release-notes` | `(site)/resources/release-notes/page.tsx` | Public website | Website navigation / footer | none | both | Renders (signed out) |
| `/security` | `(site)/security/page.tsx` | Public website | Website navigation / footer | none | both | Renders (signed out) |
| `/set-password` | `set-password/page.tsx` | Account (no session needed) | Sign-in screen links / e-mailed or copied link | none | both | Renders (signed out) |
| `/settings/backups` | `(app)/settings/backups/page.tsx` | Operator | Sidebar: Admin > Backups | outlet.manage | both | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/settings/cloud-sync` | `(app)/settings/cloud-sync/page.tsx` | Operator | Sidebar: Admin > Cloud sync | outlet.manage | hosted only (`cloudSync` is off on desktop: 404) | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/settings/departments` | `(app)/settings/departments/page.tsx` | Operator | Sidebar: Admin > Departments | master.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, store); signed out: to sign-in |
| `/settings/integrations` | `(app)/settings/integrations/page.tsx` | Operator | Sidebar: Admin > Integrations | integration.manage | both | Renders, data loads, no failed API call (owner, admin, area); signed out: to sign-in |
| `/settings/organization` | `(app)/settings/organization/page.tsx` | Operator | Sidebar: Admin > Organization | any of org.manage, outlet.manage | both | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/settings/outlets` | `(app)/settings/outlets/page.tsx` | Operator | Sidebar: Admin > Outlets | any of org.manage, outlet.manage | both | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/settings/printers` | `(app)/settings/printers/page.tsx` | Operator | Sidebar: Admin > Printers & drawer | any of outlet.manage, payment.take | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier); signed out: to sign-in |
| `/settings/purchasing` | `(app)/settings/purchasing/page.tsx` | Operator | Sidebar: Admin > Purchasing rules | org.manage | both | Renders, data loads, no failed API call (owner); signed out: to sign-in |
| `/settings/terminals` | `(app)/settings/terminals/page.tsx` | Operator | Sidebar: Admin > Terminals | outlet.manage | both | Renders, data loads, no failed API call (owner, admin, area, manager); signed out: to sign-in |
| `/setup` | `(app)/setup/page.tsx` | Operator | Sidebar: Admin > Restaurant setup | org.manage | both | Renders, data loads, no failed API call (owner); signed out: to sign-in |
| `/solutions` | `(site)/solutions/page.tsx` | Public website | Website navigation / footer | none | both | Renders (signed out) |
| `/staff` | `(app)/staff/page.tsx` | Operator | Sidebar: People > Staff | staff.manage | both | Renders, data loads, no failed API call (owner, admin, area); signed out: to sign-in |
| `/staff/attendance` | `(app)/staff/attendance/page.tsx` | Operator | Sidebar: People > Attendance | signed in | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, captain, store); signed out: to sign-in |
| `/staff/checklists` | `(app)/staff/checklists/page.tsx` | Operator | Sidebar: People > Checklists | task.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/staff/leave` | `(app)/staff/leave/page.tsx` | Operator | Sidebar: People > Leave | signed in | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, captain, store); signed out: to sign-in |
| `/staff/roster` | `(app)/staff/roster/page.tsx` | Operator | Sidebar: People > Roster | signed in | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, captain, store); signed out: to sign-in |
| `/staff/tasks` | `(app)/staff/tasks/page.tsx` | Operator | Sidebar: People > Tasks | task.view | both | Renders, data loads, no failed API call (owner, admin, area, manager, kitchen, store); signed out: to sign-in |
| `/t/[token]` | `t/[token]/page.tsx` | Guest (token in the link) | Opened from its list / a link carrying the id | none (valid token) | hosted only (`guestQr` / `growth` off on desktop: 404) | Bad token handled ("This QR code isn't working"); real flow: `e2e/storefront.spec.ts`, `qr-transaction.spec.ts` (passed 2026-11-12) |
| `/t/[token]/cart` | `t/[token]/cart/page.tsx` | Guest (token in the link) | Opened from its list / a link carrying the id | none (valid token) | hosted only (`guestQr` / `growth` off on desktop: 404) | `e2e/storefront.spec.ts` SF-001 (passed 2026-11-12) |
| `/t/[token]/checkout` | `t/[token]/checkout/page.tsx` | Guest (token in the link) | Opened from its list / a link carrying the id | none (valid token) | hosted only (`guestQr` / `growth` off on desktop: 404) | `e2e/storefront.spec.ts` SF-001 (passed 2026-11-12) |
| `/tables` | `(app)/tables/page.tsx` | Operator | Sidebar: Operations > Floors & tables | any of outlet.manage, order.view, reservation.manage | both | Renders, data loads, no failed API call (owner, admin, area, manager, cashier, kitchen, captain); signed out: to sign-in |
| `/tables/scan` | `(app)/tables/scan/page.tsx` | Operator | Floors & tables > Scan | any of outlet.manage, order.view, reservation.manage | both | Renders, data loads, no failed API call (owner, manager); signed out: to sign-in |
| `/terms` | `(site)/terms/page.tsx` | Public website | Website navigation / footer | none | both | Renders (signed out) |
| `/u/[token]` | `u/[token]/page.tsx` | Guest (token in the link) | Opened from its list / a link carrying the id | none (valid token) | hosted only (`guestQr` / `growth` off on desktop: 404) | Bad token handled; real flow: `e2e/growth.spec.ts` GROWTH-005 |
| `/verify-email` | `verify-email/page.tsx` | Account (no session needed) | Sign-in screen links / e-mailed or copied link | none | both | Renders (signed out) |
