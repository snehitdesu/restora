# UI / UX — Batch 4 (2026-10-27, second hardening pass)

Constraint: no browser was run on this 8 GB laptop. Every change below is verified in jsdom (behaviour, labels, bodies
sent), **not visually**. Nothing here claims a screen looks right; the on-screen review is a Batch 5 item.

## Done (code + jsdom tests)

| Area | Change | Test |
|---|---|---|
| Finance → Payments & refunds (4.5) | Refund reason required (with what it is used for); refunds list shows **By**; a "Refunds needing a check" panel for gateway refunds that were not confirmed, with Settle (outcome, gateway reference, what was checked) and Ask again only where the gateway is safe to ask twice | `tests/ui/backoffice-modules.test.tsx` (2 refund tests) |
| Procurement → RFQ (4.2) | "Raise purchase orders" now opens a confirmation listing, per supplier, the goods awarded (whole quotation or part award) and the quotation's freight / discount; for a part award the buyer chooses: agree later (unresolved), prorate (figures shown), or the supplier confirmed them whole. Nothing is raised before the confirmation | `tests/ui/rfq.test.tsx` (5 passed, 1 new, 1 updated) |
| People → Team (4.4) | Owner-only "Discount limits" card: says plainly whether limits are enforced; edit dialog with the three limits and "Enforce these limits" (saved with password re-confirmation by the server) | `tests/ui/backoffice-modules.test.tsx` (26 passed) |

Carried over from the first pass (unchanged, still jsdom-verified): POS "Part-paid · ₹X due", KDS "Just in" and the
full-width connection-lost alert with Retry now.

## Not done here (DEFERRED, needs a browser and a person)

- Inventory: making actual stock vs forecast demand vs suggested purchase visually unmistakable (4.1).
- Reservations timeline / conflict explanations / reservation-to-POS (4.3).
- Reports: refund and discount drill-downs to source transactions (4.5) — the data exists (refunds list with reason and
  who; audit rows carry discount policy figures), no new report screen was built.
- POS: showing the cashier's own discount limit in the discount dialog (the server's refusal message states the limit
  and who can apply more).
- Keyboard-only and screen-reader passes; tablet-width checks; colour contrast of the warn panels in the RESTORA palette.
- The shared `Card` is a `<section>` without an accessible name (cards are not named regions); changing the shared
  component was left for a reviewed accessibility pass.
