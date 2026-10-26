# RESTORA at Coders' Cafe: Manager guide

Everything in the cashier and kitchen guides, plus the jobs below. Actions marked (password) ask you to type your
password again: that is on purpose, they change money or staff.

## Opening (10 minutes)

1. RESTORA open on the counter PC; sign in with your own account.
2. **Settings → Backups**: "Backed up" with a recent time. A red or yellow banner at the top of the page: do what it
   says (details in `backup-and-recovery-procedure.md`).
3. Printer: paper loaded; Settings → Printers → the printer's **Test print** if anything looked wrong yesterday.
4. Cashier opens the drawer with the counted float.

## During service

| Task | Where | Rule |
|---|---|---|
| Remove an item the kitchen voided | The order → "Voided by kitchen" line → remove (password, reason) | Only after the kitchen tapped Void |
| Cancel an unpaid order | The order → **Cancel order** (password, reason) | |
| Refund | The payment → refund (password, reason) | Cash refunds come out of the drawer: count them at close |
| Discount | The order → **Discount** | Within the owner's discount rule (`owner-decisions-coders-cafe.md` P1) |
| Failed print | Settings → Printers → Print jobs → **Retry** | Retry once; check the paper before printing again a ticket marked "may or may not have printed" |
| Item out of stock | Menu → the item → not available | Turn it back on when restocked |

## Closing (20 minutes)

1. All orders paid or cancelled (open orders list empty).
2. Cashier counts the drawer → **Close drawer**. A variance shows as a difference: write the reason.
3. Expenses paid in cash today: Finance → Expenses (amount, category, note).
4. Wastage recorded (Inventory → Wastage).
5. Finance → **Close day**: it lists anything still open (unpaid orders, open drawers).
6. Reports: today's sales, payment methods (cash / UPI / card) – compare UPI and card with the bank app and the card
   machine's settlement slip.
7. Quit RESTORA only if the PC is switched off at night (RESTORA → Quit takes a final backup); otherwise leave it open.
8. Weekly: the owner's backup-drive routine (`backup-and-recovery-procedure.md`).

## Stock count (weekly, or as the owner decides)

Inventory → Stock counts → new count → enter what is physically there → submit → approve (the difference is booked as
a count adjustment and shows in Variance). Count before opening, not during service.

## Staff

Staff → add a person with **their own** email and the right role (Cashier, Kitchen, Manager) (password). Someone
leaves: deactivate their account the same day. Never share logins.

## Emergencies

| Situation | Action |
|---|---|
| Internet down | Nothing to do: RESTORA does not need it. UPI may fail on phones; take cash / card |
| Power cut | When power is back: start the PC, open RESTORA, sign in. Check the last orders; tickets that were printing show "may or may not have printed": check the paper before reprinting |
| Printer dead | Orders still work. The kitchen uses the kitchen screen, or you write tickets by hand; bills: Bill → Print on any Windows printer |
| RESTORA will not start | Note the message (it names the backups and logs folders: nothing was deleted). Call the owner / support. Do not reinstall |
| Data looks wrong | Do not restore yourself: only the owner restores backups |
