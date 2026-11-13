# KOT printing intelligence and readability: specification

| | |
|---|---|
| Work item | **3b**: KOT Printing Intelligence & Readability. Approved V6 scope 2026-11-13. Attached to increment 3 (KOT), tracked separately, separate commit. Increments are **not renumbered**. |
| Status | Specified; NOT STARTED (it starts once increment 2 is verified and committed) |
| Owner files | `src/server/services/kot.ts`, `src/server/services/printing.ts` (`kotData`, `printKot`, `autoPrintKots`), `src/integrations/printer/escpos.ts` (`kotDoc`), `src/integrations/printer/html.ts` (Windows page), `src/server/services/orders.ts` (order cancel, line void) |
| Not touched | Customer bills, receipts, payment acknowledgments, invoices, order lines, totals, tax, inventory consumption |

## 1. Current behaviour (inspected 2026-11-13 at `1a682d4` plus the uncommitted increment 2 code)

**Batching (`kot.createKOTsForOrder`).** Every call takes the order lines that are not yet on a ticket (`kotItems` empty) and creates one KOT per station for them. Each `OrderItem` becomes one `KotItem`, 1:1: `name` and `qty` are copied, and `orderItemId` is linked.
- Callers: placement with `submit`, `addOrderRound`, `fireOrderItems`, guest QR release, prepaid release and aggregators.
- A later round therefore always gets **new** KOTs, and lines already sent are never touched. Rule B already holds structurally.
- What is missing is any **identification** of the round on the ticket.

**POS cart.** `features/pos/cart.ts` `lineKey` (menu item, variant, modifier options, notes) merges identical adds inside one cart. Several `OrderItem` rows for the same preparation can still reach one batch, because:
- (a) a held bill accumulates rounds and is then fired once;
- (b) the captain app, the guest QR basket and aggregator payloads build their lines independently;
- (c) a cart line whose note is edited to match another line is not re-merged;
- (d) the API accepts duplicate lines.

**Printing (`printing.kotData` and `escpos.kotDoc`).**
- One printed line per `KotItem`, `"<qty> x <name>"`, in double size.
- Modifiers come from `orderItem.modifiers` and the note from `orderItem.notes`.
- `CANCELLED` items are filtered out.
- Width is the printer's characters per line (58 mm = 32, 80 mm = 42/48).
- Text is reduced to printable ASCII. No code page is selected (`ESC t` is never sent).
- Reprints are marked `*** REPRINT ***`, need a reason, are audited, and use a fresh dedupe key. First prints are deduplicated per KOT and printer (`kot:<id>:<printer>`).

**Cancellation.**
- The KDS cancels a whole ticket (status `CANCELLED`).
- `orders.cancelOrder` cancels all live tickets.
- `removeVoidedItem` removes a line from the bill only after the kitchen has voided it.
- `autoPrintKots` skips cancelled tickets. **Nothing is printed when a ticket that was already printed is cancelled.**

## 2. Defects

| ID | Defect | Evidence |
|---|---|---|
| KOT-D1 | Identical preparations in one batch print as separate lines ("2 x Paneer Butter Masala", "3 x Paneer Butter Masala") instead of one aggregated line | `kotDoc` iterates `kot.items` 1:1 |
| KOT-D2 | A later round is not identified: a kitchen with a printer and no KDS cannot tell that a ticket adds to an order already in progress | `KotData` has no round or order context |
| KOT-D3 | Cancelling a ticket or order that was already printed sends nothing to the kitchen printer, so a kitchen without a KDS keeps cooking | `autoPrintKots` filters out `CANCELLED`; there is no void document |
| KOT-D4 | Readability:<br>- The quantity is not visually separate from the name (both are part of one double-size string).<br>- No separation between items.<br>- Variant and modifier lines are not emphasised.<br>- When a token exists, `KOT n` is shrunk to normal size but the table is not emphasised in double size.<br>- The time line is unlabelled. | `kotDoc` |
| KOT-D5 | Characters outside ASCII are silently dropped (for example, Devanagari or Telugu dish names print empty) | `ascii()` strips them; there is no code page |

