# RESTORA V6 acceptance criteria

## Evidence levels

Evidence levels are never conflated. A capability is promoted only with evidence for that level:

| Level | Name |
|---|---|
| L1 | Implemented |
| L2 | Automated tests pass (SQLite) |
| L3 | Automated tests pass (PostgreSQL) |
| L4 | Browser-verified (hosted build) |
| L5 | Desktop-verified |
| L6 | Hosted Cloud Mode verified |
| L7 | Physical hardware |
| L8 | Provider sandbox |
| L9 | Live provider |
| L10 | Owner / real-user accepted |

The release minimum for an internal capability is L2 + L3 + L4 (and L5 when it is in the desktop edition).

## P0 criteria

| Area | Criteria | Minimum level |
|---|---|---|
| Customer token | One token per order per outlet business day. Issued on confirmation only: not for held drafts, not on failed confirmation (rollback). Never reused after cancellation. Survives rounds, moves, merges, split (shared), payment and reprint. Prefix change affects new tokens only. 50 concurrent confirmations at one outlet give 50 distinct, consecutive tokens (PostgreSQL and SQLite). Two restaurants in parallel have independent series. Boundary: an order 1 minute before and 1 minute after `businessDayStartsAt` falls on different dates. Shown on POS, KDS, KOT, bill, receipt, payment acknowledgment, order details, search, guest tracking and reports | L2, L3, L4 |
| KOT numbering | Per outlet on both databases. Unaffected by other tenants. No duplicates under 20 concurrent placements **and** 20 concurrent round-sends on PostgreSQL. Retries (503) allowed, failures not | L2, L3 |
| KOT printing (3b) | Within one KOT, identical preparations (menu item, variant, modifiers, note, station, name) print as one line with the summed quantity; any difference prints separately. A later round is always a new KOT marked `ADD-ON: ROUND n` with its earlier KOT numbers; no quantity is ever added to a ticket already issued. A printed ticket that is cancelled prints one VOID document. A reprint is marked and creates no kitchen quantity. 32/42/48-column payloads never exceed the width; quantity, token, table and order reference are emphasised. Order lines, totals, tax, inventory and receipts are unchanged (receipt snapshot identical). Physical print: hardware-dependent (L5 pending) | L2, L3 |
| Printer-aware printing, 58 / 80 mm (3c) | Each document is rendered for the printer it is sent to: 58 mm (32 characters) and 80 mm (42 / 48) on ESC/POS bytes and the Windows HTML page alike. No line exceeds the profile width, double-size lines fit half the width, nothing is clipped. KOT, receipt and bill templates are separate; receipts and bills are byte-identical to the pre-3c output at the existing widths. No new printer package. Physical print on both roll widths: L7 (hardware session, increment 17) | L2, L3 (+ L7 pending) |
| Payments | No overpayment. Duplicate submission or webhook gives one payment. Concurrent cashiers on one order produce no double settlement. Split shares sum exactly (deterministic rounding). Refund ≤ paid. Duplicate refund refused. Provider refunds complete only on provider confirmation | L2, L3, L4 |
| Authorization | A cashier gets 403 on P&L, tax, dues, aging, statements, reconciliations, expenses and vendor payments, and can still complete the till day (order, pay, drawer, own close). The golden permissions file is updated and reviewed | L2, L3, L4 |
| Tenant isolation | Cross-org access to every V6 model gives 404. Counters and tokens are independent. Jobs and exports are scoped | L2, L3 |
| Owner setup and recovery | First run → Owner → setup → dashboard. Interrupted setup resumes. Concurrent setup gives one Owner. Recovery code redeem works on hosted | L2, L4, L5 |
| Business day | A single definition (D-1) used by tokens, day close and reports | L2, L3 |

## P1 criteria (abridged; full per-feature criteria are in each specification)

| Area | Criteria |
|---|---|
| Templates | 58 / 80 / A4 separate templates with live preview from the same renderer as print. Versions are immutable. An issued invoice reprints byte-identical with the template version and seller snapshot of issue. Statutory fields cannot be hidden. Control bytes are stripped. Long names, modifiers, split payments and refunds wrap within the width (spec §8, prompt §21.3) |
| Forecasting | Explanation and confidence on every line. An "insufficient history" state below the threshold. Overrides audited. Accuracy (MAPE) recorded after the horizon passes. Never auto-creates POs without approval |
| Exports | Survive a restart (object storage). Signed short-lived link. Owner and permission check |
| Jobs | Run with no browser open, from an external trigger. One run per scope across instances. History visible |
| Sync / Cloud Mode | Per `DESKTOP_CLOUD_ACCEPTANCE.md` (Stage 11) |
| UX | Unknown or foreign ids → a not-found page on all detail routes (B-17). Every workflow has loading, empty, error and permission states |
