# RESTORA module acceptance matrix

| | |
|---|---|
| Date | 2026-11-16 |
| Scope | Modules that exist in the code. Excluded: multi-outlet operations, SBI UPI (fail-closed stub only), online gateways, aggregator partner APIs (mock adapters only), full offline Cloud Sync |
| Levels | **L2** = server/domain test on SQLite (run on the final tree, `FINAL_REGRESSION_REPORT.md`). **L3** = same on PostgreSQL (CI). **L4** = browser E2E on a production build (CI). **L5** = packaged desktop / devices |
| Rule | A row is PASS only at the level shown. L3/L4 are NOT RUN on this tree; L5 hardware is BLOCKED |

## 1. POS and order management

| Requirement | Evidence (tests/…) | L2 | L3 / L4 / L5 |
|---|---|---|---|
| Create / update / cancel orders, status transitions | `domain/pos-backend`, `order-ops`, `flows`, `workflows`, `batch3-pos-workflow` | PASS | NOT RUN |
| Duplicate submission (idempotency keys) | `domain/idempotency-refunds`, `db/*idempotency*` | PASS | NOT RUN |
| Concurrent updates at one outlet (20-way burst: retryable 503, never a wrong number) | `db/` concurrency suite | PASS | NOT RUN |
| Table association, floor operations | `domain/floor-extras`, `table-qr*` | PASS | NOT RUN |
| Customer token numbering (cyclic) | `domain/token-cyclic` | PASS | NOT RUN |
| Persistence / error recovery after crash | `ops/infrastructure` (outbox recovery) | PASS | NOT RUN |

## 2. KDS / KOT

| Requirement | Evidence | L2 | Other |
|---|---|---|---|
| Ticket creation, rounds, status transitions, timestamps | `domain/kitchen-production`, `kot-lifecycle-timestamps`, `prep-times` | PASS | NOT RUN |
| Void after KOT, billing consequences | `domain/kitchen-void-billing` | PASS | NOT RUN |
| Duplicate ticket prevention under concurrency | `db/` concurrency ("one KOT") | PASS | NOT RUN |
| Printing safety, Windows printing, reprint | `domain/printing-safety`, `windows-printing`, `bill-printing` | PASS (simulated) | **Hardware BLOCKED** (HW-01) |
| Reconnection / restart recovery (queued print → FAILED, never auto-resent twice) | `ops/infrastructure` | PASS | L5 NOT RUN |

## 3. Reservations

| Requirement | Evidence | L2 | Other |
|---|---|---|---|
| Create, reschedule, arrive, no-show, walk-in conversion | `domain/reservations`, `reservation-lifecycle` | PASS | NOT RUN |
| Invalid ranges, duplicates, concurrent booking conflicts | `domain/reservation-concurrency` (also in CI's PostgreSQL subset) | PASS | L3 NOT RUN on this tree |

## 4. Inventory and replenishment

| Requirement | Evidence | L2 | Other |
|---|---|---|---|
| Stock deductions from recipes, adjustments, ledger (append-only) | `domain/recipes`, `recipe-cycle`, `advanced-inventory`, `db/append-only` | PASS | NOT RUN |
| Negative stock handling, wastage, expiry | `domain/production-wastage`, `expiry`, `advanced-inventory` | PASS | NOT RUN |
| Forecasting edge cases | `domain/forecast` | PASS | NOT RUN |
| Replenishment suggestions, alerts, draft indents | `domain/reorder`, `replenishment-alerts`, `indent-issue` | PASS | NOT RUN |
| Imports (stock, recipes) bounded and atomic | `domain/stock-import`, `recipe-import`, `csv-parse`, `db/` "failed import leaves nothing behind" | PASS | NOT RUN |

## 5. Procurement and RFQs

| Requirement | Evidence | L2 | Other |
|---|---|---|---|
| Suppliers, RFQ, quotation comparison, vendor selection | `domain/rfq`, `inventory-procurement` | PASS | NOT RUN |
| Purchase orders, queue, duplicates, invalid transitions | `domain/procurement-queue`, `purchasing-rules` | PASS | NOT RUN |
| Interrupted operations | Transactions per operation; no dedicated "kill mid-RFQ" test | PARTIAL | — |

## 6. Billing

Implemented: split billing (item-wise / equal / custom), multiple tender methods recorded at the counter, discounts,
refunds against recorded payments, GST without GSTIN, receipt templates. **No live payment gateway** is active: SBI
UPI is not implemented (fails closed, `domain/sbi-upi-fail-closed`); Razorpay is retired except legacy settlement.

| Requirement | Evidence | L2 | Other |
|---|---|---|---|
| Item-wise / equal / custom splits; property-based invariants | `domain/bill-split`, `bill-split-property`, `split-billing`, `guest-split-reorder` | PASS | NOT RUN |
| Overpayment prevention, balance integrity | `domain/payment-balance`, `payment-hardening` | PASS | NOT RUN |
| Duplicate operation prevention | `domain/idempotency-refunds` | PASS | NOT RUN |
| Refunds | `domain/idempotency-refunds`, `gateway-refunds` (legacy) | PASS | NOT RUN |
| Decimal precision (no float money) | `db/decimal-precision` | PASS | L3 in CI |
| Tax / invoice wording | `domain/tax-without-gstin`, receipt template tests | PASS (code) | **Qualified tax review BLOCKED** (COMP-01) |

## 7. Analytics and reports

| Requirement | Evidence | L2 | Other |
|---|---|---|---|
| Calculations, aggregations | `domain/analytics`, `analytics-p5`, `reports`, `finance`, `finance-p4` | PASS | NOT RUN |
| Date boundaries, time zones, business day | `domain/timezone`, `business-day-calendar`, `clock-skew` | PASS | NOT RUN |
| Tenant isolation | `domain/org-isolation`, `security/*` | PASS | L3 NOT RUN |
| Exports (bounded, secure, lifecycle) | `domain/export-jobs`, `export-lifecycle`, `export-security` | PASS | Durable hosted storage BLOCKED (INC-14) |
| Large data sets | `docs/performance-and-load-test.md`, `scripts/ops/load-test.mjs` (historical) | NOT RUN this tree | — |

## 8. QR ordering (hosted only; deferred in the desktop edition)

`domain/qr-transaction`, `qr-payment-gate`, `common-qr`, `upi-checkout-flow` (emulator): L2 PASS. Guest QR ordering
requires online payment, and no production payment provider is active, so **it is not launchable**. Treat it as
unavailable in this release.

## 9. Gaps found

| Gap | Severity | Action |
|---|---|---|
| No "interrupted RFQ / PO" fault-injection test | Low | Add if procurement is in the launch promise |
| No L3/L4 run of any module on this tree | P0 for release | CI run |
| Hardware (printers, cash drawer, KDS screen) | P1/P2 per release promise | HW-01 |