## 3. Grouping semantics (rule A)

The grouping is a **print-time view only**. `OrderItem`, `KotItem`, totals, tax, inventory and the KDS data model stay 1:1 and unchanged.

Two live (not `CANCELLED`) items of **the same KOT** print as one line with the summed quantity only when **all** of the following are equal:
1. `menuItemId` (open items without a menu id: the exact name);
2. `variantId`;
3. the multiset of modifier option names (sorted), add-ons included;
4. the preparation note (`orderItem.notes`, trimmed; empty and null are equal);
5. the station (implied: one KOT per station);
6. the printed name, as a guard against renamed items.

Anything else prints separately. Order of lines: first appearance in the batch. Quantity is the sum of `Decimal` values, printed without trailing zeros ("5", "1.5").

Items are **never** merged across KOTs. A later round always prints its own ticket with its own quantities (rule B).

## 4. Round identification (rule B)

Each KOT of an order at a station prints its round number. The round is the KOT's position among that order's tickets for that station, by `createdAt` then `number`.
- A ticket with round > 1 prints **`ADD-ON: ROUND n`** and **`Earlier KOT: <numbers>`** under the header.
- Round 1 prints **`NEW ORDER`**.

## 5. Cancellation, modification, reprint (rule C)

- **Ticket or order cancelled after it was printed:** a **VOID** document is queued on the same printers. Header `*** VOID ***`, then KOT number, token, table and the voided lines with quantities. Dedupe key `kotvoid:<kot>:<printer>`, at most once.
  - It is printed only if the ticket had a successful or queued first print.
  - It is sent after commit and never throws, like `autoPrintKots`.
- **Quantity reduction or line removal:** the existing workflow allows a line to leave the bill only after the kitchen voided its ticket (`removeVoidedItem`), so no partial quantity change is ever communicated silently. No new mutation is introduced.
- **Reprint:** always `*** REPRINT ***` plus the original print time. It creates no `KotItem`, no KOT number and no quantity; it only reads.
- **Split:** the moved items go to a twin KOT (`orderOps` split), which is already the case. A reprint of either ticket shows its own lines; nothing is printed automatically.
- **Merge:** tickets move with their lines; nothing is printed automatically.

## 6. Physical readability (rule D)

Layout for 32 / 42 / 48 characters, all via existing ESC/POS commands (no new package):

```
   TOKEN T17          (double, bold, centred)
   TABLE 12           (double, bold, centred; channel when no table)
KOT 245  · KITCHEN      #K3F9QZ   (bold)
NEW ORDER | ADD-ON: ROUND 2 (Earlier KOT: 241)
Sent 19:42
================================
 5  PANEER BUTTER MASALA    (double, bold: qty column + name, wrapped under the name)
    > Large
    + Extra cheese
    !! NOTE: less spicy, no onion  (bold)
--------------------------------
 3  BUTTER NAAN
================================
Items: 2   Qty: 8
```

- Quantity in a fixed left column, so it is never wrapped away from its name. The name wraps at half width under itself.
- A thin rule between items. Variant, modifier and note lines are wrapped with an indent and never clipped.
- Item, quantity, table and token lines are double size and bold.
- Footer with the line and quantity totals, for a cross-check by the kitchen.
- Code page: ASCII stays the default. Non-ASCII names are transliterated through NFKD, and anything left unprintable becomes `?` instead of disappearing (KOT-D5). A per-printer code page needs a printer profile and is **out of scope**; it is recorded as a limitation.
- A browser preview does not prove physical readability. Evidence is the byte payload (ESC/POS) and the Windows HTML page, checked against the column width. A physical print needs printer hardware, which is not in the approved environment (hardware register, increment 17).

## 7. Acceptance tests

