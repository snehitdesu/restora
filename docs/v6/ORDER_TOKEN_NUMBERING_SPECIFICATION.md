# Order token and kitchen-ticket numbering specification

V6 increment 2. Status, evidence and open items: `RESTORA_V6_EXECUTION_TRACKER.md`. The business day is defined
once, in `BUSINESS_DAY_SPECIFICATION.md`, and this document relies on it.

## 1. Two numbers

| Number | What it is | Series | Code |
|---|---|---|---|
| **Customer token** ("Token T17") | The number the guest holds and the counter calls out. One per order | Per **outlet × business day**, from 1 | `domain/token.ts`, `services/orderToken.ts` |
| **KOT number** ("KOT 12") | One per kitchen ticket (an order has one per station and round) | Per **outlet**, continuous, never reset | `services/kot.ts nextKotNumber` |

Both come from the outlet's document counter table `InvoiceSequence` (`services/counters.ts`). Invoices and credit
notes keep their own rows in the same table (`invoicing.ts`):

| kind | period (`fiscalYear` column) |
|---|---|
| `INVOICE`, `CREDIT_NOTE` | financial year, e.g. `2026-27` |
| `KOT` | `ALL` |
| `ORDER_TOKEN` | business date `YYYY-MM-DD` |

## 2. Token rules

1. **Issue point: confirmation.** A token is issued when the order is first sent to the kitchen
   (`kot.createKOTsForOrder`: POS, captain, guest QR after payment, prepaid release, aggregator). An order with nothing
   for the kitchen gets its token when it is settled (`payment.settleOrderTx`). A held or saved bill has no token.
2. **In the confirming transaction.** The counter increment runs in the same transaction as the confirmation. If the
   confirmation rolls back, so does the increment: the series stays gap-free and no number is lost or reused.
3. **Once per order.** Assignment is compare-and-set (`tokenNo IS NULL`). Later rounds, moves, payments and reprints
   keep the token.
   - **Split:** the split-off bill shares the original's token, because the food on it was ordered under that token.
     For this reason `Order(outletId, tokenDate, tokenNo)` is indexed but not unique; the counter is what makes each
     issue unique.
   - **Merge:** a target that has a token keeps it. A target without one (a held bill) takes the merged order's token.
     The folded order's token is retired.
4. **Never reused.** Cancelling or refunding an order retires its token, and the counter never goes back.
5. **Business date.** The date is the outlet's business date at the moment of issue (`toBusinessDate` on the outlet
   calendar, `services/businessDay.ts outletDayCalendar`). It is the same function that day close, finance and reports
   use. It is stored on the order (`tokenDate`) and never recomputed, so a later business-day rule change does not
   move tokens already issued.
6. **Label as issued.** `token` = the outlet's optional prefix (`Outlet.tokenPrefix`: 1–4 of `A–Z 0–9 -`, stored in
   upper case) + the number. Because the label is stored, changing the prefix affects new tokens only.
7. **Restaurant isolation.** Counter rows are keyed by outlet. Outlets belong to exactly one restaurant
   (organization), so two restaurants can never share a series. Every read path (order, bill, search, sync, guest)
   is scoped as before. The isolation is enforced by the application, not by PostgreSQL RLS (see
   `RESTORA_V6_SECURITY_PLAN.md`).

## 3. Concurrency

- **PostgreSQL:** one `INSERT … ON CONFLICT (outletId, fiscalYear, kind) DO UPDATE SET lastNumber = lastNumber + 1 RETURNING`.
  - **Tokens** run it in the caller's transaction. Concurrent confirmations at one outlet queue on the row lock: new-order
    placement runs at READ COMMITTED (`orders.ts`, `NEW_ORDER_TX`), so the second caller waits and gets the next number.
    Under SERIALIZABLE (firing a held bill, settlement without a KOT) a concurrent issue is a serialization failure that
    `runInTx` retries. Tokens are gap-free: a rolled-back transaction takes its number with it.
  - **KOT numbers** (increment 3) run it as one autocommit statement on a dedicated two-connection pool, outside the
    caller's transaction. Measured before the change (2026-11-13, PostgreSQL 16): 1 of 20 concurrent round-sends at one
    outlet ran out of retries on the counter row. Outside the transaction the statement only waits for the row lock
    for one UPDATE and cannot cause a serialization failure. Trade-off: a rolled-back or retried transaction leaves a
    gap in the KOT series (a kitchen reference, not a fiscal number); a number is still never handed out twice. A
    dedicated pool, not the main one, because the caller holds a main-pool connection for its interactive transaction.
