# Coders' Cafe acceptance sign-off (RESTORA Desktop 1.0.0-rc.4)

The one sheet the owner signs before live service. **Every row starts empty.** A row is PASS only when a named person
watched it pass on the café's (or the clean test) machine; automated tests are listed for reference in the
"Automated evidence" column and are **never** a substitute. Status: PASS / FAIL / BLOCKED (could not be done; say why).
Evidence: photo / screenshot file name, print sample, or the procedure's own record table.

Columns: **#** · **Test** · **Expected** · **Automated evidence (reference only)** · **Actual** · **Status** · **Tester** ·
**Date** · **Evidence** · **Owner approval**

## 1. Release and installation

| # | Test | Expected | Automated evidence | Actual | Status | Tester | Date | Evidence | Owner |
|---|---|---|---|---|---|---|---|---|---|
| 1.1 | Installer hash matches `docs/desktop-release-rc4.md` | Equal | release record | | | | | | |
| 1.2 | Clean machine install, sections A, C, D of `clean-windows-vm-test-checklist.md` | All PASS | desktop E2E, desktop:verify | | | | | | |
| 1.3 | Upgrade rc.2 → rc.4 with data, section B | Every number identical | upgrade rehearsal on a DB copy (rc.3 record) | | | | | | |
| 1.4 | Uninstall keeps data; reinstall opens it | Data present | — | | | | | | |

## 2. Backups

| # | Test | Expected | Automated evidence | Actual | Status | Tester | Date | Evidence | Owner |
|---|---|---|---|---|---|---|---|---|---|
| 2.1 | Leave RESTORA open 5 hours | ≥ 1 new automatic backup; Settings → Backups "Backed up" | backup-schedule tests | | | | | | |
| 2.2 | Backup drive set, copy verified; drive unplugged → yellow banner for Owner, none for Cashier | As stated | backup, backup-health tests | | | | | | |
| 2.3 | Restore drill on a spare PC (`backup-and-recovery-procedure.md`) | Restored data complete; staff sign in | restaurant-day restore drill | | | | | | |
| 2.4 | Off-PC copy no older than 7 days at launch | Drive copy dated this week | — | | | | | | |

## 3. Printer, KOT and cash drawer (`epson-usb-printer-setup.md` record table)

| # | Test | Expected | Automated evidence | Actual | Status | Tester | Date | Evidence | Owner |
|---|---|---|---|---|---|---|---|---|---|
| 3.1 | Epson driver installed; Windows test page | Prints full width | — | | | | | | |
| 3.2 | RESTORA discovers the printer; test print | Both frame lines on paper | windows-printers UI test | | | | | | |
| 3.3 | Customer receipt | Correct content and width | bill-printing, printer-html | | | | | | |
| 3.4 | Automatic KOT, no dialog | Prints within 2 s | desktop E2E "USB printer" (recorder, no paper) | | | | | | |
| 3.5 | One printer for receipts and KOTs | Both print | windows-printing | | | | | | |
| 3.6 | Printer off / USB out / paper out, then back | Each ticket once; failed ones Retry once | windows-printing, print-agent | | | | | | |
| 3.7 | Reprint: no duplicate payment, invoice or stock | Nothing new except the copy | printing-safety | | | | | | |
| 3.8 | KOT after an app restart | Prints once, or "may or may not have printed" | print-agent | | | | | | |
| 3.9 | Kitchen screen matches the KOT | Same items | kot-lifecycle | | | | | | |
| 3.10 | Cash drawer (if required) | Owner-agreed method works, or "opened by hand" accepted | — (USB kick unsupported by design) | | | | | | |

## 4. Menu, taxes, recipes, stock

| # | Test | Expected | Automated evidence | Actual | Status | Tester | Date | Evidence | Owner |
|---|---|---|---|---|---|---|---|---|---|
| 4.1 | `owner-decisions-coders-cafe.md` sections 1-5 answered and signed | All answered | — | | | | | | |
| 4.2 | Menu imported from the approved staging file; 10 random items checked on the POS against the price list | Names and prices match | — | | | | | | |
| 4.3 | GST on a sample bill checked by the accountant | Correct | invoice tests | | | | | | |
| 4.4 | Recipes: only chef-signed recipes imported; list of dishes still without a recipe accepted by the owner | Signed | recipe tests | | | | | | |
| 4.5 | Opening stock counted and entered | Stock screen equals the count | — | | | | | | |

