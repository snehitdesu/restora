# RESTORA deployment gate (2026-11-02)

Evidence-based gate for the Coders' Cafe deployment. **Readiness is not deployment:** nothing in this document was
installed at the café, merged, deployed, migrated in production, or published. PR #3 is open and unmerged.

## Targets and state

| Item | Value |
|---|---|
| Primary target | **RESTORA Desktop on Windows** at the café (local SQLite in `%APPDATA%\Aharos`, loopback server, no online payments) |
| Secondary target | Hosted web edition on Vercel (`snehitdesus-projects/restora`): Production serves `a80caa9` (= `main`, deployed 2026-10-10); Preview builds of `engineering/mega` are cancelled by the project's Ignored Build Step (`d7f739d`: "Canceled by Ignored Build Step") |
| Branch / PR | `engineering/mega`, PR #3 → `main`, head `d7f739d1b60e1521fcf2b548b3e05c706ea8fc7d` (local = remote = PR head) |
| Latest CI | run 41370394891 on `d7f739d` — https://github.com/snehitdesu/restora/actions/runs/41370394891 |
| Uncommitted (awaiting authorization) | env isolation guard + no-echo fix, printed-receipt GST fix, macOS harness fix, tests, rehearsal script, checklist and reconciliation updates; **F2 fix** (tax without a GSTIN: invoice column + migration `20261104100000_invoice_unclassified_tax`, tax summary, accounting export, sync guard, owner warning) and **F1 fix** (Menu-screen import = the reviewed Coders' Cafe data, desktop only, record-by-record report) — see "Changes on 2026-11-02" |

Status: **PASS** verified by a run on the stated code · **FAIL** a check failed · **PARTIAL** part verified ·
**BLOCKED** needs a person, access or hardware · **NOT RUN** possible but not executed.
Class: **S** compulsory before staging · **P** compulsory before production · **F** only if the feature is enabled ·
**R** post-release improvement.

## 1. Code and automated test evidence

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 1.1 | CI green on the deployed commit | S (Linux, Windows), P | PARTIAL | Run 41370394891 on `d7f739d`: SQLite 3,090 passed / 13 skipped; PostgreSQL 16 PASS; Web E2E SQLite 141/141 + investor 4/4 + acceptance 7/7; Web E2E PostgreSQL 141/141; Desktop Windows PASS (E2E + 42/42 packaged checks); Desktop macOS x64 and arm64 FAIL (41/43, see 12) | Commit today's changes (authorization), push, CI on the new SHA |
| 1.2 | Today's changes verified locally | S | PASS (local) | env/auth group 10 files, 372 tests; receipt fix: bill-printing + printing suites 4 files 30 tests, then 8 files 37 tests; targeted `tsc` over the changed files and their imports (161 files, 0 errors); `next lint` on the changed files clean. **F1/F2 (later the same day, final working tree):** new suites `tax-without-gstin` 10/10 and `coders-cafe-menu-import` 8/8 (each watched failing on the old code first: ₹0 / "does not balance"; 64 items, 0 recipes), catalog UI 53/53; regression groups — finance/accounting/reports/migrations 9 files 139 passed + 6 PostgreSQL-only skips, desktop migrator / upgrade / first run 5 files 37, import / first run / edition / route security / auth matrix 10 files 434, print / kitchen / POS / workflows 17 files 156, payments / refunds / split bills 16 files 211, analytics / finance routes 3 files 15, UI kitchen / POS / payments / finance 11 files 55; SQLite migration drift check `prisma migrate diff --exit-code` "No difference detected"; targeted `tsc` (263 files, 0 errors); `next lint` on all 26 changed TypeScript files clean | Same as 1.1. NOT RUN here: full suite, full `tsc`, PostgreSQL client typecheck and PostgreSQL migration (CI jobs), desktop E2E (`starter.spec.ts` updated for F1) |
| 1.3 | Existing receipt / KDS / payment / GST / workflow suites | S | PASS (local, working tree) | PRINT 8 files 41 tests; KDS 7 files 59; PAY 18 files 209 passed, 2 skipped; GST 7 files 86; WORKFLOW 2 files 10 | — |
| 1.4 | Production dependency audit | R | PARTIAL | `npm audit --omit=dev`: 1 high, zod GHSA-mrhx-c7xc-m3w5 (fix only in zod 4). Mitigated and recorded (decision D-27): body caps 1 MB / 32 KB and `assertJsonBounds` before every zod parse (`src/server/api/router.ts`, `guestRouter.ts`, login, webhooks), `tests/api/json-bounds.test.ts` | Zod 4 migration (`ZOD4_MIGRATION.md`) after release |

## 2. Production build and installer

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 2.1 | Web production build | P (hosted) | PASS | Both Web E2E jobs build and serve the production build on `d7f739d` | — |
| 2.2 | Windows packaged app: fuses, asar integrity, upgrade from the previous release, launch attacks, crash recovery, restaurant day | S | PASS | Desktop (Windows) job, 42/42 packaged-app checks on `d7f739d` | — |
| 2.3 | NSIS installer built from the staging commit, SHA-256 recorded | S | NOT RUN | CI packages with `electron-builder --dir` only (no installer, 0 artifacts uploaded). Not built here: about 1 GB free memory (the build needs several GB), uncommitted changes, and the `dist-desktop/RESTORA-Setup-1.0.0-rc.5.exe` of 1 Nov 2026 13:36 predates the Coders' Cafe import and onboarding fixes | On a PC with at least 8 GB free: `git checkout <staging sha>`, `npm ci`, `npm run desktop:dist`, `Get-FileHash` |
| 2.4 | Install, first launch, uninstall keeps data, reinstall, upgrade — on a clean Windows PC / VM | S | BLOCKED | No clean VM or spare PC. This PC has a real **RESTORA 1.0.0-rc.5** installation and `%APPDATA%\Aharos` (25 entries): not touched | Run `docs/handover/clean-windows-vm-test-checklist.md` A–F (F added today: Coders' Cafe first run) |
| 2.5 | Code signing | R | NOT CONFIGURED | CI: "no signing certificate: the package is unsigned"; SmartScreen warns | Verify the SHA-256 before every install; buy a certificate before wider distribution |
| 2.6 | Unique build identity | P | PARTIAL | Two different builds both say 1.0.0-rc.5 (1 Nov installers vs the current code). Version bumped to **1.0.0-rc.6** in the working tree (`package.json` + the lockfile's two root fields; installer name, packaged app version, About box and backup manifests follow from it) on top of `3de0d55` | Commit the bump (authorization), build `RESTORA-Setup-1.0.0-rc.6.exe` from that commit, record commit + SHA-256 in the staging checklist |

## 3. Database isolation, migration safety, backup and restore

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 3.1 | Desktop data isolation | S | PASS | One SQLite per Windows user; the server's environment is an allow-list (`desktop/main/policy.ts` `INHERITED_ENV`), so no `DATABASE_URL` / provider secret can leak in | — |
| 3.2 | Desktop migrations: verified pre-migration backup, failed migration rolled back | S | PASS | Packaged checks (Windows, `d7f739d`); `tests/desktop/upgrade-restore.test.ts`, `migrator.test.ts` (CI SQLite job) | — |
| 3.3 | Desktop backup / restore rehearsal with the Coders' Cafe data | S | PASS | `scripts/ops/desktop-backup-rehearsal.ts`, run twice on 2026-11-02 in empty scratch folders: verified backup (integrity ok, 41 migrations), tampered backup refused, corrupt restore refused with the target untouched, 18 tables equal (149 items, 192 recipes, 1,790 recipe lines, 172 materials…), `PRAGMA integrity_check` ok, 0 FK problems, owner password, paid order, setup state | Repeat on the staging PC (Settings → Backups, Restore drill: checklist B13) |
| 3.4 | Hosted: Preview can never use the production database; wrong assignment refuses to start | S (hosted) | PASS (tests) | `src/server/config/env.ts` `databaseIsolationProblems` (boot and `next build`); 6 tests in `tests/config/env-validation.test.ts`, including no value echoed in errors | Commit (authorization) |
| 3.5 | Hosted: Vercel variable assignment I1–I9 | S (hosted), P | BLOCKED | `docs/production-isolation-and-backup-evidence.md` I1–I9 unfilled; no Vercel access from this session | Owner fills I1–I9; set `RESTORA_DATABASE_ENVIRONMENT` (Production `production`, Preview `staging`) and `PRODUCTION_DATABASE_HOST` **before** the next Vercel build of this code (it refuses to build/start without them) |
| 3.6 | Production PostgreSQL migration | P (hosted) | NOT RUN (not allowed) | CI PostgreSQL 16 job applies every migration; `docs/production-migration-preflight.md` | Preflight P1–P9, then `npm run db:pg:deploy` in an approved window |
| 3.7 | Least-privilege database role | P (hosted) | BLOCKED | `scripts/ops/pg-roles.sql` exists; production role not inspectable here | Owner: I8 |
| 3.8 | Production PostgreSQL backup / restore P1–P10 | P (hosted) | BLOCKED | Scripts: `pg-backup.mjs`, `pg-restore.mjs`, `db-verify.mjs`, `pitr-drill.mjs` | Owner / operator: P1–P10 |

## 4. Authentication, authorization, sessions, secrets, HTTPS, security

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 4.1 | Role-based access (owner, manager, cashier, kitchen) | S | PASS | `tests/auth/auth-matrix.test.ts` (372-test group); packaged "day" checks (kitchen cannot take payment, cashier cannot remove a void) | — |
| 4.2 | Session cookies | S | PASS | `src/server/auth/cookies.ts`: httpOnly, sameSite=lax, secure in production; only a SHA-256 of the token stored | — |
| 4.3 | Production configuration refuses unsafe start | S | PASS | `validateProductionEnv`: secret length, mock providers, `RATE_LIMIT_DISABLED`, DB isolation (tests/config) | — |
| 4.4 | Security headers (CSP, HSTS, frame-ancestors none, nosniff, COOP/CORP) | P (hosted) | PASS (tests) / NOT RUN (live) | `src/server/config/securityHeaders.mjs`, `tests/config/security-headers.test.ts` | Check the headers on the staging URL once one exists |
| 4.5 | HTTPS | P (hosted) | NOT RUN | Vercel TLS + HSTS header in code; no staging URL to test. Desktop serves on loopback only (packaged check) | As 4.4 |
| 4.6 | Desktop hardening | S | PASS | Packaged checks: fuses, `--inspect` / remote debugging refused, `ELECTRON_RUN_AS_NODE` / `NODE_OPTIONS` ignored, tampered asar rejected, install secret in DPAPI, renderer blocks external requests | — |
| 4.7 | Separate secrets per hosted environment (`AUTH_SECRET`, `CRON_SECRET`, `INTEGRATION_SECRETS_KEY`, `METRICS_TOKEN`) | S (hosted) | BLOCKED | Not visible without Vercel access | Owner: I6, I9 |
| 4.8 | Rate limiting | P | PASS | `src/server/api/rateLimit.ts` / `rateLimitDb.ts`; production refuses `RATE_LIMIT_DISABLED=true` | — |

## 5. Restaurant workflow: menu → order → kitchen → payment → inventory → billing → reporting

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 5.1 | Full day across roles | S | PASS | `tests/integration/restaurant-day.test.ts` (7), `tests/qa/restaurant-day.test.ts` (3), local today; packaged "day" checks on Windows (one KOT through every state, split payment, void, refund, stock to the gram, audit) | — |
| 5.2 | With the Coders' Cafe data | S | PASS | First-run import tests (`tests/db/coders-cafe-data.test.ts` 9, `tests/desktop/first-run-starter.test.ts` 3, local today); rehearsal order 2 × Baked Potato Wedges = ₹231.00 with stock consumption and invoice | — |
| 5.3 | On the café floor with the real staff | P | NOT RUN | — | Controlled staging (13.1), then go-live day |

## 6. GST, invoice correctness, owner / accountant approval

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 6.1 | GSTIN format, state code, checksum | S | PASS | `src/domain/gst.ts` `validateGstin`; `tests/domain/finance-p4.test.ts`; today: `37BEIPM6097Q1ZF`, `37AACCM4684P1ZQ`, `37AVMPJ7778F2ZW`, `29AAACZ8867B1ZW` all valid | — |
| 6.2 | Rate and price basis | P | PASS (owner decision) / BLOCKED (accountant) | 5 % on all 149 items, prices exclude GST (owner, 2 Nov); there is no tax-inclusive mode | Accountant confirms 5 % restaurant service for this café |
| 6.3 | CGST + SGST within the state, IGST otherwise; odd paisa on SGST | S | PASS | finance-p4; `supplyTypeOf("37", null)` = INTRA; 4.95 → 2.48 + 2.47 | — |
| 6.4 | Rounding | S | PASS | Tax per rate, half-up to the paisa (`orders.calculateOrderTotals`, `money()`); no round-off to the rupee | Owner / accountant: round-off to the rupee is optional — say if wanted |
| 6.5 | Printed receipt shows the same tax as the bill and the invoice | S | **FAIL on `d7f739d`, fixed locally** | Defect found today in `src/integrations/printer/escpos.ts`: it tested `supplyType === "INTER_STATE"` (stored values are INTRA / INTER / UNREGISTERED), so it always printed CGST + SGST — even with no GSTIN — and halved the tax in floating point (₹5.75 printed as 2.88 + 2.88). Fix + 4 regression tests (watched failing first) | Commit (authorization); CI |
| 6.6 | Seller GSTIN and legal name on bills | P | BLOCKED (owner / accountant) | `37BEIPM6097Q1ZF` is the **buyer** on supplier invoices as "MKTC FOODS" and "Puzzle Bistro"; not set. Until set, bills and receipts show "Tax 5%" with no GSTIN; since the F2 fix the amount is kept on the invoice as **unclassified tax** (never CGST / SGST), reported in its own column and ledger, and the owner's dashboard warns | Either set the confirmed GSTIN + legal name (bills then show GSTIN, CGST 2.5 % + SGST 2.5 %), or, if not registered, the accountant decides the treatment (for example rate 0 %); map the ledger "Output tax - unclassified (no GSTIN)" before any direct Tally / Zoho sync |
| 6.7 | Invoice numbers, credit notes | S | PASS | finance-p4: gapless per outlet and financial year, ≤ 16 characters, credit notes in their own series | — |
| 6.8 | E-invoice (IRN) | F | NOT APPLICABLE until confirmed | RESTORA issues GST-ready bills, not IRN e-invoices | Accountant confirms the café has no e-invoicing obligation |

## 7. Restaurant source data and recipe approval

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 7.1 | Owner's data imported exactly | S | PASS | `docs/handover/coders-cafe-data-reconciliation.md`; tests in 5.2 | — |
| 7.2 | Chef approval | P (stock and costing accuracy; selling is not blocked) | BLOCKED (chef) | 25 batch recipes draft; 26 dish lines not cleared; 98 chef-OK dishes wait only on batch approvals (pizza dough, pizza sauce, egg wash, seasoned flour, cheese sauce, alfredo, arrabbiata) | Chef approves in **Recipes** |
| 7.3 | Owner data gaps | P (inventory accuracy) | BLOCKED (owner) | Parcel box / cover / tape price and per-parcel quantity; chilli-flake sachet and tissue prices; stock rows without units; WhatsApp pizza-sauce and chicken-strips recipes; wings 5 vs 6 pc; fries 6 vs 9 mm | Owner answers (reconciliation doc, open items 2–7) |
| 7.4 | Suppliers | P (purchasing) | BLOCKED (owner) | 3 suppliers PENDING | Owner approves in Suppliers |

## 8. Printer, KDS, cash drawer, hardware

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 8.1 | Receipt logic: business details, order number, items, quantities, modifiers, tax, totals, payment method, 58 / 80 mm, reprint with reason (audited), failure and bounded retry, no duplicate side effects | S | PASS | PRINT group + receipt suites (see 1.2, 1.3); `printing-safety`, `windows-printing` (printer unplugged, restart with pending jobs) | — |
| 8.2 | Physical receipt printer | P | NOT RUN — physical printer unavailable | `docs/handover/physical-printer-test.md`, `epson-usb-printer-setup.md` | Run on the café printer during staging |
| 8.3 | KDS logic: delivery, items / quantities / modifiers, state transitions, ready back to POS, cancelled items, duplicate prevention, lost-connection banner and retry | S | PASS | KDS group 59 tests (`kitchen-board`, `kot-concurrency`, `kitchen-void-billing`, `kot-lifecycle-timestamps`, …) | — |
| 8.4 | Physical KDS screen | P | NOT RUN — physical KDS unavailable | `docs/handover/coders-cafe-hardware-acceptance.md` | Run on the café screen during staging |
| 8.5 | Cash drawer | P if a drawer is used | NOT RUN — hardware unavailable | Drawer kick is an ESC/POS command on the receipt printer | Test with the printer |

## 9. SBI UPI and payment safety

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 9.1 | SBI UPI stays disabled | S | PASS | `src/integrations/payment/sbiUpi.ts`: `SBI_UPI_IMPLEMENTED = false`, every operation refuses, callbacks refused, unhealthy; `tests/domain/sbi-upi-fail-closed.test.ts` | Keep disabled |
| 9.2 | Mock / emulator never accepted in production | S | PASS | `src/integrations/policy.ts`; desktop runs `NODE_ENV=production` with an env allow-list (no `ALLOW_MOCK_PROVIDERS` can reach it); webhooks-reconciliation and recovery tests | — |
| 9.3 | Browser "success" never authorizes; only the provider's verified answer | S | PASS | `upi-checkout-flow`, `coders-cafe-upi` (forged payloads and "I paid" change nothing) | — |
| 9.4 | Duplicate / replayed callbacks idempotent | S | PASS | Same suites + webhooks-reconciliation | — |
| 9.5 | Pending / failed payments never release a QR order to the kitchen | S | PASS | `qr-payment-gate` (no staff override; timeouts keep PENDING) | — |
| 9.6 | Late payment | S | PASS | Recorded, order held for staff with a HIGH anomaly; cancelled order → refund anomaly | — |
| 9.7 | Counter UPI | S | PASS | Charge stays disabled until the cashier confirms this amount was seen in the café's merchant app (`tests/ui/upi-counter-confirmation.test.tsx`) | — |
| 9.8 | SBI specification, onboarding, UAT, live | F | BLOCKED (SBI) | `docs/sbi-upi-integration.md` | Only if the owner wants SBI UPI; no contact made |

## 10. Monitoring, logs, recovery, rollback, support

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 10.1 | Desktop logs, backup status, warnings | S | PASS | `%APPDATA%\Aharos\logs`; automatic verified backups; owner / manager banner when the drive copy fails (packaged checks, checklist A11–A16) | — |
| 10.2 | Hosted logs and alerts | P (hosted) | NOT RUN | `src/server/observability/alerts.ts` (log + optional `ALERT_WEBHOOK_URL`), `/api/health` | Set `ALERT_WEBHOOK_URL` per environment; check on staging |
| 10.3 | Rollback | P | NOT RUN | `docs/production-hardening/rollback-runbook.md` (draft). Desktop: reinstall the previous installer + restore the pre-migration backup | Rehearse once on the staging PC |
| 10.4 | Who supports the café, how to reach them | P | BLOCKED (owner) | — | Owner names the contact and hours |

## 11. Windows deployment readiness

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 11.1 | Windows packaged app | S | PASS | 2.2 | — |
| 11.2 | Staging installer and clean-PC test | S | NOT RUN / BLOCKED | 2.3, 2.4 | Build, then checklist A–F |
| 11.3 | Café PC: Windows 10 / 11 64-bit, a Windows user per till, printer drivers, a backup drive folder | P | BLOCKED (site) | `docs/handover/coders-cafe-hardware-acceptance.md` | Owner / installer on site |
| 11.4 | Staff accounts, PINs, training | P | NOT RUN | `docs/handover/staff-guides` | During staging |

## 12. macOS packaging failures and their relevance

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 12.1 | macOS packaged checks | Only for a macOS release (the café runs Windows) | FAIL (41/43) | Both failures are harness assumptions, not app faults: (1) a process killed by `SIGKILL` on POSIX has `exitCode` null and `signalCode` "SIGKILL" — the harness checked `exitCode` only (the restart and integrity checks right after passed); (2) the early-crash check took the absence of Chromium's `Local State` file as "key store lost", but on macOS the safeStorage key is in the Keychain. Windows passes both. Fix prepared in `desktop/scripts/verify-package.ts` (macOS now requires the stronger outcome: restarts **and** keeps its secret) | Validated only by the macOS jobs after the push; not a café blocker |

## 13. Staging rehearsal and production cutover

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 13.1 | Controlled Windows staging on a non-café PC / VM with the staging build | S → this is the next step | NOT RUN | Checklist ready (A–F) | Build the installer (2.3), run the checklist, record results |
| 13.2 | Hosted web staging (Vercel Preview + its own database) | F (only if the café uses hosted features: online QR ordering, Cloud Sync) | BLOCKED | Ignored Build Step cancels Preview builds of this branch; env not visible | Owner decides whether hosted features are in scope; then I1–I9 |
| 13.3 | Before merging PR #3 | P (hosted) | NOT RUN | Merging builds Vercel Production from `main` (now `a80caa9`); this code refuses to build/start there until `RESTORA_DATABASE_ENVIRONMENT=production` (and `PRODUCTION_DATABASE_HOST`) are set — Vercel then keeps serving the old deployment | Set the variables first; merge only with explicit approval |
| 13.4 | Go-live at the café | P | NOT RUN | `docs/handover/coders-cafe-acceptance-signoff.md`, `coders-cafe-handover-checklist.md` | After 6.6, 7.2–7.4, 8.2–8.5, 10.3, 10.4, 11.3, 13.1: install on the café PC, first run with the Coders' Cafe data, owner sign-off |

## 14. Added by the feature / data audit (later on 2026-11-02, `coders-cafe-audit-2026-11-02.md`)

| # | Requirement | Class | Status | Evidence | Remaining / next action |
|---|---|---|---|---|---|
| 14.1 | The Coders' Cafe data is complete and correct in the app | S | PASS | `scripts/ops/coders-cafe-acceptance.ts` on a disposable database, final working tree: **31/31** (26 before + the Menu-screen import, adjustments, waste with stock, a stock count, ledger consistency): source = database = API on every count (149 items, 16 categories, 43 + 149 recipes, 1,790 lines, 172 materials, 3 suppliers, 11 prices, 11 opening rows, T01–T10) | — |
| 14.2 | Stock deducted exactly once per sale, from approved recipes | S | PASS | Same run: 12 materials exactly as the source recipe (start / expected / actual / end in `coders-cafe-audit-2026-11-02.md` §2); retries add nothing; drafts deduct nothing; adjustment +5,000 ×11 exactly once; waste of 1 portion exact on 12 materials; count −250 g once; API stock = ledger for all 22 moved materials | — |
| 14.3 | One Coders' Cafe dataset | P | PASS (local, uncommitted) | Root cause: `POST /api/menu/starter` still called `importCodersCafeStarter` (`prisma/coders-cafe/menu.ts`, 64 items, no recipes) after the first run moved to `importCodersCafeData`. Now the route (GET preview, POST import; RESTORA Desktop only, 404 on hosted) runs the reviewed importer; any conflict refuses everything; identical records are reused untouched; per-record report. `tests/api/coders-cafe-menu-import.test.ts` 8/8 (watched failing on HEAD: 64 items, 8 categories, 0 recipes / materials / suppliers / stock), UI 2 tests, acceptance check 11 | Commit (authorization); desktop E2E STARTER-001 in CI; F11 of the staging checklist. The old 64-item importer remains only for the demo / web E2E seed |
| 14.4 | GST reports and accounting export with the café's configuration | P | PASS (code, local) / BLOCKED (owner / accountant, 6.6) | Root cause: with no seller GSTIN the invoice split the tax into CGST / SGST / IGST = 0 and had no field for it, so only `totalTax` kept the ₹21. Now `unclassifiedTax` (invoice + lines, migration with backfill) carries it: tax summary taxable ₹420 / unclassified ₹21 / total ₹21; vouchers balance (ledger "Output tax - unclassified (no GSTIN)"); credit notes carry their share (they had put it into the taxable value); reconciliation rows; export warning; direct sync refuses until the ledger is mapped; dashboard warning. `tests/domain/tax-without-gstin.test.ts` 10/10; acceptance run TAX_SUMMARY `taxable 420, unclassified 21, totalTax 21` | Owner / accountant: GSTIN + legal name, or the treatment of tax without a GSTIN; commit (authorization) |
| 14.5 | Stock coverage | P | BLOCKED (owner) | 11 of 172 materials have opening stock; balances go negative; "food was made" voids refused | Stock count of every recipe material and packaging before go-live |
| 14.6 | Recipe approval coverage | P | BLOCKED (chef) | 124 of 149 dishes deduct nothing until approved | Chef approvals (7.2) |
| 14.7 | RC5 release artifacts | P | PARTIAL | Recorded RC5 (`docs/desktop-release-rc5.md`): SHA-256 verified, unsigned, source `54cd145`, **does not contain the Coders' Cafe import**; later unrecorded rebuilds share the name | Build the café installer from the staging commit (2.3) |
| 14.8 | Website download links | F (public download) | BLOCKED (approval) | Manifests at RC5; both routes verified end to end against a local stand-in host (302 → 200, `MZ`, exact size and SHA-256). No public host (only release: draft rc.1 in a **private** repository); the deployed site is behind Vercel login; `website/` needs `verified: true` | Owner chooses a public host, approves the upload and the deployment, and the Vercel protection setting |

## Changes on 2026-11-02 (uncommitted, awaiting authorization)

| File | Change |
|---|---|
| `src/server/config/env.ts`, `.env.example`, `tests/config/env-validation.test.ts` | Hosted staging / production database isolation guard; the mismatch message no longer echoes the variable's value (a connection string pasted there would have reached the logs) |
| `src/integrations/printer/escpos.ts`, `tests/domain/bill-printing.test.ts` | Printed receipt tax lines = the invoice's own GST split (CGST + SGST / IGST) for a GST-registered outlet, "Tax N%" otherwise — as on screen |
| `desktop/scripts/verify-package.ts` | macOS: signal-killed process counts as ended; Keychain-aware key-store check (stricter on macOS) |
| `scripts/ops/desktop-backup-rehearsal.ts` | Repeatable desktop backup / restore rehearsal (refuses a non-empty folder) |
| `docs/handover/clean-windows-vm-test-checklist.md`, `coders-cafe-data-reconciliation.md`, this file | Staging-build checklist (section F), the GST decision, this gate |
| `scripts/ops/coders-cafe-acceptance.ts`, `docs/handover/coders-cafe-audit-2026-11-02.md` | Repeatable import audit + acceptance run (disposable database only) and its results, findings and feature matrix |
| `src/site/release-manifest.json`, `website/src/site/release-manifest.json`, `tests/site/website.test.ts`, `website/README.md`, `docs/desktop-release-rc5.md` | Website release manifests at the recorded RC5 (generated by `scripts/site/release-manifest.mjs`), its artifact record; `website/` stays `verified: false` |
| **F2** `prisma/schema.prisma`, `scripts/pg-schema.mjs`, `prisma/migrations/20261104100000_invoice_unclassified_tax/`, `prisma/postgres/migrations/20261104100000_invoice_unclassified_tax/`, `src/server/ops/readiness.ts`, `tests/db/decimal-precision.test.ts` | `TaxInvoice` / `TaxInvoiceLine.unclassifiedTax` (Decimal, default 0); both migrations = Prisma's own DDL + an idempotent backfill of earlier unregistered documents from their own frozen figures (no other column changes); `EXPECTED_MIGRATION`; 148 Decimal fields |
| **F2** `src/server/services/invoicing.ts`, `accounting.ts`, `accountingSync.ts`, `reports.ts`, `src/app/(app)/dashboard/page.tsx`, `src/features/backoffice/integrations.tsx`, `tests/domain/tax-without-gstin.test.ts` | Invoice / credit note keep tax charged without a GSTIN as unclassified; tax summary, TAX_SUMMARY and INVOICES reports show it; vouchers post it to "Output tax - unclassified (no GSTIN)"; reconciliation "Invoiced tax" + unclassified rows; export warnings (shown on the export card); direct sync refuses until that ledger is mapped; owner / finance dashboard warning (`taxWithoutGstin`) |
| **F1** `src/server/services/codersCafeData.ts`, `src/app/api/menu/[[...path]]/route.ts`, `src/features/backoffice/menu.tsx`, `desktop/runtime/firstRun.ts`, `src/server/services/starterMenu.ts`, `prisma/coders-cafe/source/review.ts`, `desktop/e2e/starter.spec.ts`, `tests/api/coders-cafe-menu-import.test.ts`, `tests/ui/backoffice-catalog.test.tsx`, `scripts/ops/coders-cafe-acceptance.ts` | Menu screen imports the reviewed data (GET preview, POST import, desktop only); read-only assessment before writing (identical records reused, any conflict refuses all, nothing ever updated); per-record report (created / updated / skipped / conflicts / failed) + open questions (`OPEN_QUESTIONS`, sourced); opening stock reported per line (first run still leaves setup open on any line not posted); UI text from the server's preview; old 64-item importer labelled demo / E2E-seed only; desktop E2E and acceptance script follow; acceptance adds adjustments, waste with stock, a count and ledger consistency |
