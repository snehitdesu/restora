# Coders' Cafe hardware acceptance (RESTORA Desktop 1.0.0-rc.3)

**The café's printer is an Epson on USB (model to be confirmed): start with `docs/handover/epson-usb-printer-setup.md`.**
From rc.3 a USB printer is added as a **Windows printer** and prints automatic KOTs and receipts silently; RESTORA
records such a job as "Sent to Windows", never as printed. The drawer kick below needs a network (Ethernet / Wi-Fi)
printer; a drawer on a USB printer can only be opened by the Epson driver's own setting (unverified).

Status: **NOT RUN.** Printing and the cash drawer have only been tested with simulators (ESC/POS over a TCP socket,
drawer-kick bytes). Acceptance requirement 9 stays **BLOCKED** until this sheet is filled in at the café with the
café's own devices. Detailed receipt-printer steps: `docs/physical-printer-test.md` (method A, network ESC/POS).

## Before you start

- [ ] RESTORA 1.0.0-rc.3 installed on the café PC (only after the clean-machine checklist passed:
      `docs/handover/clean-windows-vm-test-checklist.md`), the café's existing data backed up first.
- [ ] Each printer: make, model, paper width (58 / 80 mm), connection. RESTORA prints raw ESC/POS over the network
      (TCP 9100-9109, private IP), or prints to a printer installed in Windows (USB: `epson-usb-printer-setup.md`;
      KOTs and receipts yes, drawer kick no).
- [ ] Fixed IP for every network printer (router DHCP reservation), same network as the café PC.
- [ ] Owner or manager login (Settings › Printers & drawer).

## 1. Receipt printer (counter)

| # | Step | Expected | Result |
|---|---|---|---|
| 1.1 | Printer self-test page | Prints, shows its IP | |
| 1.2 | Printers & drawer → Add printer: role Receipt, Network (ESC/POS), IP, port 9100, characters per line 32 (58 mm) or 42-48 (80 mm) | Saved | |
| 1.3 | Check | "reachable" | |
| 1.4 | Test print | One slip, cut | |
| 1.5 | Real bill after a cash payment (Bill → Send to printer) | Name, address, items, sizes / add-ons, GST lines, ₹ total, Paid, invoice number, nothing cut off (photo) | |
| 1.6 | Send again / Reprint with a reason | Second send refused; reprint printed and audited | |

## 2. Kitchen (KOT) printers, one per station

| # | Step | Expected | Result |
|---|---|---|---|
| 2.1 | Add printer per station (role Kitchen / KOT, its station) | Saved, Check reachable | |
| 2.2 | POS order with items for two stations → Send to kitchen | Each station's printer prints only its items, with table, quantities, modifiers, notes | |
| 2.3 | Add a round to the same order | Only the new items print | |
| 2.4 | Kitchen voids a ticket on the KDS | Voided ticket handled as the kitchen expects (note whether a void slip is wanted) | |

## 3. Cash drawer

| # | Step | Expected | Result |
|---|---|---|---|
| 3.1 | Drawer connected to the receipt printer's drawer port; drawer kick enabled under Printers & drawer | — | |
| 3.2 | Cash payment at the POS | Drawer opens | |
| 3.3 | Card or UPI payment | Drawer stays closed (confirm what the café wants) | |
| 3.4 | Cash drawer session: open with a float, a pay-out, close with the counted cash (Finance › Cash drawer) | Expected vs counted, variance shown | |

## 4. Failure and recovery

| # | Step | Expected | Result |
|---|---|---|---|
| 4.1 | Receipt printer off → send a bill | RESTORA reports Print failed (not Printed); the payment still settles | |
| 4.2 | Printer on → Printers & drawer → Print jobs → Retry | Prints | |
| 4.3 | Kitchen printer off during service → order sent | KOT appears on the KDS anyway; print fails visibly; retry prints it | |
| 4.4 | Network cable of the café PC out (offline) → order, KOT, bill | Network printers on the café LAN keep working only if the LAN itself is up; note the café's actual setup | |
| 4.5 | Restart the café PC → first order of the day | Prints without re-setup | |

## 5. Kitchen display screen

**Corrected 31 Oct 2026.** RESTORA Desktop runs one window on one PC: a second instance is refused, the app opens no
extra windows (`desktop/main/main.ts`: single-instance lock, `setWindowOpenHandler` deny) and the server answers only
on 127.0.0.1. A kitchen screen on a second monitor or a second device is therefore **not a supported setup** in this
release, and the earlier step "second monitor or a second device on the PC" is withdrawn. Kitchen tickets reach the
kitchen by a KOT printer, or by hand-over from the counter (see the kitchen-ticket decision in
`coders-cafe-handover-checklist.md`).

| # | Step | Expected | Result |
|---|---|---|---|
| 5.1 | Kitchen page opened **on the counter PC's RESTORA window** (only if the café chose no kitchen printer) | Tickets readable; cashier can switch back to the POS without losing the order | |
| 5.2 | Ticket ages / ready status visible during a busy hour on that window | Usable, or noted as not practical | |

## Sign-off

| Device | Make / model | Result | Checked by | Date |
|---|---|---|---|---|
| Receipt printer | | | | |
| KOT printer(s) | | | | |
| Cash drawer | | | | |
| KDS screen | | | | |

Owner signature: ____________________
