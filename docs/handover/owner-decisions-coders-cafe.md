# Coders' Cafe: decisions only the owner (and the accountant) can make

Prepared 2026-10-26. **None of these is decided.** RESTORA must not be set up for live service until each row has an
answer, a name and a date. Nothing here was guessed: where RESTORA has a default, the default is stated, not chosen.

Working files: `docs/handover/menu-staging/coders-cafe-menu-staging.csv` (one row per price point, 149 rows for the 116
supplied entries; every row PENDING), `docs/handover/coders-cafe-menu-gap-list-2026-10-26.md` (what the seeded menu
already has), `docs/handover/combo-design-coders-cafe.md`.

## 1. Menu (116 entries)

| # | Decision | What RESTORA has now | Owner answer | Name / date |
|---|---|---|---|---|
| M1 | Approve all 116 entries and their selling prices as in the staging file (or mark each correction in the file) | 64 seeded items; 58 supplied entries missing | | |
| M2 | Wings first size: **5 pc** (supplied) or **6 pc** (board / seeded), 4 wing flavours (CC-063…066) | 6 Pc | | |
| M3 | "Make It a Cheese Melt" add-on: **₹50** (supplied) or **₹60** (seeded) (CC-084) | ₹60 | | |
| M4 | Size and variant prices: fries R/M/L, onion rings R/M, popcorn R/M/L, pizzas Regular 7" / Medium 10", wings 5(6)/9/12 pc | as seeded where matched | | |
| M5 | "A / B" items (wrap, rice / noodles ×3, iced tea, flavoured syrup, fries): separate items, one item with a required choice, or one item | fries is one item | | |
| M6 | Add-on prices and which items each add-on group applies to: Pizza Add-ons (3), Loaded Fries Add-ons (5), Beverage add-ons (4: hot only, or hot and cold?) | Pizza Add-ons only (2 options) | | |
| M7 | Printed names: the board's spellings (Arrabita, Sause, Chiken, Panco…) or corrected spellings | board spellings | | |
| M8 | Drinks station: drinks on the KITCHEN ticket (one printer) or a separate BAR / COUNTER station | everything KITCHEN | | |
| M9 | Items available at launch (anything not served yet stays off) | all seeded items available | | |
| M10 | Veg / non-veg marks: as supplied (they agree with the seeded menu on all 56 matched items) | | | |

## 2. Combos

| # | Decision | Owner answer | Name / date |
|---|---|---|---|
| C1 | Option A (one item with its own recipe) for launch, as recommended in the combo design | | |
| C2 | Substitutions allowed? (recommended: none at launch) | | |
| C3 | Contents of each of the 5 combos as listed in the combo design | | |

## 3. Taxes and charges (with the accountant)

| # | Decision | What RESTORA does now | Answer | Name / date |
|---|---|---|---|---|
| T1 | GST rate per item (or one rate for the whole menu); the café's GST registration type | every item 5 % (the default), **not confirmed** | | |
| T2 | GSTIN, legal name and address printed on invoices | as entered at setup | | |
| T3 | Service charge | **not supported** by RESTORA; if wanted, it is a new feature | | |
| T4 | Cash rounding (round bills to the nearest rupee?) | **not supported**: bills are exact to the paisa; the drawer counts exact | | |
| T5 | Packing / takeaway charges | none | | |

## 4. Discounts and permissions

| # | Decision | What RESTORA does now | Answer | Name / date |
|---|---|---|---|---|
| P1 | Who may give a discount, and up to how much | **Cashiers may discount any amount** (the Cashier role has "order discount"; there is no limit or approval step). Every discount is audited | | |
| P2 | Refunds | Manager or Owner only, with password confirmation and a reason (enforced) | | |
| P3 | Cancelling an order / removing a kitchen-voided item | Manager or Owner, password confirmation and reason (enforced) | | |
| P4 | Staff list: who is Owner, Manager, Cashier, Kitchen (one account per person, no shared logins) | | | |
| P5 | Who is the only person allowed to restore a backup or choose the backup drive (Owner, by design) | | | |

## 5. Payments, hardware and backups

| # | Decision | Answer | Name / date |
|---|---|---|---|
| H1 | Payment methods recorded at the counter: cash, UPI (scanned on the customer's phone, recorded by hand), card (on a separate terminal, recorded by hand) | | |
| H2 | Cash drawer: none / via Epson driver (unverified) / opened by hand. RESTORA cannot open a drawer through a USB printer | | |
| H3 | Automatic receipt for every paid bill, or only on request | | |
| H4 | Backup drive: which USB drive or external disk, kept where, swapped how often (see the backup procedure) | | |
| H5 | Automatic backup interval: every 4 hours (default), 2, 6 or 12 | | |

## Sign-off

Owner: __________________ Date: __________ Accountant (taxes, section 3): __________________ Date: __________
