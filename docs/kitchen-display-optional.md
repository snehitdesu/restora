# Kitchen display: on or off per outlet

Owner request, 2026-11-22. Some restaurants run only the POS and a kitchen printer, with no kitchen display screen
(KDS). Each outlet chooses: **Settings → Outlets → Edit → Kitchen → "Kitchen display screen"**. Owner, Admin or the
outlet's Manager (`outlet.manage`) may change it; every change is audited on the outlet.

## On (default for every outlet, new and existing)

Unchanged: the kitchen accepts, starts, marks ready and serves tickets on the display.

## Off: printed kitchen tickets only

- Tickets are still created and printed when food is sent: the cooks work from paper, voids still print a VOID slip,
  and the POS still shows which items were sent.
- Nobody moves tickets on a screen, so **when the bill is paid the system closes the order's open tickets** (SERVED,
  one audit row naming the tickets). This frees cyclic tokens (T1–T30) for the next guests and keeps "paid, not yet
  served" lists empty. Closed tickets carry no ready time, so they never enter the prep-time report.
- Unpaid orders keep their tickets open until they are paid.
- Hidden at that outlet: the Kitchen display menu link, the dashboard's Kitchen display button and Kitchen tickets
  count. The kitchen display page explains that it is off.
- QR guests see "Order received" / "Sent to the kitchen" and no Preparing / Ready / Served steps: with no display,
  nobody reports them, and a prepaid order is paid before it is cooked.

## Switching

- **Off:** paid orders whose tickets are still open are closed when the outlet is saved, and their tokens freed.
- **On:** no ticket changes; the kitchen takes over from the next ticket.

## Not in this change

- A POS "Food ready" button for platform (Swiggy / Zomato) orders and the guest's "ready" message: at an outlet
  without a display neither is sent. Ordering platforms are not served in RESTORA Desktop today.
- A mode with no kitchen tickets at all (nothing printed).

Code: `src/server/services/kitchenDisplay.ts`, `payment.settleOrderTx`, `masterData.updateOutlet`,
`domain/orderProgress.guestTracker`. Tests: `tests/domain/kitchen-display-optional.test.ts`,
`tests/ui/kitchen-display-ui.test.tsx`. Migration `20261122110000_kitchen_display_optional`.
