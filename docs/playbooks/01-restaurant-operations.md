# Restaurant operations playbook (draft for Coders Cafe to adjust)

Status: DRAFT written 2026-11-28 from the product walkthrough. Replace times, names and amounts with the cafe's own.

## Day-open checklist (before the first order)
- [ ] Cash float counted and written down: ______ (counted by ______)
- [ ] Counter computer on, RESTORA open, signed in with your own login
- [ ] Printers: print a test bill and a test kitchen ticket (Settings > Printers > Test)
- [ ] Kitchen screen or kitchen printer shows the test ticket
- [ ] Sold-out items for today updated (Menu items > Sold out)
- [ ] Guest ordering switch is ON (Dashboard > Guest ordering) unless you plan a closed day
- [ ] Today's table requests and bookings read (Dashboard > Table requests; Reservations > Upcoming)
- [ ] Wi-Fi works on the captain tablets

## Day-close checklist
- [ ] No open orders left (Dashboard > Open orders is 0, or each has a reason)
- [ ] Cash counted: ______ ; system expects: ______ ; difference: ______ (note why if not zero)
- [ ] Card, UPI and wallet totals match the machine or app totals
- [ ] Discounts, voids and refunds reviewed (Audit log or Day summary)
- [ ] Close the business day (Money desk), so tomorrow's comparison works. You will get a reminder 15 minutes after closing time. If everything is counted and nothing is open, the system closes yesterday for you the next morning; otherwise you get one message a day saying what is missing
- [ ] Low stock list sent to whoever orders (Reorder)
- [ ] Day summary read or shared

## Shift handover note (write it, do not rely on memory)
Sold out: ______  | Bookings coming: ______ | Open problems: ______ | Cash in drawer: ______

## Peak-hour standard (when to pause guest ordering)
Pause guest ordering and table requests (Dashboard > Pause) when ANY of these is true:
1. More than ____ tickets are waiting in the kitchen (set with the head chef)
2. A key ingredient or the main kitchen equipment fails
3. The printer or the kitchen screen is down and cannot be fixed in 10 minutes
4. Staff are fewer than the minimum for the hour

Who decides: the manager on duty. Who resumes: the same person. Staff can still take orders at the counter while paused.
Write down the time paused and resumed; it is recorded in the audit log.

## Void, discount and complimentary rules (decided by the owner on 2026-11-28)
| Action | Who may do it | Reason required | Limit |
|---|---|---|---|
| Discount | Cashier up to 5% of the bill, manager up to 20%, admin 100%, owner unlimited. Above your limit a manager approves with their PIN. | Yes, always (pick from the list; "Other" needs words) | The limits at left |
| Remove a sent item (kitchen has not started) | A manager, or the cashier with a manager's PIN | Yes | Only while the ticket is New or Accepted, never once Preparing |
| Remove an item the kitchen already voided | A manager, with their password | Yes | Order must still be open |
| Refund | Manager or owner | Yes | Settled bills are refunded, not edited |
| Staff meal / complimentary | Manager approves (a full discount is above a cashier's limit) | Yes: pick "Staff meal" or "Complimentary" | Reported apart from discounts (Reports > Discounts) |