- **SQLite (desktop):** writers are serialized (`runInTx` queue), so a plain upsert is atomic.
- **Replaced:** the server-wide PostgreSQL sequence `kot_number_seq` (defect ACC-D3). It numbered every outlet of
  every restaurant from one series. It is left in place but unused, so the previous release still runs after a
  rollback.

## 4. Where the token is shown

| Surface | Where |
|---|---|
| POS | Open-orders list, running-order bar, "sent to kitchen" toast, payment dialog |
| Captain app | Order header |
| KDS | Ticket card: large token above the KOT number |
| Printed KOT | `TOKEN T17` in large type; the KOT number below it |
| Bill / receipt (screen and print) | Token line under the title |
| Payment acknowledgment | Token line |
| Guest order tracking (`/o/[orderId]`) | Status meta: "Token T17"; `GuestOrderView.token` |
| Search (Ctrl+K) | By label ("T17", "t17", "token T17") or by number ("17", "token 17"). Results show the token and its business date, newest first, and are limited to the caller's restaurant and outlets |
| Reports | Orders report / CSV: `Token`, `Token day` columns. Finance payments and refunds: "Order" column |
| Outlet settings | Token prefix field |
| Sync wire | `WireOrder.token / tokenNo / tokenDate`, only when issued. An order without a token keeps its previous revision hash |

## 5. Desktop and Cloud Mode

- A desktop issues its own tokens from its own SQLite counter.
- A cloud-mirrored order (guest QR through Cloud Mode) keeps the **cloud's** token label as issued
  (`sync/mirror.ts`). The desktop never re-numbers it, because it is the number the guest holds.
- **Known limitation, to be resolved in increment 16 (sync v2):** an outlet that takes orders on both the desktop and
  the cloud runs two token series for the same business day. Two orders can then show the same number. Mitigation
  until then: give the cloud outlet a different prefix (for example `Q`) from the desktop outlet.

## 6. Migration `20261113120000_order_tokens` (SQLite and PostgreSQL)

The migration is additive:

- `Outlet.tokenPrefix`
- `Order.tokenNo`, `tokenDate`, `token`, plus the index `(outletId, tokenDate, tokenNo)`
- A `KOT` counter row per outlet that has tickets, seeded from `MAX(Kot.number)` so numbering continues without reuse

Existing orders keep no token. On rollback the previous release ignores the new columns and rows. On PostgreSQL that
release still has `kot_number_seq`, whose next value may be lower than numbers the counter issued in the meantime. The
`Kot(outletId, number)` unique index then rejects the duplicate: a ticket is never numbered twice, but that placement
fails. **Rollback step (PostgreSQL):** before starting the previous release, run
`SELECT setval('kot_number_seq', GREATEST((SELECT COALESCE(MAX("number"), 0) FROM "Kot"), 1));`. SQLite needs no step,
because the previous release reads `MAX(number) + 1`.

## 7. Tests

| File | Covers |
|---|---|
| `tests/db/order-token.test.ts` | Issue rule, rollback, idempotency, per-outlet / per-restaurant series, new business day, cancel, split, merge, prefix, 50-way concurrency, 20 concurrent round-sends (increment 3: zero failures on PostgreSQL), rollback = no token gap / KOT gap on PostgreSQL only, two restaurants in parallel, bill / KOT / guest / wire / search (with isolation) |
| `tests/db/token-business-day.test.ts` | Token date = finance business date at 00:00 / 01:30 / 03:59 / 04:00, midnight and 04:00 outlets |
| `tests/acceptance/token-and-bill.test.ts` | TOK-01..TOK-07; TOK-08..TOK-10 replace TOK-GAP-1..3 |
| `e2e/order-token.spec.ts` (TOKEN-001) | Browser, production build: send a takeaway order; the token in the toast, open orders, bill, KDS ticket (first line and accessible description) and Manager search |
