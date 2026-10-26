# RESTORA Desktop handbook

For the restaurant: owner, manager, cashier and kitchen. Menu names below are the names in RESTORA's left-hand menu.
RESTORA Desktop runs entirely on one Windows computer: the app, its server and its database. It needs no internet
connection for orders, the kitchen, billing, stock or reports.

## 1. Installation

1. Use a Windows 10 or 11 (64-bit) computer that stays at the counter. Do not use the portable build on this computer
   (it opens the same data; see "Upgrades").
2. Run `RESTORA-Setup-<version>.exe`. The installer is not code-signed yet, so Windows SmartScreen may ask you to
   confirm: More info, then Run anyway. Choose the folder; a desktop shortcut "RESTORA" is created.
3. Optional hardware: network ESC/POS receipt and kitchen printers on the same network, a cash drawer connected to the
   receipt printer, a second screen for the kitchen display.

Where things are kept: the restaurant's data in `%APPDATA%\Aharos` (`data\` the database, `backups\`, `logs\`,
`config.json`). Uninstalling RESTORA does not delete this folder.

## 2. First start (owner)

The setup screen asks for: restaurant name, outlet name and short code, time zone, currency, and the owner's name,
email and password. The owner account can do everything; keep its password private and written down somewhere safe.

Then, in order:
1. **Settings › Organization / Outlets**: GSTIN and tax details (needed for GST invoices).
2. **Menu items, Categories, Modifiers**: the menu with prices and GST rates (the Coders' Cafe starter menu can be
   imported on an empty menu; check every price).
3. **Floors & tables**: the café's tables.
4. **Staff**: one account per person, with the right role (Manager, Cashier, Kitchen, Captain, Store, Accountant).
   Each person gets a single-use link to set their own password. Nobody shares an account.
5. **Settings › Printers & drawer**: receipt / KOT printers per station, drawer kick.
6. **Materials, Units, Vendors**, then **Recipes** (see 5) and opening stock (**Stock**).
7. Take a full test order (section 3) before opening.

## 3. Cashier: orders and payments (POS)

- **New order**: choose Dine-in (pick the table and covers), Takeaway or Delivery; tap menu items; add modifiers and
  kitchen notes. "Send to kitchen" creates the kitchen tickets (KOT), printed automatically if a printer is set up.
- **More rounds**: open the table's running order and add items; only the new items go to the kitchen.
- **Payment**: Cash, Card (on the card terminal) or UPI (at the counter). Several payments can be taken against one
  bill (split); a payment can be partial. RESTORA refuses a payment larger than what is still owed.
- **Bill**: "Bill" on the running order shows / prints the bill; a GST invoice is issued when the order is paid.
- **Discounts** need the discount permission; **cancelling an order** and **refunds** need a manager, who confirms
  their password. An order that already holds money cannot be cancelled until it is refunded.
- **Kitchen-voided item**: if the kitchen voids a ticket, its items are marked "Voided by kitchen · still on the
  bill". Only a manager can remove them ("Remove from bill", reason, password; tick "already made" if the food was
  cooked, so its ingredients are recorded as waste).
- A lost connection or a double tap never charges twice: orders and payments are protected against repeats.

## 4. Kitchen (KDS)

**Kitchen** shows each station's tickets: New → Accept → Preparing → Ready → Served, with table, covers and minutes
waiting. Kitchen staff cannot take orders or payments. **Void** stops a ticket that will not be made; the items stay
on the bill until a manager removes them at the POS (section 3).

## 5. Inventory and recipes

- **Materials** (with units), **Units** (conversions such as g → kg), **Stock** (on hand, value, low stock).
- **Recipes**: each dish's ingredients per portion, versioned; a recipe drives stock only once it is **approved**.
  When an order is paid, RESTORA takes the approved recipe's ingredients out of stock once; cancelled orders take
  nothing; a refund does not put stock back (the food was made). Dishes sold without a recipe are listed for mapping.
- **Wastage** (with a reason), **Stock counts** (physical count vs book, variance posted), **Issues** to departments,
  **Production** for sub-recipes, **Expiry**, **Ledger** (every movement, never edited).
