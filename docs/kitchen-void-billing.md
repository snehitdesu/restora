# Kitchen-voided items and the bill

Billing rule adopted 2026-10-25 (owner instruction): **an item the kitchen voids comes off the bill only with a
manager's approval**, with the reason and the approver in the audit trail.

## What happens

1. The kitchen taps **Void** on a ticket (KDS). The ticket becomes CANCELLED and the kitchen stops preparing it.
   The bill does **not** change: the POS shows the item as "Voided by kitchen · still on the bill".
2. A manager (anyone holding `order.cancel`: manager, area manager, admin, owner) taps **Remove from bill** on that
   line at the POS, gives a reason, says whether the food was already made, and confirms their password
   (re-authentication scope `order.void_item`). Cashiers and kitchen staff cannot do this step.
3. The server (`removeVoidedItem`, `src/server/services/orders.ts`), in one transaction:
   - checks the line is on KOTs that are all CANCELLED, and the order is not PAID / CANCELLED / REFUNDED;
   - if the food was made: writes the line's ingredients off as a posted wastage document (reason OTHER, note
     "Kitchen void: …"), using the same recipe explosion a sale uses (`explodeOrderLine`);
   - deletes the line and recomputes the totals; refuses if the new total would fall below the money already
     collected ("refund first");
   - writes a VOID audit row on the line: the full line, its KOT numbers, the reason, `approvedById`, the waste
     choice and the wastage document.

## Stock and money

- A removed line is never consumed at settlement (consumption reads the order's remaining lines), so its ingredients
  leave stock **once** (as waste) or **not at all** (not made). A retry finds the line gone and changes nothing.
- If posting the waste would take stock below zero, the whole removal is refused: record a stock count or
  adjustment first, or remove the item as "not made" and record the waste separately.
- The total can never fall below what the guest paid: refund the payment first (the refund needs its own manager
  confirmation, `payment.refund`).
- Once an order is PAID its bill is final. A ticket voided after payment is handled by a refund; stock already
  consumed by the sale is corrected with a stock adjustment if the food was never made.

## Tests

`tests/domain/kitchen-void-billing.test.ts` (roles, waste once, no double movement, retries, settled orders, payment
floor), `tests/ui/pos-voided-item.test.tsx` (POS flag, manager-only action, request), the re-authentication table in
`tests/auth/session-security.test.ts`.