## 5. Full offline restaurant day (rehearsal, synthetic orders, internet disconnected)

Run on the café PC **with test data only** (a test outlet or before the real menu goes live), or on the clean test
machine. Unplug the network / turn off Wi-Fi before step 1. Automated counterpart: `tests/qa/restaurant-day.test.ts`
(real services, one business day, every module reconciled, then backup → restore → restart): **it is not a
substitute for this rehearsal.**

| # | Step | Expected | Actual | Status | Tester | Date | Evidence |
|---|---|---|---|---|---|---|---|
| 5.1 | Start RESTORA with no internet | Starts normally | | | | | |
| 5.2 | Each role signs in (Owner, Manager, Cashier, Kitchen) | Each sees only their screens | | | | | |
| 5.3 | Open a table | Table occupied | | | | | |
| 5.4 | Two dine-in orders | KOTs print / show | | | | | |
| 5.5 | Kitchen: Accept → Start → Ready → Served | States change | | | | | |
| 5.6 | Add a round; kitchen voids one item; manager removes it (password) | Bill drops; audit entry | | | | | |
| 5.7 | Two takeaway orders | KOTs print | | | | | |
| 5.8 | Settle: cash, UPI (recorded), card (recorded), one split | Orders PAID | | | | | |
| 5.9 | Reprint a receipt | Copy only; no new payment / invoice | | | | | |
| 5.10 | Stock: ingredients consumed for settled orders (recipe items) | Ledger shows consumption once per order | | | | | |
| 5.11 | Wastage entry | Stock drops by the wasted quantity | | | | | |
| 5.12 | Stock count with a difference, approved | Adjustment booked | | | | | |
| 5.13 | Expense paid in cash | In Finance | | | | | |
| 5.14 | Close drawer; Close day | Expected cash = float + cash sales − cash refunds − pay-outs; nothing open | | | | | |
| 5.15 | Sales and finance reports | Totals equal the sum of the bills; methods match | | | | | |
| 5.16 | Back Up Now | Verified | | | | | |
| 5.17 | Quit and restart RESTORA | Every order of the day still there | | | | | |
| 5.18 | Restore the 5.16 backup on the clean test machine | Same orders, totals, stock | | | | | |
| 5.19 | Reconcile on paper: orders × prices = sales; stock movements = recipes × quantities sold + wastage + count | Equal | | | | | |

## 6. People

| # | Test | Expected | Actual | Status | Tester | Date | Evidence | Owner |
|---|---|---|---|---|---|---|---|---|
| 6.1 | Each staff member has their own account and the right role | List checked | | | | | | |
| 6.2 | Training done with the guides in `staff-guides/` (cashier, kitchen, manager, owner) | Each person did the steps once | | | | | | |
| 6.3 | Each person knows: printer failure, internet outage, app restart, backup banner | Asked and answered | | | | | | |

## 7. Deferred items accepted by the owner (with their workaround)

| Item | Workaround | Accepted (owner, date) |
|---|---|---|
| Combos as one item with its own recipe (no substitutions, no separate bar ticket) | `combo-design-coders-cafe.md` option A | |
| No "cancelled" slip printed to the kitchen | Tell the kitchen by voice; kitchen screen shows the void | |
| No service charge, no cash rounding | Prices and bills as they are | |
| Unsigned installer (SmartScreen warning) | Run anyway, once, by the owner | |
| No automatic updates | Owner installs a signed-off release by hand | |
| Cash drawer not opened by RESTORA through USB | Agreed method (3.10) | |

## Final

All of sections 1-6 PASS, and every BLOCKED or FAIL row resolved or listed here with the owner's acceptance:

______________________________________________

Owner: ____________________ Date: __________ RESTORA may be used for live service from: __________
