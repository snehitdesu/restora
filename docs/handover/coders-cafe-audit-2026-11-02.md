# RESTORA + Coders' Cafe: feature, data and acceptance audit (2026-11-02)

Evidence only. Code at `d7f739d` plus the uncommitted working tree of 2026-11-02 (see `deployment-gate-2026-11-02.md`).
Nothing was imported into a real installation, deployed, merged or published.

Evidence keys:

| Key | Meaning |
|---|---|
| **E2E** | browser end-to-end on a production build, CI run 41370394891 on `d7f739d`: SQLite 141/141, PostgreSQL 141/141, acceptance 7/7, investor 4/4 |
| **DE2E** | desktop E2E on the packaged Windows app, same run |
| **PKG** | packaged-app checks on Windows, same run, 42/42 |
| **SVC** | service / API tests against a real database (CI SQLite 3,090 passed, PostgreSQL full 3,006 passed; local groups today) |
| **ACC** | `scripts/ops/coders-cafe-acceptance.ts`, today, disposable SQLite, real first run + real API route handlers: **26/26 checks passed**; rerun on the final working tree (F1 + F2 fixes) with the Menu-screen import, adjustments, waste with stock, a stock count and ledger consistency added: **31/31 passed** |
| **REH** | `scripts/ops/desktop-backup-rehearsal.ts`, today, 2 runs, passed |

## 1. Coders' Cafe data: source → database → API

Source = `prisma/coders-cafe/source/coders_cafe_recipes.json` (sha256 `4c6191aa…`, verified) + the decisions in
`review.ts`, counted by ACC itself, not by the importer. Database = after the real desktop first run. API = read back
with the owner's session through the real route handlers.

