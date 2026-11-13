# KOT printing intelligence and readability: specification

| | |
|---|---|
| Work item | **3b**: KOT Printing Intelligence & Readability. Approved V6 scope 2026-11-13. Attached to increment 3 (KOT), tracked separately, separate commit. Increments are **not renumbered**. |
| Status | **VERIFIED** 2026-11-14 at L2 (SQLite) + L3 (PostgreSQL), browser regression green (159/159). Physical print on paper: pending hardware (L7, increment 17). Evidence: `RESTORA_V6_EXECUTION_TRACKER.md` |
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

**As built.**
- **Round column.** `Kot.round` (migration `20261114100000_kot_round`, additive and nullable).
  - Every call of `createKOTsForOrder` is one send. All of its station tickets get the same round: one more than the order's highest round (`kot.nextKotRoundTx`).
  - **Concurrency.** Sends of one order cannot interleave:
    - order changes hold the order lock (`orderTx`);
    - a new order is created in the same transaction;
    - the prepaid release runs SERIALIZABLE, so a concurrent send is retried;
    - SQLite has one writer.
  - **Rollback.** The round is derived from the ticket rows, so a send that rolls back leaves no gap.
- **Legacy tickets** (NULL round) print by their position among the order's tickets at the same station. An order that has any legacy ticket counts as already sent once, so its next send is round 2 or later and is never printed as a new order.
- **Split.** A split's twin ticket copies its source ticket's round.
- **Desktop mirror.** Tickets mirrored from the cloud stay NULL (the sync wire carries no round) and are not auto-printed by the desktop.
- **Labels.**
  - Round 1 prints **`NEW ORDER`**.
  - A later round prints **`ADD-ON: ROUND n`** and **`Earlier KOT: <numbers>`**, the order's earlier tickets at the same station.
  - **Same station** means the station record, or, when the outlet has no `KitchenStation` records, the station the ticket's lines were sent to (the key the send split by).

## 5. Cancellation, modification, reprint (rule C)

**As built** (`printing.printKotVoids`, triggered after commit by `kot.updateKOTStatus(… CANCELLED)` and `orders.cancelOrder`).
- **Cancelled after the ticket reached a printer** (first-print job PRINTING, PRINTED, SPOOLED or SIMULATED): one **VOID** slip on that printer.
  - Content: `*** VOID ***`, then token, table or channel, KOT number, order reference, station, the cancellation time and every line as `VOID <qty> x <name>`, ending `DO NOT PREPARE`.
  - Dedupe key `kotvoid:<kot>:<printer>`, so a repeated call prints nothing more.
  - Job `sourceType` is `KotVoid`, so a retry re-renders the VOID slip.
- **Cancelled before it printed** (a Windows job still QUEUED, or a FAILED job waiting for its retry): the job is stopped instead.
  - Status FAILED, error "Ticket cancelled before it printed", no automatic retry; the update is compare-and-set on the status.
  - The cancelled dish can never print after the cancellation. No VOID is needed.
- **Never sent to a printer:** nothing.
- **A cancelled ticket is never printed again:** `printKot`, reprint and `retryPrintJob` refuse it. Auto-print skips it and still prints the order's other tickets.
- **READY tickets** are not cancelled by an order cancellation (existing rule), so they get no VOID.
- **Quantity reduction or line removal:** unchanged existing rules. A sent line's quantity cannot be edited (`updateOrderItem`), and a line leaves the bill only after the kitchen voided its ticket (`removeVoidedItem`). Nothing is changed silently.
- **Reprint:** `*** REPRINT ***` at the top, plus `Reprinted <time>`; the body is the original ticket's. It needs a reason, is audited, and creates no KOT, KOT line, number or quantity.
- **Split:** the twin ticket prints only the lines moved to it. **Merge:** tickets move with their lines; nothing is printed automatically.

## 6. Physical readability (rule D)

**As built** (`escpos.kotDoc` / `kotVoidDoc`; existing ESC/POS commands only: bold, double size, alignment; no new package). The layout at 32 / 42 / 48 characters:

```
         TOKEN T17            (double, bold, centred)
         Table 12             (double, bold, centred; the channel, e.g. TAKEAWAY, when there is no table)
KOT 245                #K3F9QZ  (bold)
           KITCHEN            (bold, centred)
          NEW ORDER           (bold, centred) | ADD-ON: ROUND 2 + "Earlier KOT: 241"
Sent 13/11/26, 7:42 pm
================================
5 x Paneer Butter             (double, bold; the name wraps under itself)
    Masala
    + Spice: Medium           (bold, indented)
    NOTE: less oil            (bold, indented)
--------------------------------
3 x Butter Naan
================================
Items: 2                 Qty: 8 (bold)
```

