# Owner decisions, 2026-11-28

Taken by the owner from the list of decisions that were blocking work. The recommendations were accepted as written.
Each row says what was decided, what it changed in the product, and when to look at it again.

| # | Decision | What it changed | Review |
|---|---|---|---|
| 1 | **Discounts and voids.** A reason on every discount. A manager approves anything above a cashier's limit. Staff meals and complimentary items are their own type, not a discount. | Reason list on every discount (the audit row stores reason, kind and note). Percentage entry at the till. Staff meal and Complimentary reported apart. Reports > Discounts (by reason and by person). Role limits unchanged: cashier 5%, manager 20%, admin 100%, owner unlimited. A full discount is above a cashier's limit, so a manager approves it with their PIN. | After 30 days of use: are the reason codes the right ones? |
| 2 | **Remove a sent item before cooking.** Allowed while the ticket is New or Accepted, never once Preparing. A manager approves; a reason is required; a cancellation slip prints in the kitchen. | `cancelSentItem`: manager directly, or the till with a manager PIN for exactly that item. The kitchen printer gets a VOID slip listing just that item. A ticket that never printed is stopped and must be reprinted. | After 30 days: how often, and by whom (Audit log). |
| 3 | **Headline number.** Total collected (tax included) first; net sales before tax second; average order value labelled "before tax". | Owner dashboard tiles reordered and relabelled. | The accountant must confirm the wording. |
| 4 | **Closing the day.** Manual close with a reminder at closing time. Automatic close the next morning only if no order is open and the cash count is entered. | Reminder 15 minutes after a same-day closing time. The system closes yesterday only when the normal close accepts it (also needs the revenue per channel declared, which is stricter than "cash counted"). If refused, one message a day says why. | After 14 days: did any day auto-close? Did staff still miss closing? |
| 5 | **Guest table requests.** Request only for the first 30 days. Confirmation messages to the guest only after messaging consent is set up. | No change to the booking page (it already says "not confirmed until the restaurant calls"). No message is sent to the guest. | **Review on 2026-12-28**: add the confirmation message once consent and the message provider are set up (legal checklist 2.1 and 3.1). |
| 6 | **A paid ticket the kitchen has not started** is flagged strongly after **3 minutes**. | Kitchen ticket shows "Paid: guest is waiting", then in red "Paid N min ago: start it now" from 3 minutes. Counted from the later of "sent" and "paid". | After 14 days: is 3 minutes right for the kitchen's real speed? |

## Not decided here (still open)
Legal entity, lawyer and accountant, first customer segment, price and pilot, first three hires, tools to buy, support promise,
printers to certify, and permission to deploy. See the decision list given to the owner.
