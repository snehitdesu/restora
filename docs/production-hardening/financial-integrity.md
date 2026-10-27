# Financial integrity — Batch 1 (2026-10-27, second hardening pass)

Branch `feat/production-hardening`, starting HEAD `3576cc9`. One additive migration on both engines:
`20261101100000_gateway_refunds_discount_policy` (two new tables, no column changes; `readiness.ts`
`EXPECTED_MIGRATION` moved to it).

## 1.1 Gateway refunds outside the database transaction — CONFIRMED BUG, fixed

**Before.** `refundPayment` called `gateway.refund()` inside `runInTx` (Serializable, 20 s interactive timeout, retried
on serialization conflicts). Consequences, all reachable:

- the gateway refunds, then the local transaction times out or conflicts → money returned to the guest, no Refund row,
  nothing for staff to find;
- the request is retried by the transaction loop → the gateway is asked again (safe only if it dedupes by key —
  Razorpay does not: the key only goes into `notes`);
- a staff retry after an error used a new random key when the client sent none → a second refund at Razorpay;
- on SQLite the single write lock was held during a network call (every other write in the restaurant waited).

**After** (`src/server/services/payment.ts`):

1. `GatewayRefund` row (PENDING) written in its own transaction **before** the gateway is called. It reserves the
   amount; a payment has at most one request waiting (PostgreSQL: `lockInTx` per payment; SQLite: one writer).
2. Gateway called with no transaction open, with the request's stable `gatewayKey` (the client Idempotency-Key when sent).
3. Outcome written:
   - success → Refund row + credit note + statuses (`recordRefundTx`, the old book-keeping unchanged), request SUCCEEDED;
   - definite refusal (gateway never asked, `ProviderUnavailableError`, non-retryable `REJECTED` / `NOT_CONFIGURED`)
     → FAILED, reservation freed, 422 to the user;
   - anything else (timeout, network, 5xx, unexpected reply) → **UNKNOWN**, HIGH `RECONCILIATION_MISMATCH` anomaly,
     409 "do not refund again"; never inferred as success or failure;
   - gateway succeeded but the local write failed → UNKNOWN with the gateway's refund id kept in `lastError` /
     `providerRef` (409 says so);
   - process stops mid-call → PENDING older than `GATEWAY_REFUND_CALL_DEADLINE_MS` (2 min) counts as UNKNOWN.
4. Recovery:
   - a gateway `refund.processed` webhook settles the open request with the same payment and amount (staff reason and
     name kept);
   - `retryGatewayRefund` re-sends the **same key**, only when the provider declares `refundIdempotent`
     (mock, UPI bank emulator — verified in `tests/support/upiBankEmulator.ts`); Razorpay and SBI are not marked, so
     they are never re-sent automatically;
   - `resolveGatewayRefund` (payment.refund + password re-confirmation): REFUNDED with the gateway's refund reference →
     books written exactly as for any refund; NOT_REFUNDED → FAILED, amount freed; who / when / what they checked kept;
   - Finance → Payments & refunds shows "Refunds needing a check" with Settle (and Ask again where safe).
5. Over-refund impossible: remaining = amount − Σ refunds − Σ open reservations (`recordRefundTx`).

No SBI endpoint, credential or behaviour was invented: `sbi_upi` still refuses (`ProviderUnavailableError` → FAILED,
nothing moved). Retry safety for SBI must be confirmed from SBI's documentation before `refundIdempotent` is set.

## 1.2 Refund reasons — implemented (decision taken as the prompt's default; reversible)

`refundReason`: trimmed, 3–500 characters, required by the service for every refund (counter, gateway, webhook and
aggregator callers all supply one). Kept on Refund, the credit note, the GatewayRefund and the audit row; there is no
update path for a refund (append-only), so a reason cannot be changed later. Legacy rows with a null reason are shown as
"—". The refunds list now shows **By** (the staff member; "System" for webhooks / aggregator cancellations). The dialog
marks Reason required.

## 1.3 Discount authorization — ENFORCED since 2026-10-27 (approved limits)

`src/server/services/orderDiscountPolicy.ts`, table `DiscountPolicy` (one row per organization).
- Approved 2026-10-27: cashier 5 %, manager 20 %, Owner 100 % (never limited); admin / area manager keep the 100 %
  already proposed (not part of the approval; the Owner can lower it).
- Default (no row): **enforced** at those limits (`APPROVED_DISCOUNT_LIMITS`). No migration and no data change: the
  default is in code, and a saved Owner row (including `enforced: false`) still wins.
- Only the Owner (`org.manage`, route `PATCH /api/staff/discount-policy` with `settings.manage` re-auth) can change or
  enforce them; audited before / after; limits must not fall with seniority.
- When enforced: staff discount = Σ line discounts + order discount − applied coupon, as % of value before discounts,
  exact decimals; checked after the order discount, a line discount, a quantity change and a removed line
  (`discountGuardTx`). Refused only if the result is above the person's limit **and** went up, so a manager-approved
  discount survives a cashier's later edits. The audit row records `policy: { discountPct, limitPct }`.