- **Quantity first.** The quantity leads the item's first double-size line and is never separated from the name: a first word too long for the line is split across it.
- **Wrapping.** Names wrap with a hanging indent at half the columns. Modifiers and notes wrap indented at the full width. Nothing is cut off, at any width.
- **Text.** `kotText`: accents fold to their base letter, `₹` becomes `Rs.`, and runs of characters the printer cannot print become `?` instead of disappearing (KOT-D5). Customer documents keep `ascii()` and are byte-identical, proven by golden hashes at 32 / 42 / 48.
- **Not in scope: code-page selection.** Choosing a code page per printer model needs a printer profile and is out of scope (3c / hardware).
- **Evidence.**
  - Byte payloads and the Windows HTML page are checked against the column width (`tests/integrations/kot-print.test.ts`).
  - Physical print on 58 mm and 80 mm rolls needs hardware, so L7 stays pending (increment 17, B-20).

**Finding KOT-D6 (pre-existing, not changed in 3b; for 3c).** At an outlet without `KitchenStation` records, a ticket has no station record:
- it prints the label `KITCHEN` even when its lines went to `BAR`;
- auto-print routes it only to printers with no station.

A printer configured for station `BAR` therefore never receives those tickets. 3c (printer-aware routing) should key routing and the label by the same station key the send uses.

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

**Test files (as built):**
- `tests/integrations/kot-print.test.ts` (pure, 24 tests): rows 1–4, 5 and 8 (layout), 6 (VOID slip), 11–17, and the golden-hash proof that receipts, reprinted receipts, bills and payment acknowledgments at 32 / 42 / 48 columns are byte-identical to the pre-3b template (`955eff3`).
- `tests/db/kot-print.test.ts` (SQLite + PostgreSQL, 13 tests): rows 1–10 and 17 against the real services, plus:
  - a rolled-back send takes no round;
  - legacy NULL-round tickets print by position;
  - a queued Windows job is stopped on cancellation;
  - cancelled tickets refuse print, reprint and retry.

**Existing tests unchanged:** `phase7-units`, `printer-html`, `token-and-bill`, `printing-safety`, `windows-printing` and `integrations-p7` keep their assertions and pass with the new layout.

## 8. Printer-aware architecture, 58 mm and 80 mm (work item 3c, approved 2026-11-13)

Separate commit after 3b. **IMPLEMENTED 2026-11-14** (verification and commit: `RESTORA_V6_EXECUTION_TRACKER.md`).

**What was built (2026-11-14).**
- `src/integrations/printer/profile.ts`: the printer profile (`printerProfile`: roll, characters per line, printable
  width, KOT double size) and the roll / characters rule `widthProblem` (58 mm: 24–42, usually 32; 80 mm: 32–64,
  usually 42 or 48). Printer create refuses a combination the roll cannot carry; update checks it only when the roll or
  the characters change, so a printer saved earlier keeps printing until it is edited.
- `Printer.kotDoubleSize` (migration `20261114140000_printer_profile`, default on, so existing printers print exactly as
  before): kitchen tickets and VOID slips print item lines, token and table double size, or (off) normal size and bold
  across the full width. The printer dialog has a "Large print on kitchen tickets (double size)" switch and a
  per-roll characters hint. Customer documents ignore the setting.
- Every document is rendered with the width of the printer it goes to (receipt, bill, payment acknowledgment, KOT,
  VOID, test page; ESC/POS bytes and the Windows page from the same `Doc`); the Windows page is sized from the profile.
- The test page wraps a long printer name and its closing sentence (they ran past a 58 mm roll) and states its
  characters per line under the digit ruler.
- **KOT-D6 fixed:** a ticket's station is its `KitchenStation` record or, without one, the station its lines were sent
  to; the label and the routing (`kotPrinters`) use it, so a BAR ticket says BAR and reaches the BAR printer.
- Receipts and bills: unchanged (golden SHA-256 at 32 / 42 / 48 still match). No new package; no code-page selection.
- Tests: `tests/integrations/printer-profile.test.ts` (12: rule, profile, every document kind fits at 32 / 42 / 48,
  double size on / off, Windows page sizing) and `tests/db/printer-profile.test.ts` (6: one ticket to a 58 mm and an
  80 mm printer, double size off, KOT-D6 routing, validation, a pre-3c printer, Windows page of a 58 mm printer).
- Physical print on both rolls: **not done** (no hardware; L7 in increment 17).

**What existed before 3c.**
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

**Input from 3b.** Finding KOT-D6 (§6): route and label tickets by the same station key the send uses.

**Dependencies.**
- Increment 2 commit → 3b → 3c → increment 8 (templates).
- Physical verification on both roll widths needs devices: hardware session B-20 (increment 17, external dependency register).
