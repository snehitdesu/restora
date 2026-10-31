# Coders' Cafe handover checklist (RESTORA Desktop, single PC, counter ordering)

Status: **NOT HANDED OVER.** Nothing below has been signed. Tick a line only when the named person has done it on the
café's own computer with the café's own data. Automated results (`docs/acceptance-matrix-coders-cafe.md`,
`docs/engineering-master/TEST_EVIDENCE.md`) do not replace these checks. Earlier general list:
`docs/owner-go-live-checklist.md`.

## Confirmed scope (owner, 31 Oct 2026)

- **Every order is placed by the cashier at the counter.** One Windows PC running RESTORA Desktop.
- **Payments: cash, and UPI that staff have seen in the café's merchant app before recording it.**
- **Not part of this handover (code kept, not built or enabled):** customer QR ordering, customer website, online
  payment / SBI, waiter phone ordering (Captain app), Manager phone app, multi-till / LAN ordering.
- Edition restrictions that also apply because the café runs Desktop (reported, not dropped silently; see
  `docs/engineering-master/DELIVERY_ARCHITECTURE.md`): Growth screens (guest feedback, loyalty tiers and referrals,
  coupons, campaigns, growth settings), Zomato / Swiggy and third-party POS connections, and Cloud Sync are **not
  served** in Desktop. Customers, segments and manual loyalty points are served. If the owner needs any of the
  restricted items, that is a new decision.
- Card is shown as a counter method in RESTORA; the café does not use it. Staff should not select it (owner decision
  H1 in `owner-decisions-coders-cafe.md`).

## Decision still needed: how kitchen tickets reach the kitchen

RESTORA Desktop is **one window on one PC**: a second instance is refused, the app opens no extra windows, and its
server answers only on that PC. A separate kitchen screen (a second monitor showing its own window, a tablet or a
second PC) is **not a supported setup** in this release. Supported choices:

- [ ] **A. Kitchen ticket printer** (KOT printed automatically per station), or
- [ ] **B. No kitchen printer**: the kitchen reads the KOT from the counter (cashier hands over or calls the order),
      and the Kitchen page is opened on the counter PC when needed.

Owner choice: ______ Name / date: ______

## Before installation

- [ ] Release candidate built from the approved commit on `engineering/mega` (currently `1.0.0-rc.4` in `package.json`),
      `npm run desktop:verify` passed on that build, installer SHA-256 recorded (`docs/desktop-release.md`).
- [ ] Clean-machine rehearsal on a disposable Windows PC: fresh install, first and second launch, upgrade from the
      café's current version (**1.0.0-rc.1**, using the authentic rc.1 installer), data preserved, Windows restart,
      uninstall / reinstall and what data remains (`docs/handover/clean-windows-vm-test-checklist.md`). **OPEN**
- [ ] The café PC's existing RESTORA data backed up to a USB disk and the copy verified before anything is installed.
- [ ] Installer signing / SmartScreen decision recorded (the current build is not signed).

## Restaurant details (owner, accountant)

- [ ] Restaurant and outlet names, address, time zone, currency
- [ ] GSTIN, GST rate per item and tax presentation on the bill, checked by the accountant (decisions T1, T2)
- [ ] Bill header and footer text
- [ ] Rounding and service charge: RESTORA bills to the paisa and has no service charge (decisions T3, T4)

## Menu (owner)

- [ ] All menu entries, prices, variants and add-ons approved in
      `docs/handover/menu-staging/coders-cafe-menu-staging.csv` (decisions M1–M10, combos C1–C3)
- [ ] Items not served at launch switched off
- [ ] Kitchen station routing matches the kitchen-ticket choice above (decision M8)

## Recipes and stock (chef, then owner)

- [ ] Every recipe weighed and approved, one portion each (`docs/recipe-ingredient-signoff.md`)
- [ ] Ingredients: unit, pack size, price paid (with bill date)
- [ ] Opening stock entered from a physical count
- [ ] One test order of each recipe dish: stock moved by exactly the recipe (**Inventory › Ledger**)
- [ ] Suppliers entered; reorder settings (lead time, reorder level) set for the items the café buys regularly.
      Reorder suggestions marked "insufficient history" are estimates until about a week of real sales exists.