| Data | Source | Database | API | Missing | Duplicates | Conflicts / notes | Status |
|---|---:|---:|---:|---:|---:|---|---|
| Menu categories | 16 | 16 | 16 | 0 | 0 | The older board transcription (`prisma/coders-cafe/menu.ts`) has 8 categories / 64 items: see finding F1 | PASS |
| Menu items (dishes × sizes) | 116 dishes, 149 priced lines | 149 | 149, each at the source price and 5 % | 0 | 0 | 4 hot-drink prices replaced by the owner's board prices (decision 2 Nov); wings 5 vs 6 pc and fries 6 vs 9 mm still open | PASS |
| Sizes / add-ons | sizes are separate lines; 8 add-on lines | separate items; 8 add-on items | — | 0 | 0 | No variants or modifier groups in this data: an add-on (e.g. extra cheese) is its own item and can be sold without a pizza | PASS (by design) |
| GST | 5 % on every item, on top | 149 at 5 % | 149 at 5 % | 0 | — | No GSTIN / legal name set: invoices are UNREGISTERED (findings F2, F3) | PARTIAL |
| Batch recipes | 43 (chef OK 18) | 43: 18 approved, 25 draft | 192 recipes in total (43 + 149) | 0 | 0 | Drafts carry their reason | PASS |
| Dish recipes | 149 (approved when chef OK and all its batch recipes OK: 25) | 149: 25 approved, 124 draft | as above | 0 | 0 | Chef review of the 149 lines: OK 123, AMBIGUOUS 9, UNMARKED 13, X 4 | PASS (data as reviewed) |
| Recipe lines | 1,065 dish components − chef strikes = 1,008; 303 batch; 479 packaging; **1,790** | 1,790 | — | 0 | — | 0 lines without a material; 0 recipes without lines; 0 items without a recipe | PASS |
| Materials | 120 file + 1 chef (palm oil) + 8 packaging + 43 prepared = **172** | 172 | 172 | 0 | 0 names, 0 SKUs | Used by no recipe: citric acid and green chilli sauce (also unused in the owner's file), parcel box / cover / tape (no per-order rule supplied) | PASS |
| Units | kg→g, L→ml | 6 units, 2 conversions | — | 0 | 0 | — | PASS |
| Suppliers | 3 | 3, all PENDING | 3 | 0 | 0 | GSTINs pass the checksum; buying is blocked until the owner approves each | PASS (pending approval) |
| Supplier prices | 11 | 11 | — | 0 | 0 | per base unit | PASS |
| Opening stock | 11 usable rows of the 31/10/26 sheets | 11 ledger rows | 11 stock rows | 0 | 0 | Only 11 of 172 materials have stock; other sheet rows lack units or are unclear (reconciliation doc) | PARTIAL |
| Packaging rules | 2 tissues + spoon + fork per sellable item; + 2 + 2 sachets per pizza | on 141 items; sachets on 28 pizza lines (= 479 lines) | — | 0 | — | Tissue and chilli-sachet unit prices unknown; parcel items not deducted | PARTIAL |
| Tables | T01–T10 | T01–T10 | 10 | 0 | 0 | random QR tokens (QR ordering is off on desktop) | PASS |
| Restaurant profile | name entered at first run | "Coders' Cafe", outlet CC01 | — | legal name, GSTIN | — | "MKTC FOODS" vs "Puzzle Bistro" on supplier invoices | BLOCKED (owner) |

UI: the desktop E2E (DE2E) checks in the packaged app that the first run lands on the dashboard without a warning,
that `/api/menu` returns 149 items in 16 categories at the expected prices and 5 %, and finds a dish with the menu
screen's search. Recipes, materials, suppliers, stock and tables were counted through the API (ACC), not on screen.

## 2. Acceptance run (ACC), exact numbers

Dish: **65 BBQ Chicken Wings, 5 pc, ₹210** (chef OK, recipe APPROVED). Dine-in at T01, quantity 2.

| Step | Result |
|---|---|
| Order (POST /api/orders) | ₹420 + 5 % ₹21.00 = **₹441.00** (expected ₹441.00) |
| Kitchen | one KOT, 2 × the dish, NEW → ACCEPTED → PREPARING → READY → SERVED |
| Stock before payment | no ledger rows (consumption is recorded at payment) |
| Payment | cash ₹441 verified, order PAID |
| Bill / invoice / receipt | invoice `CC01/2627/00001`, supply UNREGISTERED, printed `Tax 5% Rs.21.00` (with today's receipt fix) |

Stock deduction (base units; start = the opening stock, or 0 where none was counted):

| Material | Unit | Start | Expected | Actual | End |
|---|---|---:|---:|---:|---:|
| Chicken wings (split) | g | 28,000 | 450 | 450 | 27,550 |
| Ginger-garlic paste | g | 0 | 8 | 8 | −8 |
| Salt | g | 0 | 5.4 | 5.4 | −5.4 |
| Black pepper powder | g | 0 | 1.8 | 1.8 | −1.8 |
| Cornflour | g | 0 | 36 | 36 | −36 |
| Maida (refined flour) | g | 0 | 22 | 22 | −22 |
| Refined sunflower oil | ml | 0 | 54 | 54 | −54 |
| BBQ sauce, bulk | g | 0 | 54 | 54 | −54 |
| Honey | g | 0 | 8 | 8 | −8 |
| Paper tissue | pc | 0 | 4 | 4 | −4 |
| Wooden spoon | pc | 0 | 2 | 2 | −2 |
| Wooden fork | pc | 0 | 2 | 2 | −2 |

12 SALE_CONSUMPTION ledger rows. Expected values come from the source recipe (batch recipes scaled by their yield,
chef edits applied, packaging rule), not from the importer.

| Check | Result |
|---|---|
| Retry the same order request, the same payment request, verify again | same order, same payment, 1 KOT, 1 payment, ledger rows 12 → 12 (no second deduction) |
| Reports for the day | DAILY_SALES 1 order, gross ₹420, taxes ₹21, total ₹441; ITEM_SALES 2 × wings ₹420; MATERIAL_CONSUMPTION wings 450 g; INVENTORY wings 27,550 g; **TAX_SUMMARY taxable ₹420, total tax ₹0** (finding F2) → after the F2 fix: **taxable ₹420, tax without GSTIN (unclassified) ₹21, total tax ₹21** |
| A dish with a DRAFT recipe (1 Epic Savings 9 pcs, chef AMBIGUOUS) | sold and PAID, **0** stock rows |
| Cancel an unpaid order | needs the password again (403 ReauthRequired), then cancelled; 0 stock rows |
| Kitchen void, "food was made" | **refused** (422 "Cannot waste … only −8 on hand"): a dish's waste is written off only when every ingredient is in stock; nothing written (finding F4) |
| Kitchen void, "food not made" | manager removes the line; 0 stock rows |
| GRN from Zomato Hyperpure (PENDING) | refused: "awaiting approval: buying from an unapproved vendor is blocked" |
| GRN after a **simulated** owner approval (scratch database only) | 1,000 ml olive oil: 3,000 → 4,000 ml; posting again adds nothing |
| Backup → restore of the resulting state | stock per material, the paid order, 149 items and 1,790 recipe lines identical; integrity ok |

Added in the rerun on the final working tree (31/31; scratch database only):

| Step | Result (base units) |
|---|---|
| Menu-screen import (desktop) on the imported restaurant | 200, imported false, all 13 record kinds created 0 / updated 0, counts unchanged; hosted edition 404 |
| Stock adjustments (FOUND, test stock) | the 11 unstocked ingredients and packaging of the wings dish +5,000 each, exactly (e.g. ginger-garlic paste −8 → 4,992; cornflour −36 → 4,964; paper tissue −4 → 4,996); the same Idempotency-Key again posts nothing (11 rows); −10,000,000 refused ("Insufficient stock … 4992 on hand") |
| Kitchen void, food was made, ingredients now in stock | 12 WASTAGE rows = 1 portion of the recipe: wings 27,550 → 27,325 (225); ginger-garlic 4; salt 2.7; pepper 0.9; cornflour 18; maida 11; oil 27; BBQ sauce 27; honey 4; tissue 2; spoon 1; fork 1. A repeat → 404, nothing written |
| Stock count, chicken wings | book 27,325, counted 27,075 → one COUNT_ADJUSTMENT −250; stock 27,075; approving again → 422, nothing written |
| Ledger consistency | API stock = Σ ledger for all 22 materials with movements; each touched material = opening sheet − sale + adjustment − waste + GRN − count from the sources (wings 28,000 − 450 − 225 − 250 = 27,075; olive oil 3,000 + 1,000 = 4,000; ginger-garlic 0 − 8 + 5,000 − 4 = 4,988 …). Ledger by type: OPENING_BALANCE 11 rows +181,500; SALE_CONSUMPTION 12 −647.2; OTHER_ADJUSTMENT 11 +55,000; PURCHASE_RECEIPT 1 +1,000; WASTAGE 12 −323.6; COUNT_ADJUSTMENT 1 −250 |

## 3. Import safety (ACC + SVC)

| Requirement | Result | Evidence |
|---|---|---|
| Transactional | the menu / recipe / material / supplier / table part is one transaction; opening stock follows, replay-safe | `codersCafeData.ts`; ACC |
| A failure leaves nothing | injected failure mid-import: menu items, recipes, lines, materials, suppliers, tables, ledger, units all **0**; retry imports all 149 | ACC; `tests/db/coders-cafe-data.test.ts` |
| Idempotent | a second import adds nothing (opening stock: 0 posted, 11 replayed) | ACC; SVC |
| No mixing or overwriting | refuses a restaurant that already has a menu; the old starter refuses too (409) | ACC |
| Drafts stay drafts | 124 dish and 25 batch recipes stay DRAFT, each with its reason; drafts deduct nothing | ACC |
| Setup not falsely completed | completed only after a successful import; a failed import reports the error and leaves setup open | `desktop/runtime/firstRun.ts`; `tests/desktop/first-run-starter.test.ts` |
| Import report | counts only (materials, recipes approved / draft, items, suppliers, tables, opening stock posted / replayed); no per-record created / skipped / conflict list; the conflicts are documented in `coders-cafe-data-reconciliation.md` → after the F1 fix: per kind of record created / updated (always 0) / skipped / conflicts (named) / failed (named), plus the data's open questions; GET /api/menu/starter previews it without writing; any conflict refuses the whole import | PASS (local) |
| Rehearsal before production | `scripts/ops/coders-cafe-acceptance.ts <empty folder>` (refuses a non-empty folder) | ACC |

## 4. Findings

| # | Finding | Kind | Evidence |
|---|---|---|---|
| F1 | Two different "Coders' Cafe menus". The first run (box ticked) imports the reviewed data (149 items, recipes, stock, suppliers). The Menu screen's **"Import the Coders' Cafe menu"** button (POST /api/menu/starter, shown whenever the menu is empty, e.g. after unticking the box) imports the **older board transcription: 64 items, 8 categories, no recipes, stock or suppliers**. **Fixed in the working tree (uncommitted):** the route runs the reviewed importer (desktop only), with a preview, a refusal on any conflict and a per-record report; the button text comes from that preview. | Code / data conflict | `src/server/services/starterMenu.ts`, `src/features/backoffice/menu.tsx`; DE2E expects 64 → `tests/api/coders-cafe-menu-import.test.ts` 8/8 (watched failing on HEAD) |
| F2 | With 5 % charged and no GSTIN, the invoice is UNREGISTERED: the **tax summary reports ₹0 tax** for ₹21 collected, and **the accounting export fails**: "Voucher CC01/2627/00001 does not balance" (receivable ₹441, sales ₹420, no line for the ₹21). Also found: such a refund's credit note put the refunded tax into its taxable value. **Fixed in the working tree (uncommitted):** the tax is frozen as unclassified tax (never GST) on invoices, lines and credit notes and carried into the tax summary, reports, vouchers (own ledger), reconciliation and warnings; direct sync waits for the accountant's ledger mapping. The GSTIN / treatment decision stays with the owner / accountant. | Code + configuration | ACC; runtime probe of `buildVouchers` → `tests/domain/tax-without-gstin.test.ts` 10/10 (watched failing first) |
| F3 | Printed receipts showed CGST / SGST without a GSTIN and split the tax in floating point. | Code (fixed, uncommitted) | `escpos.ts`; 4 regression tests |
| F4 | Opening stock covers 11 of 172 materials: sales drive balances negative, and a "food was made" void is refused for any dish with an unstocked ingredient. | Data | ACC |
| F5 | 124 of 149 dishes have DRAFT recipes and deduct no stock until the chef approves them. | Data (chef) | ACC |
| F6 | Packaging prices missing (tissue, chilli sachet, parcel items): food cost understated. | Data (owner) | reconciliation doc |

## 5. Feature matrix

Status: PASS (runtime evidence, no open defect) · PARTIAL · FAIL · NOT VERIFIED (no runtime evidence) · NOT APPLICABLE
(the desktop edition answers 404 for it, or you excluded it). "Desktop deferred" = cloud sync, guest QR ordering,
online payment gateways, growth, ordering platforms, phone apps, provider webhooks / cron (`src/lib/edition.ts`).

| Feature | Implemented | Runtime verified | Evidence | Status | Remaining issue |
|---|---|---|---|---|---|
| Owner login / logout | yes | yes | E2E login, session; PKG; ACC | PASS | — |
| Staff login, PIN terminals | yes | yes | PKG (4 roles sign in); E2E staff-mobile (hosted) | PASS | phone apps not on desktop |
| Roles and permissions | yes | yes | E2E rbac; SVC auth-matrix; PKG; ACC (re-auth) | PASS | — |
| Users: create, edit, deactivate | yes | yes | E2E rbac, staff-mobile; SVC auth | PASS | — |
| Sessions, re-auth for sensitive actions | yes | yes | E2E session, reauth; ACC | PASS | — |
| Password recovery | yes | yes | E2E password-lifecycle (hosted e-mail flow); SVC owner-recovery (desktop codes) | PARTIAL | e-mail delivery needs a provider on hosted; desktop relies on recovery codes |
| Restaurant profile | yes | yes | E2E quality-sweep, reauth | PASS | Coders' Cafe legal name / GSTIN not set |
| GST configuration (GSTIN, series) | yes | yes | SVC finance-p4 | PARTIAL | not configured for Coders' Cafe (F2) |
| Menu / recipe / stock CSV import | yes | yes | SVC bulk-import; E2E expiry-import | PASS | — |
| Tables and floors | yes | yes | E2E floor-ops; ACC | PASS | — |
| Opening stock | yes | yes | ACC; PKG | PASS | data incomplete (F4) |
| Setup completion / onboarding | yes | yes | DE2E; SVC first-run | PASS | — |
| Coders' Cafe first-run import | yes | yes | ACC 26/26; DE2E; SVC | PASS | — |
| Coders' Cafe starter button (Menu screen) | yes | yes | DE2E (old code); SVC + UI + ACC (fix) | PASS (local, uncommitted) | F1 fixed: imports the reviewed data; desktop E2E updated, not run here |
| Menu categories, items, prices | yes | yes | E2E catalog; ACC | PASS | — |
| Variants, portion sizes | yes | yes | E2E catalog, modifiers | PASS | not used by the Coders' Cafe data |
| Modifiers / add-ons | yes | yes | E2E modifiers | PASS | Coders' Cafe add-ons are standalone items |
| Availability, outlet overrides | yes | yes | SVC menu; E2E catalog | PASS | — |
| Recipe association | yes | yes | ACC | PASS | — |
| Menu search, POS visibility | yes | yes | E2E search, pos; DE2E | PASS | — |
| Orders: dine-in, takeaway, delivery channel | yes | yes | E2E pos, order-lifecycle; ACC | PASS | — |
| Table transfer, merge, split bill | yes | yes | E2E floor-ops, split-billing | PASS | — |
| Order edits, rounds, firing | yes | yes | E2E pos, floor-ops; SVC | PASS | — |
| Discounts (tax after discount) | yes | yes | SVC finance-p4, bill-printing | PASS | — |
| Tax on orders and bills | yes | yes | ACC; SVC | PASS | calculation correct; configuration F2 |
| Printed receipt tax lines | yes | yes | local tests | FAIL on `d7f739d` | fixed in the working tree (F3) |
| Cancel (re-auth) and kitchen void | yes | yes | ACC; PKG | PASS | void "made" blocked by F4 |
| Payments: cash, card, counter UPI (merchant-app confirmation), split, partial | yes | yes | E2E payment; PKG; ACC; UI test | PASS | — |
| Duplicate order / payment prevention | yes | yes | ACC retries; SVC kot-concurrency | PASS | — |
| KOT creation and station routing | yes | yes | E2E kitchen-integration; SVC KDS group | PASS | — |
| Kitchen states, ready back to POS | yes | yes | ACC; PKG; SVC | PASS | — |
| Duplicate KOT prevention | yes | yes | ACC; SVC | PASS | — |
| KDS lost-connection banner, retry | yes | yes | UI test kitchen-board | PASS | — |
| Physical KDS screen | — | no | — | NOT VERIFIED | no hardware |
| Materials, units, conversions | yes | yes | ACC | PASS | — |
| Stock balances, ledger | yes | yes | ACC | PASS | — |
| Recipe consumption, exactly once | yes | yes | ACC | PASS | — |
| Draft recipes deduct nothing | yes | yes | ACC | PASS | 124 drafts (F5) |
| GRN | yes | yes | ACC | PASS | suppliers PENDING |
| Purchase orders, indents, RFQs, reorder | yes | yes | E2E procurement-queue, purchasing-rules, inventory-procurement | PASS | not run with Coders' Cafe data |
| Vendor bills, payments, dues | yes | yes | E2E inventory-procurement; SVC | PASS | — |
| Transfers, issues, production | yes | service only | SVC | PASS | single outlet |
| Stock counts, variance | yes | service only | SVC | PASS | — |
| Wastage, adjustments | yes | yes | SVC; API tests; ACC | PASS | F4 |
| Inventory reports | yes | yes | ACC | PASS | negative balances where stock is missing |
| Batch / sub-recipes, yield scaling | yes | yes | ACC | PASS | — |
| Recipe approval / draft | yes | yes | ACC; SVC | PASS | chef approvals pending |
| Food cost, menu profitability | yes | yes | E2E costing | PASS | packaging prices missing (F6) |
| Bills, invoices, credit notes | yes | yes | SVC finance-p4; ACC | PASS | — |
| Refunds | yes | yes | PKG; E2E payment | PASS | — |
| Cash drawer, petty cash, money desk | yes | yes | E2E money-desk | PASS | — |
| Expenses | yes | yes | E2E finance | PASS | — |
| GST tax summary | yes | yes | ACC; SVC | PASS (local, uncommitted) | F2 fixed: ₹21 shown as tax without GSTIN (unclassified); GSTIN decision open (owner / accountant) |
| Accounting export | yes | yes | ACC probe; SVC | PASS (local, uncommitted) | F2 fixed: balances, own ledger + warning; direct sync waits for the ledger mapping |
| Sales / revenue reports | yes | yes | ACC | PASS | — |
| Reconciliation | yes | service only | SVC | PASS | gateway parts not on desktop |
| Customers, history | yes | yes | E2E guests | PASS | — |
| Loyalty points | yes | service only | SVC | PASS | — |
| Guest QR ordering, storefront | yes | yes (hosted) | E2E storefront, qr-transaction | NOT APPLICABLE | desktop deferred |
| Coupons, campaigns, referrals | yes | yes (hosted) | E2E growth | NOT APPLICABLE | desktop deferred |
| Ordering platforms, gateway integrations | yes | mock / contract | E2E integrations | NOT APPLICABLE | desktop deferred |
| SBI UPI | stub | — | `sbi-upi-fail-closed` | NOT APPLICABLE | excluded by the owner; stays disabled |
| Reports (40), date filters | yes | yes | ACC; SVC | PASS | — |
| Analytics, dashboard, menu engineering | yes | yes | E2E analytics, dashboard | PASS | — |
| Exports | yes | service only | SVC export-jobs, export-lifecycle, export-security | PASS | — |
| Reservations | yes | yes | E2E reservations | PASS | — |
| Staff ops: attendance, roster, leave, tasks | yes | yes | E2E staff-ops | PASS | — |
| Notifications | yes | service only | SVC notification-safety | PASS | — |
| Audit log, anomalies | yes | yes | PKG (audit names the manager); SVC | PASS | — |
| Printing logic: receipts, KOT, Windows printers, print agent | yes | yes | PRINT group; post-fix suites | PASS | F3 fix uncommitted |
| Physical receipt printer, cash drawer | — | no | — | NOT VERIFIED | no hardware |
| Inventory labels | yes | yes | API tests | PASS | — |
| Windows installer (NSIS) | yes | no | — | NOT VERIFIED | not built in CI; no clean PC; RC5 predates the import |
| First launch, database initialisation | yes | yes | PKG; DE2E | PASS | — |
| Migrations with verified pre-migration backup | yes | yes | PKG | PASS | — |
| Backup / restore | yes | yes | PKG; REH; ACC | PASS | — |
| Updates (install over a previous release) | yes | data upgrade only | PKG | PARTIAL | NSIS over-install not run; no auto-update (by design) |
| Restart, crash recovery | yes | yes | PKG (Windows) | PASS | — |
| Windows packaging (fuses, integrity) | yes | yes | PKG 42/42 | PASS | unsigned |
| macOS packaging | yes | yes | CI 41/43 | FAIL | harness fix prepared; not in café scope |
| Input validation, body limits | yes | yes | SVC json-bounds; E2E quality-sweep | PASS | zod advisory mitigated (D-27) |
| Database isolation | yes | desktop yes | PKG; tests | PARTIAL | hosted guard uncommitted; Vercel variables unknown |
| Secrets | yes | desktop yes | PKG (DPAPI) | PARTIAL | hosted secrets not visible |
| Rate limiting | yes | yes | SVC | PASS | — |
| Monitoring / alerts | yes | desktop yes | PKG (logs, backup banner) | PARTIAL | hosted alerts not configured |
| Website and RC5 downloads | yes | locally | site tests 12 + 14; download routes | PARTIAL | RC5 not hosted; deployed site behind Vercel login |
| Cloud sync, phone apps, webhooks / cron | yes | yes (hosted) | E2E | NOT APPLICABLE | desktop deferred |
