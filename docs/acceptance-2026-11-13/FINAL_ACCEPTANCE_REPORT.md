# RESTORA final acceptance report

Date 2026-11-13. Code: branch `feat/password-recovery`, `ee26210` plus the acceptance fixes in this commit (1.0.0-rc.6).
Environment: this Windows 11 laptop, isolated test databases only (per-run SQLite files; a disposable PostgreSQL 16 on
127.0.0.1 with its data in the job's temp folder, deleted afterwards). Production (`restora-website` on Antideploy),
the Coders' Cafe installation and its data were not touched, read or deployed to.

## Decision: **NO-GO**

RESTORA is not accepted as a restaurant operating system for release. Reasons, in order:

1. **Two required acceptance areas are not implemented.** Token numbers (daily reset, business-day boundary, one
   number per order) and the bill-template editor (journey 8) do not exist. The implementation phase is frozen, so they
   are recorded as FAILED, not built.
2. **No real-user (Fable Engage) session has been run.** The tester kit is ready (`FABLE_TESTER_KIT.md`). The
   usability and accessibility findings below come from engineering walkthroughs and automated scans, **not** from
   real users.
3. **Open P0 blockers from the 2026-11-13 audit are unchanged.** There is no Owner on the hosted restaurant (B-01).
   No hosted restore has been rehearsed with the provider (B-02). The desktop release is NO-GO (B-03). CI does not run
   (B-04). Support key custody is unconfirmed (B-05).
4. **Hardware is not signed off.** The physical receipt printer and cash drawer have not been tested (B-20).

Automated technical verification is strong: see section 5. It does not outweigh items 1–4.

## 1. Core acceptance journeys

Status: **PASS** = driven end to end in a real browser on the production build, effects read back. **PASS (service)**
= proven by integration tests against the real services, not driven on screen. **FAIL** = not met.
**PENDING-USER** = awaiting the Fable Engage sessions.

| # | Journey | Automated status | Evidence | Real-user |
|---|---|---|---|---|
| 1 | Owner setup and restaurant configuration | PASS (service + desktop) | `tests/integration/setup-complete-workflow.test.ts`, `tests/auth/bootstrap.test.ts`, desktop first-run E2E | PENDING-USER (O-1, O-2) |
| 2 | Menu items and modifiers | PASS (items, modifier rules); categories / modifier groups created on screen UNVERIFIED (B-21) | MENU-001, MOD-001..003 | PENDING-USER (O-3, O-4) |
| 3 | Create a table and start an order | PASS (order on a table); creating a table on screen UNVERIFIED (B-21) | POS-001, MOB-001, FLOW-001 | PENDING-USER (M-1) |
| 4 | Confirm an order and receive a token | **FAIL (partial)**: the order is confirmed and the kitchen ticket gets a KOT number, but there is no customer token (section 2) | POS-001..003, TOK-01..07 | PENDING-USER (C-1) |
| 5 | Display the token in KDS | PASS for the KOT number | POS-001, TOK-06 | PENDING-USER (K-1, K-5) |
| 6 | Update kitchen preparation status | PASS | FLOW-001, CK-001, `kot-lifecycle-timestamps` | PENDING-USER (K-2, K-3) |
| 7 | Generate and print the bill | PASS (simulated printer); physical printer not signed off | BILL-001, INT-001, BILL-ACC-01 | PENDING-USER (C-2) |
| 8 | Change the bill template and preview it | **FAIL: not implemented** | section 3 | Expected FAIL (O-7) |
| 9 | Reprint an existing bill | PASS | INT-001, `bill-printing`, BILL-ACC-03 (after fix ACC-D1) | PENDING-USER (C-5) |
| 10 | Accept payments | PASS | PAYMENT-001..005, QR-001, CK-001 | PENDING-USER (C-3) |
| 11 | Split billing | PASS | SPLIT-001..003, FLOOR-001, QR-004 | PENDING-USER (C-4) |
| 12 | Authorized refund | PASS | REFUND-001, ANA-001 | PENDING-USER (M-3, C-6) |
| 13 | Inventory operations | PASS | COUNT-001, TRANSFER-001, ISSUE-001, INV-001, INV-P3-001 | PENDING-USER (M-4, M-5) |
| 14 | RFQs and purchase orders | PASS | RFQ-001, PROC-001, PROC-P3-001, PURCH-RULES-001 | PENDING-USER (O-9) |
| 15 | Staff and permissions | PASS with a known defect: a Cashier can read finance (B-11) | RBAC-001..004, PWD-001..006, ATT/LEAVE/TASK-001 | PENDING-USER (O-5, O-6, M-8) |
| 16 | Reservations | PASS; marking a no-show on screen UNVERIFIED | RES-001..004 | PENDING-USER (M-2) |
| 17 | Reports | PASS | ANA-001/002, FIN-001, REPORT-001, DASHBOARD-001/002 | PENDING-USER (O-8, M-7) |
| 18 | Cash drawer | PASS (software); physical drawer kick not signed off | DRAWER-001, G3-MD-001, INT-001 (simulated kick) | PENDING-USER (C-7, M-6) |

Passed (automated): 2, 3, 5, 6, 7, 9–18 with the caveats shown. Failed: 4 (token part), 8.

## 2. Token-number acceptance

RESTORA has no customer token. Three different identifiers are in use for one order:

- the **KOT number** on the kitchen ticket and the KDS ("KOT 17");
- the **order reference**, the last six characters of the order id, on the POS toast, the bill and the receipt
  ("Order #K3F9QZ");
- the **invoice number** once paid ("HYD/2627/00042").

The tests are in `tests/acceptance/token-and-bill.test.ts`. They passed on SQLite and on PostgreSQL (section 5).

| Criterion | Result | Detail |
|---|---|---|
| Sequential numbering | PASS (KOT) | Strictly increasing per outlet. Gap-free on SQLite. On PostgreSQL a rolled-back order may leave a gap, by design (TOK-01) |
| Daily reset | **FAIL** | Numbers never reset (TOK-GAP-2) |
| Business-day boundary | **FAIL** | No business-day concept for numbering; numbering simply continues after midnight (TOK-GAP-2) |
| Concurrent confirmations | PASS | 10 concurrent: all numbers distinct, none lost (TOK-02). 20-way stress in `tests/db/kot-concurrency.test.ts` |
| Cancelled orders | PASS | A cancelled order's number is never reused (TOK-03) |
| Reprints | PASS | Same number, marked `*** REPRINT ***`, reason required, no new ticket (TOK-04) |
| Multiple order types | PASS (one series) | Takeaway and delivery share the series and are labelled (TOK-05) |
| One token per order | **FAIL** | One order gets one KOT per kitchen station and one per round (TOK-GAP-1), so a guest cannot be given one number |
| Search and KDS consistency | PARTIAL | The KDS shows the ticket's own number (TOK-06). Search finds an order by its reference or invoice number, **not** by its KOT number |
| Token vs invoice separation | PASS | Separate series; paying changes neither (TOK-07) |
| Per-restaurant numbering on hosted | **FAIL (defect ACC-D3)** | On PostgreSQL every outlet of every restaurant on the server shares one sequence (`kot_number_seq`). A hosted restaurant's ticket numbers jump with other restaurants' orders, and it can infer their volume (TOK-GAP-3). The desktop (SQLite) numbers each outlet from 1 |

## 3. Bill-editor acceptance

There is no bill-template editor. The receipt layout is fixed in `src/integrations/printer/escpos.ts`. The paper
width (58 / 80 mm) and characters per line are set per printer.

| Criterion | Result |
|---|---|
| All supported paper formats | PASS: 58 mm / 32 columns and 80 mm / 48 columns, ESC/POS and Windows page (BILL-ACC-01, `printer-html`) |
| Header and footer editing | **FAIL: not implemented** ("Thank you!" is hard-coded) |
| Field visibility | **FAIL: not implemented** |
| Field ordering | **FAIL: not implemented** |
| Tax and discount presentation | PASS: CGST/SGST split from the frozen invoice, IGST, unregistered tax, discount line (BILL-ACC-01, `bill-printing`) |
| Long item names | PASS **after fix ACC-D2** (wrapped, no longer cut off) |
| Modifiers | PASS **after fix ACC-D2** (shown, wrapped). Modifier prices are not itemised; they are included in the line total |
| Different payment methods | PASS: CASH / CARD / UPI each printed (BILL-ACC-01); split shares and refunds shown |
| Live preview | **FAIL: not implemented** (there is a print preview of the bill page, not of a template) |
| Template save and restore | **FAIL: not implemented** |
| Historical invoice preservation | PASS **after fix ACC-D1**. Item names, prices and tax were already preserved. The seller's name and address were not (see defects) |
| Reprint behavior | PASS: reason required, audited, marked REPRINT, no payment / invoice / stock / KOT created |
| Printer output | Simulated and Windows-driver paths PASS. **Physical printer not tested** (B-20) |

## 4. Defects found in this phase

| ID | ACC-D1: a reprinted tax invoice shows the restaurant's current name and address, not the issued ones |
|---|---|
| Role / Env | Owner changes Settings → Organization or Outlet; any role reprints. All editions |
| Steps | Pay an order (invoice issued). Change the legal name or the outlet address. Open or reprint the bill |
| Expected | The invoice reproduces what was issued: the seller name and address frozen on `TaxInvoice` |
| Actual | Header showed the new name and address next to the frozen GSTIN and invoice number |
| Evidence | BILL-ACC-03 failed before the fix (assertion on `restaurant.name`) |
| Severity | High (a tax document reprinted with details it was not issued with) |
| Root cause | `buildBill` (src/server/services/bill.ts) took the header from the live organization and outlet, ignoring `TaxInvoice.sellerName` / `sellerAddress` |
| Fix | Once an invoice exists, the bill header uses the invoice's snapshot. Before that, the current details are used |
| Regression | `tests/acceptance/token-and-bill.test.ts` BILL-ACC-03. Outlet name and phone are still live (not part of the snapshot) |

| ID | ACC-D2: long names and modifiers ran off the paper or were cut off |
|---|---|
| Role / Env | Cashier / Kitchen; 58 mm and 80 mm printers |
| Steps | Sell a dish with a long name and a long modifier; print the receipt and the KOT |
| Expected | Every line fits the paper; nothing is cut off |
| Actual | The item name was cut at the column limit. Modifier lines and the outlet name were not wrapped. Double-size lines (restaurant name, KOT items) took 2 columns per character, but were only checked against the single-width limit, so a 30-character name overflowed 58 mm paper |
| Evidence | BILL-ACC-02 failed: a 56-character restaurant name on 32 columns |
| Severity | Medium (unreadable or missing text on paper) |
| Root cause | `receiptDoc` / `kotDoc` used `pad` (truncates) for item lines and did not wrap headers and modifiers. The column count for double-size text was not halved |
| Fix | `amountLines` wraps long item names with the amount on the last line. `bigLines` wraps double-size text at half the width. Modifiers and outlet names are wrapped. Wrapped lines keep their indent |
| Regression | BILL-ACC-02 (receipt and KOT, both widths). `printer-html` and `printing-safety` updated: one asserted a name on a single line |

| ID | ACC-D3: hosted KOT numbers are shared across every restaurant on the server |
|---|---|
| Role / Env | Any; hosted (PostgreSQL) only |
| Expected | Each restaurant (outlet) numbers its own tickets |
| Actual | One global `kot_number_seq`: numbers jump with other tenants' orders, and leak their volume |
| Severity | Medium (privacy between tenants: volume only, no content; usability) |
| Root cause | Migration `20261010100000_kot_number_sequence` chose one sequence to avoid serializable conflicts |
| Fix | **Not fixed** (implementation frozen). Proposed: a per-outlet counter row updated with `UPDATE … RETURNING` (no predicate read), or a sequence per outlet. Belongs with the token feature |
| Regression | TOK-GAP-3 records the current behaviour on both databases |

| ID | ACC-D4: intermittent hydration error on the Roster screen (PostgreSQL browser run) |
|---|---|
| Role / Env | Owner; hosted build on PostgreSQL; tablet 768 × 1024 |
| Steps | QUALITY-001 opens `/staff/roster` as a fresh page load |
| Expected | No console error |
| Actual | Once: "Minified React error #418" (the server-rendered HTML did not match the first client render). The page itself loaded. At the same moment the server logged `/api/staff/roster` as slow (3.25 s) |
| Evidence | Trace and screenshot: `e2e/.results/quality-sweep-responsive-s-f98fa-QUALITY-001-tablet-768x1024-chromium/` (local, not committed) |
| Severity | Low (S3). React recovers by rendering on the client. Not seen in the SQLite run or in 2 reruns |
| Root cause | **Not established.** The roster's date values use the outlet's time zone on both sides. No render-time `window` check or clock is on that screen or in the shell. The run was not near midnight |
| Fix | None yet |
| Regression | QUALITY-001 already guards it. Next step: run the tablet sweep in a loop with the non-minified build to capture the differing node |

Not defects in this sense, but FAILED acceptance: the token feature (section 2) and the bill editor (section 3).

## 5. Technical verification

| Check | Result |
|---|---|
| TypeScript (`tsc --noEmit`) | clean |
| Lint (`next lint`) | no warnings or errors |
| Full Vitest suite, SQLite (286 files) | **3,453 passed, 0 failed, 13 skipped** (exit 0) |
| New acceptance file + printing / billing suites (20 files) | 242 passed |
| Full browser regression, SQLite (production build, Chromium) | **158 passed, 0 failed** (22.5 min), including QUALITY-001/002 |
| Coders' Cafe 30-step acceptance (`playwright.acceptance.config.ts`, UPI bank emulator) | **7 passed** (steps 1–30 + final sweep) |
| Full browser regression, PostgreSQL 16 (production build with the PostgreSQL client, fresh database) | **157 passed, 1 failed** (26.5 min). The failure is QUALITY-001 tablet 768×1024: a React hydration error on `/staff/roster` (ACC-D4). Re-run twice on a fresh database together with the neighbouring viewports: 6 of 6 passed |
| Full Vitest suite, PostgreSQL 16 (fresh database, `migrate deploy`) | **3,354 passed, 0 failed, 112 skipped** (SQLite / desktop-only files); the token tests and `kot-concurrency` ran on PostgreSQL |
| Database migrations | SQLite: the committed history builds every test database. PostgreSQL: 33 migrations applied by `migrate deploy`; `migrate status` up to date; `migrate diff` against the generated schema: "No difference detected"; demo seed OK; 4 append-only triggers present |
| Authentication and authorization | Included in the suites: `tests/auth/*` (19 files), the route authorization sweep, the RBAC browser specs, session / re-auth specs |
| Payment and refund edge cases | Included: idempotent retries, lost responses, over-refund, partial refund, split shares across a restart (PAYMENT-004a/b, SPLIT-003, REFUND-001, `idempotency-refunds`, `payment-recovery`) |
| Token concurrency | TOK-02 + `tests/db/kot-concurrency.test.ts`: PASS on SQLite and PostgreSQL |
| Security review | See 5.2 |
| Backup and restore rehearsal | PASS with limits, see 5.1 |
| Desktop qualification (unpacked build, Electron, scratch data folders) | **15 passed, 0 failed**, see section 9 |

### 5.1 Backup and restore rehearsal (PostgreSQL)

On the disposable PostgreSQL 16: a fresh database, 33 migrations, demo seed (135 tables, 1,179 rows). Each table was
fingerprinted (row count and a checksum over its rows), with the triggers and the applied migrations.

1. Backup: server stopped, data folder copied (134 MB, 41 s).
2. Damage: every menu price set to 1 and the `Reservation` table dropped. The fingerprint confirmed both.
3. Restore: server stopped, data folder replaced by the copy, server started (4 s).
4. Result: all 135 tables identical to the backup (counts and checksums), 4 triggers present, 33 migrations,
   `migrate status` up to date.

Limits: this was a **cold physical copy** on the same PostgreSQL build. This machine has no `pg_dump` / `pg_restore`
(only `initdb`, `pg_ctl`, `postgres`), so a logical dump was not rehearsed. The hosted provider's own backup and
point-in-time restore (Neon) was not, and could not be, rehearsed from here. **B-02 stays open.** The desktop's
backup and restore (owner only, password confirmation, reversible via the pre-restore backup) are in the desktop suite
(section 9).

### 5.2 Security review

- Dependency audit (`npm audit --omit=dev`): one advisory, **zod < 4.6.6** (GHSA-mrhx-c7xc-m3w5: memory exhaustion when
  validating oversized constrained collections). Mitigated in the code: every request body passes `assertJsonBounds`
  (array length, depth and node caps) before Zod runs (`tests/api/json-bounds.test.ts`). The fix is a major upgrade
  (zod 4); deferred. Risk: low.
- Authorization: the route perimeter, the authz sweep over every route and the golden effective-permissions file all
  pass. Known gap: Cashier `finance.view` (B-11).
- Tenant isolation: `org-isolation`, `webhook-tenant`, RBAC-004 pass. ACC-D3 is a volume leak across tenants, not
  a data leak.
- Headers and CSP: SEC-HDR-001/002 (in the browser regression).
- No secrets were printed. No production system was contacted.

## 6. Accessibility findings (automated and engineering walkthrough; not real users)

- The axe sweep (QUALITY-002: WCAG 2.1 A/AA, every staff and public screen, at a phone and a desktop width): **PASS**.
  Zero serious or critical violations; the spec's exception list (`KNOWN`) is empty. Moderate and minor findings are
  not gated by the sweep.
- Responsive sweep (QUALITY-001: ten viewports from 320 px to 1920 px, no console error, no sideways scroll): **PASS**.
- Storefront touch targets keep 44 px hit areas (SF-005): PASS.
- Not covered by automation: screen-reader operation of the POS and KDS, keyboard-only checkout, 200 % zoom on a
  1366 × 768 till. These are in the tester kit (section 5 there).

## 7. Usability findings (engineering walkthrough; to be confirmed by real users)

| ID | Finding | Severity |
|---|---|---|
| U-1 | The cashier sees "Order #K3F9QZ sent to kitchen", the kitchen sees "KOT 17", and the bill shows the invoice number. There is no single short number to call out to a guest | S2 |
| U-2 | An order with a kitchen dish and a bar drink has two KOT numbers | S2 |
| U-3 | A guest saying "my number is 17" cannot be looked up: search does not take KOT numbers | S3 |
| U-4 | The receipt footer and header cannot be changed (no Wi-Fi line, no "visit again", no FSSAI number) | S2 for restaurants that need it on the bill |
| U-5 | Modifier prices are not itemised on the receipt; they are folded into the line amount | S4 |

## 8. Outstanding risks

| Risk | Status |
|---|---|
| Token and bill editor not implemented | Needs a scope decision; implementation is frozen |
| No real-user validation | The kit is ready; sessions not run |
| Hosted: no Owner, no rehearsed provider restore, no messaging provider, background jobs only while awake, exports lost on restart | B-01, B-02, B-12, B-14, B-15 open |
| Desktop: no clean-machine install or upgrade qualification; RC.5 lacks password recovery | B-03 open |
| CI does not run | B-04 (billing) |
| Physical printer and drawer | B-20 open |
| Cashier can read finance | B-11 open |
| Hosted KOT numbering shared across tenants | ACC-D3 open |
| zod advisory | Mitigated; upgrade deferred |

## 9. Desktop status

This run: `npm run desktop:build` (secret scan clean), then `npm run desktop:e2e` on the unpacked build, each test with
a fresh `AHAROS_DATA_DIR` scratch folder: **15 of 15 passed**. They cover first run and the Coders' Cafe starter, staff
order to KOT to kitchen to cash to bill, USB printing through the Windows driver (simulated unplug, retry, spooled
once), the menu of the desktop edition, renderer isolation, RBAC, restart persistence with a verified automatic
backup, owner-only restore that can be reversed, CSP, and support-authorized Owner recovery.

Release verdict stays **NO-GO**. The clean-machine install, the upgrade from RC.1 / RC.5 with data preserved (VM) and
the physical hardware gates have not been done (B-03, B-20). The downloadable desktop is still RC.5.

## 10. Hosted status

`872fefe` (rc.6) is live on `restora-website` (deployment `264e7bfe`, 2026-11-12), with 33 migrations and readiness
"ready". It has no Owner and no data. **This commit has not been deployed and will not be deployed without the Owner's
explicit approval.** The fixes ACC-D1 and ACC-D2 are not in production.

## 11. What happens next

1. The Owner decides the scope for the token and the bill editor (build now, or release without and say so).
2. Fable Engage sessions are run with `FABLE_TESTER_KIT.md`. Findings come back through its form.
3. The Phase 0 Owner items are resolved (B-01 to B-05).
4. The hardware session is run with the Owner present.
5. The affected journeys are repeated, and this decision is revisited.
