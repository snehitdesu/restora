# RESTORA — operational acceptance (desktop pilot)

Status: **TEMPLATE (Phase 5A).** It is filled in by the restaurant during the pilot week, after the rollout (Checkpoint D). No
entry here is pre-filled by engineering.

## 1. Training sign-off (before day 1)

| Topic | What the person can show | Trained (name, date) |
|---|---|---|
| Counter order → KOT → bill → cash payment with change | Does it end to end without help | |
| Card terminal / UPI | Charges on the terminal **first**, then records it; knows **"Received — confirm"** only confirms money already received on a payment that was started but not confirmed, and never charges the guest | |
| Partial payment and split bill | Remaining balance stays due; never charges twice | |
| Discounts | Knows their own limit (approved defaults: cashier 5 %, manager 20 %, admin / area manager 100 %, owner unlimited; `orderDiscountPolicy.ts:38`) and that a larger discount must be applied by someone whose limit covers it | |
| Refunds | Full and partial refund, with a reason; a repeated tap does not refund twice | |
| Kitchen display / KOT status | Accept → preparing → ready → served | |
| Day close | Cash count against expected; prints the summary | |
| Backups | "Backup now"; where backups are; who may restore (owner only) | |
| When it fails | Paper fallback; who to call; never reinstall or copy files on their own | |

## 2. Daily check (days 1–7)

| Day | Orders | Sales (system) | Cash counted vs expected | Card / UPI vs terminal / bank | Refunds (count, total, all with reasons) | Backups present (auto + manual) | Printer / KOT problems | Discrepancies, and how explained | Manager initials |
|---|---|---|---|---|---|---|---|---|---|
| 1 | | | | | | | | | |
| 2 | | | | | | | | | |
| 3 | | | | | | | | | |
| 4 | | | | | | | | | |
| 5 | | | | | | | | | |
| 6 | | | | | | | | | |
| 7 | | | | | | | | | |

## 3. Acceptance criteria (end of day 7)

| # | Criterion | Met? |
|---|---|---|
| A1 | Every day's card / UPI total equals the terminal / bank settlement, or every difference is explained | |
| A2 | Cash differences within the restaurant's normal tolerance, or explained | |
| A3 | No order charged twice; no payment recorded without the money being received | |
| A4 | Every refund has a reason and an actor in the audit log | |
| A5 | A backup existed for every day, and one restore test was done by engineering on a copy (never on the live data) | |
| A6 | No unplanned restart lost an order (any crash is listed with what was recovered) | |
| A7 | Staff can run service without the engineer on site | |

## 4. Sign-off

| Role | Name | Accept / reject | Date | Signature |
|---|---|---|---|---|
| Owner | | | | |
| Manager | | | | |
| Engineer | | | | |

A rejection names the criterion and the decision taken: continue the pilot, fix and repeat, or roll back
(`rollback-runbook.md`).