## Staff and permissions (owner)

- [ ] One account per person, right role (Owner / Manager / Cashier / Kitchen / Store / Accountant). No shared logins.
- [ ] Each person signed in once and set their own password; till PINs enrolled on the counter PC if used
- [ ] Owner password stored safely offline
- [ ] Discount rule decided (decision P1: today a Cashier may discount any amount; every discount is audited)
- [ ] Cashier confirmed they cannot cancel a sent order, refund or remove kitchen-voided items (manager only)

## Counter service, end to end (cashier, with the owner watching)

- [ ] Cashier signs in → takeaway or table order → KOT reaches the kitchen (printer or hand-over, per the choice above)
- [ ] Bill printed / shown with the right items, GST and total
- [ ] **Cash** payment with change; drawer handled as decided below
- [ ] **UPI**: the cashier opens the café's merchant app, sees the exact amount received, then ticks the confirmation
      in RESTORA's payment window and charges. A UPI payment never goes in before it shows in the merchant app.
- [ ] Split bill (by items) and split payment (equal shares, or part cash / part UPI): totals add up to the bill
- [ ] Double click on Send / Charge: one KOT, one payment
- [ ] Cancellation before and after the kitchen started (manager, password, reason)
- [ ] Refund of a paid bill (manager, password, reason), visible in **Finance › Payments & refunds**
- [ ] Stock moved by the recipe for what was sold; cancelled / refunded items handled as the recipe rules say
- [ ] The day's sales, payments by method (cash vs UPI) and stock appear in **Reports** and **Money desk**
- [ ] A reservation taken, the guest arrives and is seated; a cancellation and a no-show recorded
- [ ] One purchase: indent → purchase order (or an RFQ with quotes and award) → goods receipt → supplier bill →
      vendor payment; stock and dues update

## Hardware (on the café's own devices) **OPEN until tested**

- [ ] Printer model and connection recorded (USB / network): ________
- [ ] Receipt printed, paper cut, totals and GST as approved (`docs/physical-printer-test.md`)
- [ ] KOT printed per station (only if choice A)
- [ ] Printer switched off during service: failure is shown, nothing is duplicated, retry / audited reprint works
- [ ] Cash drawer: model and connection recorded. **A drawer connected through a USB printer is not opened by
      RESTORA** (the USB / Windows printer path sends no drawer kick); only a network ESC/POS printer can kick it.
      Owner decision H2: none / opened by hand / network printer. Tested result: ________

## Money (owner)

- [ ] A day closed in **Money desk** with counted cash; UPI total matched against the merchant app's settlement
- [ ] Variance explained and recorded

## Offline, restart and recovery **OPEN until tested on the café PC**

- [ ] A full service with the network cable / Wi-Fi off: sign-in, orders, KOT, bills, payments, stock, reports
- [ ] RESTORA closed and reopened mid-service, and the PC restarted: open orders and payments still there
- [ ] Backup location agreed (decision H4/H5); **Back Up Now** done; backup copied to a USB disk; weekly copy assigned
- [ ] A restore rehearsed on a test computer from that backup (never on the live PC without need)

## Training

- [ ] Owner: setup, staff, menu, recipes, money desk, backups, restore
- [ ] Cashier: orders, split bills and payments, UPI check, cancellations / refunds request, receipts
- [ ] Kitchen: reading KOTs (and the Kitchen page if used), voids
- [ ] Store / purchasing: indents, RFQs, purchase orders, goods receipts, wastage, stock counts

## Fallback if RESTORA cannot be used during service

- [ ] Paper order pad and a calculator at the counter; orders entered into RESTORA afterwards
- [ ] Support contact: ________ (name, phone, hours)

## Sign-off

| Role | Name | Date | Signature |
|---|---|---|---|
| Owner | | | |
| Accountant (taxes) | | | |
| Chef (recipes) | | | |
| RESTORA (installer) | | | |