| # | Requirement | Test | DB |
|---|---|---|---|
| 1 | Identical items in one batch become one line, quantities summed (2 + 3 = 5, 1 + 2 = 3) | service + `kotDoc` | SQLite + PG |
| 2 | Same item, different variant: separate lines | service | SQLite + PG |
| 3 | Same item, different modifiers: separate lines | service | SQLite + PG |
| 4 | Same item, different note: separate lines | service | SQLite + PG |
| 5 | Same item in a later round: new KOT, own quantity, `ADD-ON: ROUND 2`, first KOT unchanged | service | SQLite + PG |
| 6 | Cancellation after printing: one VOID print, never twice | service | SQLite + PG |
| 7 | Quantity modification: no silent change (void-first rule); bill, `OrderItem` and `KotItem` rows unchanged by grouping | service | SQLite + PG |
| 8 | Reprint: marked, no new `KotItem`, number or quantity | service | SQLite + PG |
| 9 | Split bill: twin KOT prints only its own lines | service | SQLite + PG |
| 10 | Merged order: tickets keep their lines; no automatic print | service | SQLite + PG |
| 11 | 58 mm (32 characters): no line exceeds the width; double-size lines ≤ 16 | pure | — |
| 12 | 80 mm (42 and 48 characters): same | pure | — |
| 13 | Long item names wrap under the name, quantity column intact | pure | — |
| 14 | Long notes wrap, indented, nothing dropped | pure | — |
| 15 | Special characters: `₹`, accents, an Indic name, `&<>` in the HTML page | pure | — |
| 16 | Quantity visible on its own column, not clipped (byte payload and HTML) | pure | — |
| 17 | Token, table and order reference present and emphasised | pure + service | SQLite + PG |
| — | Receipts, bills and payment acknowledgments byte-identical before and after | pure snapshot | — |

Existing tests are not weakened: `tests/integrations/escpos*.test.ts`, `tests/db/printing*.test.ts` and the TOKEN tests stay as they are, and assertions are only added.

## 8. Printer-aware architecture, 58 mm and 80 mm (work item 3c, approved 2026-11-13)

Separate commit after 3b. Recorded only; not started.

**What exists.**
- `Printer` has `width` (characters per line, 24–64, default 42) and `paperWidthMm`. A missing paper width is inferred from the characters (≤ 32 means 58 mm).
- `escpos.ts` (`receiptDoc`, `paymentAckDoc`, `kotDoc`, `testDoc`) takes the width.
- `html.ts` sizes the Windows page from the paper width (printable 48 / 72 mm; Font A 32 / 48 characters).
- The layouts themselves are hard-coded per document, and a few lines assume a wide roll (for example `pad()` truncation of long labels).

**Requirements.**
1. **One printer profile per print.** The paper width (58 / 80), characters per line, and whether double size is used are taken from the printer the job goes to. Nothing is laid out at a fixed width.
2. **Both widths, both transports.** 58 mm (32 characters) and 80 mm (42 and 48 characters), on ESC/POS bytes and on the Windows HTML page. The same `Doc` feeds both, as today.
3. **Separate templates.** KOT, customer receipt, bill and payment acknowledgment keep separate layout functions. KOT grouping (§3), round marking (§4) and KOT styling (§6) never apply to customer documents. Receipts and bills are byte-identical to the pre-3c output at the existing widths, proven by snapshot tests at 32 / 42 / 48.
4. **Base layer for the template editor.** Increment 8 builds its 58 / 80 / A4 templates on this profile layer rather than a second one.
5. **No new dependency.** Existing ESC/POS commands only. A printer package, or code-page selection per printer model, needs approval.

**Tests.**
- Payload width checks at 32 / 42 / 48 for every document kind.
- HTML preview checks for 58 / 80 mm.
- Receipt and bill snapshots unchanged.
- A 58 mm printer and an 80 mm printer at one outlet receive the same KOT, each laid out for its own width.

**Dependencies.**
- Increment 2 commit → 3b → 3c → increment 8 (templates).
- Physical verification on both roll widths needs devices: hardware session B-20 (increment 17, external dependency register).