- Coders' Cafe: the recipes and ingredient prices loaded so far are **drafts estimated from dish names**. The chef must
  weigh and approve each one (`docs/recipe-ingredient-signoff.md`) before stock and costs mean anything.

## 6. Purchasing

**Indents** (a department asks) → **Purchase orders** → **Goods receipts** (adds stock at the price paid) →
**Purchase bills** → **Vendor payments**. Dues and overdue amounts per vendor are on **Vendor payments**; a morning
alert reports low stock and overdue vendor bills.

## 7. Finance and reports

- **Money desk**: the day's sales and payments by method, the cash drawer against counted cash, expenses, vendor dues;
  close the day here once open orders and drawers are settled.
- **Cash drawer** (float, pay-ins / outs, counted cash, variance), **Expenses**, **Petty cash**, **Payments & refunds**,
  **Reconciliation** (daily cash, vendor payments), **Finance overview** (P&L).
- **Analytics**, **Reports** (CSV), **Exports** (large ranges in the background).
- GST: RESTORA produces GST-ready records; it is not a certified e-invoicing system and does not file returns.

## 8. Backup and restore

- RESTORA backs up the database automatically, **every 4 hours while it is open and when it is closed**, and before
  every upgrade and every restore. Each copy is checked before it is kept (`%APPDATA%\Aharos\backups`).
- Owners and Managers see the state in **Settings → Backups** and a banner on every page when a backup failed, stopped,
  or the backup drive has no recent copy. Cashiers and kitchen staff never see it.
- App menu: **Back Up Now**, **Backup Status…**, **Restore from Backup…** (Owner only, password re-confirmed; the
  current data is backed up first, so a restore can be undone), **Open Backups Folder**, **Backup Settings (Owner)**
  (backup drive folder, interval 2 / 4 / 6 / 12 hours; Owner password).
- Off-PC copy: choose a backup drive folder once; plug the drive in weekly, Back Up Now, unplug it and keep it away
  from the PC. Full procedure, privacy and disaster recovery: `backup-and-recovery-procedure.md`.

## 9. Upgrades

Install the new `RESTORA-Setup-<version>.exe` over the existing one; data is kept. On first start the new version
takes a verified pre-migration backup, then updates the database. Never run an older version on a database a newer
version has used (it refuses to start: install the newer version again). Never run a portable build on the café
computer: it uses the same data folder and would upgrade it.

## 10. Troubleshooting

| Symptom | What to do |
|---|---|
| "RESTORA could not start" dialog | It names the backups and logs folders; nothing was deleted. Send `%APPDATA%\Aharos\logs` to support. |
| "Not known to this Aharos version (written by a newer version)" | A newer RESTORA used this data. Install that newer version again. |
| Staff all have to sign in again after a crash on the first day | Expected after a crash in the very first seconds of a new install: RESTORA issued a new install secret (`config.json.unreadable-*` kept). Re-enter any integration key. |
| Port in use | RESTORA picks another port by itself (noted in the log). |
| Printer not printing | Check the printer is on and on the same network; failed prints are retried; reprint from the bill. |
| Wrong stock after sales | Check the dish has an approved recipe; look in **Ledger** for the order. |

## 11. Known limitations

Windows only, one computer per installation. Installer not code-signed. No multi-factor sign-in. Not in RESTORA
Desktop: guest QR ordering, online payment gateways, Zomato / Swiggy connections (enter platform orders as delivery
orders), captain and manager phone apps, coupons and campaigns, cloud sync. No e-invoicing or GST filing. Service
charge is not supported. Printers and cash drawer have been tested only with simulators so far.

## 12. Support and recovery

1. Do not uninstall or delete `%APPDATA%\Aharos` to "fix" a problem.
2. Collect `%APPDATA%\Aharos\logs` and the time it happened.
3. If the data must be restored: **Restore from Backup…** (Owner), choosing the newest verified backup from before the
   problem. The data from before the restore is backed up automatically.
4. If RESTORA will not start at all: copy the whole `%APPDATA%\Aharos` folder to a USB disk first, then contact support.
