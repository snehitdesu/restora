# Coders' Cafe acceptance matrix: RESTORA Desktop (2026-10-25)

Build: `feat/desktop-edition-phase1`, committed (`59eef25` … `796ea34`), release candidate `1.0.0-rc.2` (2026-10-25 update). Machine: the developer's
Windows 11 PC; every check used a disposable database. The installed app and the café's data were never touched.

Status key:
- **PASS (auto)**: automated tests against the real services and databases (vitest, SQLite and PostgreSQL).
- **PASS (packaged)**: automated, against the real packaged and fused `Aharos.exe` (`npm run desktop:verify`) or the
  unpacked app in Electron (`npm run desktop:e2e`).
- **PASS (manual)**: a person checked it on the café's hardware. **None yet.**
- **BLOCKED**: needs hardware, a clean machine, credentials or the café's real data.
- **NOT RUN**.

Automated results do not prove the café works. Every row needs the owner's manual sign-off before handover.

| # | Requirement | Status | Evidence | Defects found / fixed | Manual action still needed | Owner sign-off |
|---|---|---|---|---|---|---|
| 1 | Owner, manager, cashier, kitchen authentication and permissions | PASS (auto + packaged) | `tests/auth/*` (inactive account, idle + absolute expiry, reset links, step-up re-auth table); `tests/qa/restaurant-day.test.ts` role refusals; desktop E2E "RBAC is enforced through the desktop shell"; `desktop:verify` day: 4 roles sign in, kitchen refused payment, cashier refused bill removal | — | Create the café's real staff accounts; each person signs in once on the café PC | Needed |
| 2 | Dine-in, takeaway and supported POS order flows | PASS (auto + packaged) | `e2e/pos.spec.ts`, `e2e/modifiers.spec.ts`, `tests/domain/order-ops.test.ts`, `bill-split.test.ts`; desktop E2E "owner: POS order → KOT → KDS lifecycle → payment"; `desktop:verify` day (takeaway, idempotent retry) | Service charge does not exist (not a feature) | One dine-in and one takeaway order at the café with real menu items | Needed |
| 3 | Correct KOT generation and kitchen display | PASS (auto + packaged) | `tests/db/kot-concurrency.test.ts` (10 racing retries → 1 order), `tests/domain/kot-lifecycle-timestamps.test.ts`; `desktop:verify` day: exactly one KOT, retry made none | — | Check the KDS screen in the kitchen, station routing for the café's stations | Needed |
| 4 | Kitchen status updates and persistence | PASS (auto + packaged) | lifecycle stamps tests; `desktop:verify` day NEW→…→SERVED; desktop E2E restart persistence; crash-and-restart check | **Fixed (P1):** a KOT voided at the KDS stayed on the bill and was consumed. Now a manager removes it (re-auth, audit, optional waste) | Kitchen staff walk a ticket through every state | Needed |
| 5 | Accurate billing, split payments, refunds and settlements | PASS (auto + packaged) | `tests/domain/payment-balance.test.ts` (over-payment refused, concurrent payments, partly paid cancel needs refund first), `settlement-concurrency`, `idempotency-refunds`, `money-desk.test.ts`; `desktop:verify` day: cash 200 + card 262 settles 462, UPI 300 refused (balance 262), refund 50, collected = total | Gap closed: partly paid cancellation now has a regression test | Cash / card / till-UPI on the café's terminal; a refund; a full day close with counted cash | Needed |
| 6 | Recipe-based ingredient deduction with no double consumption | **Mechanism:** PASS (auto + packaged). **Café menu:** BLOCKED | `tests/domain/flows.test.ts`, `inventory-procurement.test.ts` (variants, add-ons, cancel/refund rules, exactly once), `restaurant-day.test.ts` (to the gram); `desktop:verify` day: 0.4 kg consumed once, voided bowl 0.2 kg as waste only, 9.4 kg left | — | **None of the 61 Coders' Cafe recipes, 54 ingredient prices or 64 menu prices is verified** (`docs/recipe-ingredient-signoff.md`). The chef must weigh and approve each recipe | Needed (chef + owner) |
| 7 | Purchasing, GRN, stock adjustments and stock counts | PASS (auto) | `tests/domain/workflows.test.ts` (indent → PO → GRN → bill → payment), `inventory-procurement.test.ts`, `indent-issue`, `expiry`, `ops-alerts` (low stock); `e2e/backoffice-ops.spec.ts` | — | Enter opening stock from a real count; one real purchase through GRN and vendor bill | Needed |
| 8 | Finance, expenses, sales reports and analytics reconciliation | PASS (auto) | `restaurant-day.test.ts` (P&L methods and daily closing = payment rows, invoices gap-free, drawer variance 0), `finance-p4`, `reports.test.ts`, `advanced-inventory` (valuation) | No direct COGS reconciliation test (indirect only) | The accountant compares one day's reports with the till and the bank | Needed |
| 9 | Real receipt printer and cash drawer | **BLOCKED: MANUAL HARDWARE TEST REQUIRED** | Simulated only: ESC/POS rendering, printer-down retry, drawer kick (`integrations-p7`, `bill-printing`) | — | `docs/handover/coders-cafe-hardware-acceptance.md` on the café's printers, drawer and KDS screen | Needed |
| 10 | Offline operation and restart persistence | Restart: PASS (packaged). Offline: PASS (packaged, partial) / manual required | Restart, crash, first-run crash checks (`desktop:verify`); the app serves on loopback and the renderer blocks every external request | **Fixed (P1 ×2):** a first start killed early left the app unable to start (secret key not persisted; half-initialized database refused) | Disconnect the café PC from the network for a full service: sign in, order, KOT, bill, stock, reports, restart | Needed |
| 11 | Backup, restore and upgrade data preservation | PASS (packaged) / installer upgrade BLOCKED | desktop E2E restore (owner only, verified, reversible); `desktop:verify` upgrade from a previous-release database (rows unchanged, verified pre-migration backup); **rc.2 rehearsal** on a copy of the real installed database with the binary from the rc.2 installer: 28 → 32 migrations, every table count, order total and password hash unchanged, sign-in and API reads OK (`docs/desktop-release-rc2.md`) | — | On a clean machine: install rc.1, add data, install rc.2 over it, uninstall/reinstall (`docs/handover/clean-windows-vm-test-checklist.md`) | Needed |
| 12 | Final Windows installer on a clean environment | **BLOCKED** | rc.2 installer built (SHA-256 `3b2da609…`), payload byte-identical to the verified package, `desktop:verify` 42/42; not installed anywhere (no clean machine); NotSigned (SmartScreen will warn) | — | Run `docs/handover/clean-windows-vm-test-checklist.md` on a clean Windows PC | Needed |

## Remaining Coders' Cafe sign-offs

1. Chef: recipes and portion weights (61), ingredient units and prices (54), menu prices and GST (64).
2. Owner: staff accounts and roles; tax settings (GSTIN); payment methods used at the counter.
3. Hardware: receipt / KOT printers, cash drawer, KDS screen (row 9).
4. A full offline service on the café PC (row 10).
5. A clean-machine install and upgrade rehearsal (rows 11, 12).
6. Training completed for owner, cashier and kitchen.
