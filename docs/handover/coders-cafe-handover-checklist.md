# Coders' Cafe handover checklist (RESTORA Desktop)

Status: **NOT HANDED OVER.** Nothing below has been signed. Tick a line only when the named person has done it on the
café's own computer with the café's own data. Automated test results (`docs/acceptance-matrix-coders-cafe.md`) do not
replace these checks. Earlier, more general list: `docs/owner-go-live-checklist.md`.

## Before installation

- [ ] Release `1.0.0-rc.2` (or later) built from the approved commit, verified (`npm run desktop:verify`), hashes
      recorded (`docs/desktop-release.md`). The 2026-10-25 preview build is **not** for the café.
- [ ] Clean-machine rehearsal done: install, upgrade over rc.1, uninstall / reinstall (`docs/install-upgrade-verification.md`).
- [ ] The café PC's existing RESTORA data backed up to a USB disk (it already runs 1.0.0-rc.1).

## Restaurant details (owner)

- [ ] Restaurant and outlet names, address, time zone, currency
- [ ] GSTIN and tax settings checked by the accountant
- [ ] Bill / invoice header and footer text

## Menu (owner)

- [ ] Every one of the 64 menu items: name, price, GST rate, category, station (`docs/coders-cafe-menu.md`)
- [ ] The 10 unreadable menu-board entries resolved or left out
- [ ] Modifiers and sizes with their prices

## Recipes and stock (chef, then owner)

- [ ] 61 draft recipes weighed and approved, one portion each (`docs/kitchen-recipe-data/recipe-lines.csv`)
- [ ] 3 combos defined; 24 size factors confirmed
- [ ] 54 ingredients: purchase unit, pack size, price paid (with bill date)
- [ ] Opening stock entered from a physical count
- [ ] One test order of each recipe dish: stock moved by exactly the recipe (**Ledger**)

## Staff and permissions (owner)

- [ ] One account per person, right role (Manager / Cashier / Kitchen / Captain / Store / Accountant)
- [ ] Each person signed in once and set their own password
- [ ] Owner password stored safely offline
- [ ] Cashier confirmed they cannot cancel orders, refund or remove kitchen-voided items (manager only)

## Hardware

- [ ] Receipt printer: bill printed, paper cut (`docs/physical-printer-test.md`)
- [ ] Kitchen printer(s) per station: KOT printed
- [ ] Cash drawer opens after a cash payment
- [ ] Printer switched off then on: RESTORA prints again; a failed print can be reprinted
- [ ] Kitchen display screen readable from the pass

## Payments (owner)

- [ ] Payment methods used at the counter: cash, card terminal, till UPI
- [ ] A split payment and a refund done by the manager, visible in **Payments & refunds**
- [ ] A day closed in **Money desk** with counted cash; variance explained

## Offline and recovery

- [ ] A full service with the network cable / Wi-Fi off: sign-in, orders, KOT, bills, payments, stock, reports
- [ ] RESTORA closed and reopened: orders still there
- [ ] Backup location agreed; **Back Up Now** done; backups folder copied to a USB disk; weekly copy assigned to a person
- [ ] A restore rehearsed on a test computer (never on the live one without need)

## Training

- [ ] Owner: setup, staff, menu, recipes, money desk, backups, restore
- [ ] Cashier: orders, rounds, split / partial payments, bills
- [ ] Kitchen: KDS states, void
- [ ] Store / purchasing: indents, purchase orders, goods receipts, wastage, stock counts

## Sign-off

| Role | Name | Date | Signature |
|---|---|---|---|
| Owner | | | |
| Chef (recipes) | | | |
| RESTORA (installer) | | | |
