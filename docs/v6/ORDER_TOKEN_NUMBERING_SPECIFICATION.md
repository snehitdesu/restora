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
4. **Never reused** (daily mode). Cancelling or refunding an order retires its token, and the counter never goes back.
   Outlets use **cyclic mode** (§8) by default: it reuses numbers on purpose, but never while another live order holds one.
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

## 8. Cyclic token range (the default)

Counters call a small set of numbers (token boards, numbered pagers). Every outlet, new and existing, numbers tokens
**1–30 in a loop** unless an administrator changes the range or switches to the daily series. Settings › Outlets ›
**Tokens** (`outlet.manage`).

| | Cyclic (default, 1–30) | Daily |
|---|---|---|
| Numbers | `tokenRangeMin`..`tokenRangeMax` in a loop (presets 1–20, 1–30, 1–50; any 1 ≤ min < max ≤ 999) | 1, 2, 3 … per business day |
| Reuse | after release, and only when the cursor comes round again | never |
| Storage | `ORDER_TOKEN_CYCLE` counter (period `ALL`, last number issued) + `ActiveToken` (one row per held number) | `ORDER_TOKEN` counter per business day |

Code: `domain/token.ts` (`pickCyclicToken`, `tokenRangeProblem`), `services/orderToken.ts`, `services/counters.ts`
(`lockCounter`, `setCounter`, `raiseCounter`). Migration `20261115100000_cyclic_tokens` (SQLite + PostgreSQL, additive).

**Rules**

1. **Issue point unchanged:** confirmation (first kitchen send, or settlement without a ticket), once per order, label
   and business date stored as issued (§2).
2. **Cursor.** The next token is the first number at or after *last issued + 1* that no live order holds, wrapping
   at the maximum. A number released early is **not** reissued before the cursor reaches it. The cursor only moves
   when a token is issued, and never moves back on release.
3. **Held.** A number is held by an `ActiveToken` row, unique per `(outletId, number)`: two live orders can never hold
   the same number, whatever the application does. A split bill shares its order's row (`Order.activeTokenId`); the
   number is free only when no order holds it.
4. **Full range.** Every number held → the confirmation is refused with 409 *"All customer tokens 1–30 are in use"*
   (it says how many belong to settled orders). The kitchen send rolls back: the order stays held, nothing is created,
   the cursor does not move. Never a duplicate, never a number outside the range.
5. **Release** (`Order.tokenReleasedAt` is set; the label stays on the order for receipts and reprints):
   - the order is **cancelled** (also: merged away) or **refunded**;
   - the order is **paid AND every kitchen ticket is served or cancelled** (payment alone is not hand-over: a prepaid
     takeaway keeps its number until the food is out; a table that has eaten but not paid keeps it too);
   - a manager releases one order (`POST /api/orders/:id/token/release`, `order.cancel`, audited) or all settled
     orders (`POST /api/master/outlets/:id/tokens/release-settled`, `outlet.manage`, audited);
   - **day close** releases the numbers still held by that day's settled orders (kitchens that never mark tickets
     served), recorded on the day-close audit row.
6. **Reopened order.** A released order that sends more food holds a number again: its own if still free, else the
   next one from the cursor (audited, printed on the new ticket). Never a duplicate.
7. **Merge.** A target without a token takes the merged order's number *and* its hold; otherwise the merged-away
   order's number is released.
8. **Range changes** (take effect for the next confirmation):
   - held numbers are never released or renumbered by a change;
   - a range that leaves held numbers outside it is refused (409, listing them) until the administrator confirms;
     those orders keep their tokens and those numbers are not issued again;
   - the cursor is kept; only a cursor outside the new range restarts the loop at the minimum.
9. **Upgrade and mode switches.** The first cyclic token at an outlet (also the first one after this release is
   installed) first holds the numbers of that day's live orders that already carry a daily number in the range. Daily → cyclic holds the numbers of today's live orders inside the range (so a new order never
   repeats a number a guest is waiting with). Cyclic → daily raises today's daily counter past the highest token
   issued today; held numbers stay held until their orders are released.

**Concurrency.** The cursor row is locked in the confirming transaction (`lockCounter`: PostgreSQL
`INSERT … ON CONFLICT DO UPDATE … RETURNING` takes the row lock; SQLite writers are serialized by `runInTx`). Under
READ COMMITTED (new-order placement) a second confirmation waits and then reads the new cursor and holds; under
SERIALIZABLE a conflict is retried by `runInTx`. The unique `ActiveToken (outletId, number)` is the final guard.

**Desktop and Cloud Mode.** Each database holds its own cycle. An outlet that takes orders on both a desktop and the
cloud (Cloud Mode, §5) must not use the same numbers on both: give them **non-overlapping ranges** (for example
desktop 1–30, cloud 31–40) or different prefixes. Mirrored cloud orders show the cloud's token and hold no local number.
No distributed allocation is attempted.

**Tests.** `tests/domain/token-cyclic.test.ts` (the rule, including a 500-step property run),
`tests/db/order-token-cyclic.test.ts` (channels, release lifecycle, split / merge, reopen, full range, range and mode
changes, idempotency, concurrency), `tests/api/token-routes.test.ts` (permissions, 409 / confirm, release),
`tests/ui/token-settings.test.tsx` (the settings dialog).