- "Approval" = the discount is applied by someone whose limit covers it (the audit row names them). An in-place
  second-person PIN approval was not built (needs a product decision on the counter flow).
- Not a bypass: split bills share the order discount by value and move line discounts with their lines (total
  discount unchanged); merges refuse discounted bills; repeated / stepped discounts are measured as the bill total.
- Closed 2026-10-27 (enablement pass): a split may not leave either bill above the larger of the source bill's
  percentage and the person's limit (one paisa of rounding allowed per rounded share), so a cashier cannot move a
  discounted line onto its own bill and top up the rest; `removeVoidedItem` now runs the guard; line edits and line
  removal take the order's lock like the order discount (concurrent line + order discount on PostgreSQL); an open item
  whose price with add-ons is negative is refused (it was a discount without `order.discount`).
- Not covered: external POS imports (`pos.ts`) record the external system's discount as sent; a coupon (configured
  promotion) is outside the staff limit; an open item's free-entered price has no reference price to measure against.

## 1.4 RFQ partial awards — CONFIRMED DESIGN RISK, explicit rules implemented

Found: PO and supplier-bill totals are goods + line tax only (no freight / charge columns anywhere in payables); the
quotation's whole freight and fixed discount were written onto the PO notes "to be billed as quoted" even when only part
of the quotation was awarded, so a part order carried the whole quotation's freight.

Now (`rfq.ts`, `allocateQuoteCharges`, `previewRfqConversion`, `GET /api/procurement/rfqs/:id/conversion`):
- full award (awarded goods ≥ quoted goods) → AS_QUOTED;
- part award → the buyer chooses per supplier at conversion (`charges: { vendorId: "AS_QUOTED" | "PRORATED" }`);
  with no choice the PO says **UNRESOLVED CHARGES** and no figure is invented;
- PRORATED = by the awarded share of the quotation's goods value, rounded to the paisa;
- the PO notes state the expected payable = PO total + freight − discount; the PO's audit row records basis, partial,
  freight, discount, quoted and awarded goods. Line-level discount % was already applied in the rate.
- Freight is taken as quoted (no tax added by RESTORA). The comparison screen's per-line proration remains an estimate
  for ranking only (labelled in `compareRfq`).
- Not done (larger design change, decision needed): freight / charge columns on POs and supplier bills so payables
  include them; three-way match of charges.

## 1.5 Reconciliation

`findFinancialViolations` gained `gateway_refund_unlinked` (SUCCEEDED request without its Refund row) and
`gateway_refund_overheld` (refunds + open reservations > payment). Every report, analytics and P&L figure keeps reading
Refund rows only, so an unconfirmed gateway refund is never counted as money returned until it is settled. Previously
verified (Phase B): overpaid / refund_status / paid_not_covered / invoice rules.

## Tests (SQLite, this laptop, sequential)

| Command | Result |
|---|---|
| `npx vitest run tests/domain/gateway-refunds.test.ts tests/domain/idempotency-refunds.test.ts` | 19 passed (then +1 integrity test: 11 in gateway-refunds) |
| `npx vitest run tests/domain/discount-policy.test.ts` | 7 passed |
| `npx vitest run tests/domain/rfq.test.ts` | 18 passed (3 new) |
| batch A: payment-hardening, payment-balance, finance, finance-p4, split-billing, qr-transaction, kitchen-void-billing, money-desk, upi-checkout-flow, order-ops, admin-queries, bill-printing, crm-loyalty, integrations-p7, ops/infrastructure | 15 files, 231 passed |
| batch B: analytics, analytics-p5, flows, growth-coupons, growth-loyalty-tiers, growth-referrals, idempotency-refunds, inventory-procurement, reports, integration/restaurant-day, qa/restaurant-day, rfq, discount-policy, gateway-refunds, auth/reauth-client, auth/session-security, ui/backoffice-modules, ui/reauth-dialog, api/routes | 19 files: 253 passed, 2 failed → the 2 were refund calls without a reason in session-security; fixed; rerun 48/48 |
| db/decimal-precision, db/append-only, db/invariants, ops/expected-migration, desktop/migrator, desktop/backup, sync/desktop-prisma-boundary, desktop/edition-boundary | 1 failure (pinned Decimal count 142 → 146), fixed, rerun 11 passed / 6 PG-only skipped; others passed (82 passed, 7 skipped in the run) |
| scoped `tsc` over every changed .ts/.tsx (foreground) | exit 0 |
| `eslint --no-eslintrc -c .eslintrc.json` over changed files | exit 0 |
| `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url file:<scratch> --exit-code` | "No difference detected", exit 0 |

Not run here: the PostgreSQL migration against a PostgreSQL shadow database (generated with `prisma migrate diff`
from the HEAD-derived PG schema to the new one; needs a PG run), the PostgreSQL suite (the per-payment advisory lock
interleaves for real only there), web build, E2E.
