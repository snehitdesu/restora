# Epson USB thermal printer at Coders' Cafe: setup and acceptance (RESTORA Desktop 1.0.0-rc.3 and later)

Status (2026-10-25): **not tested on a real Epson printer.** Everything below is proved only by automated tests:
the print queue and its retries (`tests/domain/windows-printing.test.ts`), the desktop print agent
(`tests/desktop/print-agent.test.ts`), the ticket page at 58 / 80 mm (`tests/integrations/printer-html.test.ts`) and
the real desktop app with Electron's two Windows printing calls replaced by a recorder (desktop E2E "USB printer").
**No test has put paper through an Epson.** The exact model at the café is not confirmed yet.

## What RESTORA Desktop does with a USB printer (rc.3)

A printer installed in Windows (USB, with the Epson Windows driver) is added in RESTORA as a **Windows printer**.
RESTORA Desktop then prints to it silently, through the Windows print spooler:

| | A. Windows printer (USB, Epson driver) | B. Network ESC/POS printer (Ethernet / Wi-Fi, TCP 9100) |
|---|---|---|
| Automatic KOT when an order is sent | **Yes**, per kitchen station | Yes, per kitchen station |
| Automatic receipt when the bill is paid | **Yes** if "Print the receipt automatically" is ticked (off by default) | Same |
| "Send to printer" on the bill (once; reprint needs a reason) | Yes | Yes |
| Bill page "Print" button (Windows print dialog, by hand) | Yes (any Windows printer) | — |
| One printer for receipts **and** KOTs | Yes ("Prints: Receipts and kitchen tickets") | Yes |
| 58 mm / 80 mm paper | Yes (Paper setting) | Yes (characters per line) |
| Test print | Printers & drawer → the printer's **Test print**; also "This computer's Windows printers" | Test print |
| Status RESTORA can know | **"Sent to Windows (paper not confirmed)"**: Windows took the page. Whether paper came out is never known | "Printed": the printer took the bytes (paper still not proved) |
| Printer unplugged / switched off in Windows | The job fails, RESTORA retries by itself 4 times over about 4 minutes, then stops; Retry by hand from Print jobs | Fails; Retry by hand |
| Cash drawer kick from RESTORA | **No** (see "Cash drawer" below) | Yes (ESC/POS pulse) |
| Works without internet | Yes (USB + the café PC only) | Yes (needs the café's local network) |

How it works: the RESTORA server puts each ticket in the print queue (database), the desktop app takes it within about
1.5 seconds, prints it in a hidden window that has no scripts and no network, and reports what Windows answered. The
queue survives a restart; tickets older than 5 minutes are **not** printed by themselves when RESTORA starts again
(yesterday's KOT never prints at opening time); they stay in Print jobs as failed, to print by hand if still needed.
A ticket that was being sent when RESTORA closed is marked "may or may not have printed: check the paper" and is
never reprinted by itself.

### Cash drawer (USB): hardware-dependent, not supported by RESTORA

RESTORA opens a drawer by sending the ESC/POS "pulse" bytes to the printer's drawer port. Through a Windows driver,
RESTORA sends a page, not raw bytes, so **RESTORA's "Open drawer" button and the automatic opening after a cash sale do
nothing with a USB printer.** RESTORA refuses "Cash drawer connected" on a Windows printer so this is not hidden.

What may work, **unverified, to test on site**: the Epson Advanced Printer Driver (APD) has a cash-drawer setting that
opens the drawer when the driver prints a document (in the driver's printer properties; the exact place depends on the
APD version). It then opens on **every** page sent to that Windows printer, including KOTs if the same printer prints
both. If the café wants that, a common approach is to add the same USB printer twice in Windows (a second printer
queue on the same port), enable the drawer only on the second queue, and choose that second queue in RESTORA for
receipts only. None of this has been tried; record the result in section 7.

## On-site procedure (owner or manager, about 60 minutes)

Do this on the café PC only after the clean-machine checklist passed and the café's data was backed up
(RESTORA menu → Back Up Now). Do not install anything over the current installation without the owner's approval.

### 1. Identify the printer

| Item | Value |
|---|---|
| Model (label under the printer) | |
| Interface: USB only / USB + Ethernet / Ethernet | |
| Paper width: 58 mm or 80 mm (look at the roll) | |
| Cash drawer connected to the printer's DK port: yes / no | |

If the printer has Ethernet, both ways work; USB (this sheet) needs no network setup.

### 2. Windows driver

2.1 Download the **Epson Advanced Printer Driver (APD)** for the exact model from epson.com (Support → the model →
    Drivers). Do not use the generic Windows driver.
2.2 Connect USB, install APD. Windows lists "EPSON TM-… Receipt" in Settings → Bluetooth & devices → Printers &
    scanners. Write the exact name here: ______________________
2.3 Printer properties → Printing preferences: paper = the roll (e.g. **Roll Paper 80 x 297 mm** or the 58 mm roll),
    paper reduction / blank-saving on if offered. RESTORA prints on the paper size set here.
2.4 Windows "Print test page": it prints, full width, and cuts. Photo.

### 3. Add the printer in RESTORA

3.1 Sign in as the Owner → Settings → **Printers & cash drawer**. "This computer's Windows printers" lists the Epson.
    Press its **Test print**: a framed page comes out; **both side lines of the frame are on the paper**. Photo.
3.2 **Add printer**: Name "Counter Epson"; Prints **Receipts and kitchen tickets** (one printer for everything) or
    **Kitchen tickets** with Kitchen station e.g. `KITCHEN` (one printer per station); Connection **Windows printer
    on this computer (USB)**; Windows printer = the Epson; Paper **80 mm** or **58 mm** (characters per line fill in:
    48 / 32); tick **Print new tickets automatically**; tick **Print the receipt automatically when the bill is paid**
    if the café wants a receipt for every paid bill. Save (RESTORA asks for the Owner's password).
3.3 In the printer's row press **Test print**. Print jobs shows "Sent to Windows (paper not confirmed)" and a test
    ticket comes out. Check: nothing cut off on the left or right; text readable. Photo.

### 4. Kitchen tickets (KOT)

4.1 POS → a dine-in order with a kitchen item and a drink → **Send to kitchen**. Within 2 seconds a KOT prints
    without any dialog: KOT number, table, items with quantities, add-ons, notes. Photo.
4.2 With separate printers per station: the kitchen item prints only on the kitchen printer, the drink only on the
    bar printer.
4.3 Send the same order again / tap twice / add a round: **each ticket prints once**; a new round prints only the new
    items. The KDS shows the same tickets.
4.4 Reprint from the order (needs a reason): a copy marked `*** REPRINT ***` comes out; nothing else changes.

### 5. Receipts

5.1 Pay the order in cash. With automatic receipts on: the receipt prints by itself. Otherwise: Bill → **Send to
    printer**. Check: restaurant name, items, GST lines, total, "Paid CASH", invoice number; width right. Photo.
5.2 Press Send to printer again: "Already sent… Use Reprint". **No new payment, invoice or order** (check Payments
    and the order).
5.3 58 mm only: nothing cut off, totals aligned.

### 6. Failures and recovery

6.1 **USB cable out**, then send a KOT. Expected: Windows may hold the job in its own queue (Settings → Printers →
    Open print queue) and print it when the cable is back; or RESTORA shows the job **Failed: "Windows does not list
    the printer…"** and "Tries again by itself". Note which happened: ______________________
6.2 Cable back in within 4 minutes: the KOT prints **once** (not twice). Check Print jobs: one job, "Sent to Windows".
6.3 Cable out for longer than 4 minutes: the job stays **Failed**; press **Retry**: it prints once.
6.4 **Paper out**: send a KOT. Windows / the printer shows the error (RESTORA may already say "Sent to Windows": that
    is all Windows told it). Replace the roll; check whether Windows prints the job by itself; if not, Retry.
6.5 Printer switched off: same as 6.1 – 6.3.
6.6 Quit RESTORA right after sending an order, start it again within 5 minutes: the KOT prints once (or the job shows
    "may or may not have printed"; then check the paper before Retry).
6.7 Restart the PC: Printers & cash drawer still shows the printer with its settings; the next order prints a KOT.
6.8 **Internet off** (network cable out / Wi-Fi off) for a whole order → KOT → payment → receipt: everything prints.

6.9 **Reprint never changes money or stock**: after 4.4 and 5.2, check Payments (no new payment), the order's
    invoice number (unchanged) and Inventory → Ledger (no new consumption rows for that order).
6.10 **Kitchen display**: on a second screen or tablet, sign in as Kitchen → Kitchen. A new order appears within a
    few seconds with the same items as the printed KOT; Accept / Ready change its colour; the printed KOT and the
    screen never disagree.
6.11 **Hung driver (only if the café uses two or more printers)**: RESTORA's print agent sends one ticket at a time
    to every Windows printer and waits up to 60 seconds for Windows to answer. With **one printer** (receipts and KOTs
    on the same Epson) a stuck printer only delays its own tickets, so nothing else is affected. With a **second**
    printer, a stuck first printer can delay the second printer's tickets by up to a minute per stuck ticket: pause
    printer A in Windows (Printers → A → Open queue → Printer → Pause printing), send an order with items for both
    stations, and time B's ticket. Over 5 seconds: report it before a second printer goes live (the fix, one queue per
    printer, is described in `rc3-audit-findings-review-2026-10-26.md` D and was deliberately not built for a
    one-printer café).

### 7. Cash drawer (if one is connected)

7.1 In RESTORA, "Open drawer" with a USB printer: **nothing happens (expected)**.
7.2 Optional: try the Epson driver's drawer setting (see "Cash drawer" above) on a second printer queue used for
    receipts only. Result: ______________________

### 8. Record

| Check | Result (pass / fail + note) |
|---|---|
| 1 Model, interface, paper width | |
| 2.4 Windows test page | |
| 3.1 RESTORA Windows test page: both frame lines on paper | |
| 3.3 Printer row test print | |
| 4.1 Automatic KOT, no dialog, content complete | |
| 4.2 Station routing (if 2+ printers) | |
| 4.3 Each ticket once | |
| 5.1 Receipt content and width | |
| 5.2 Second tap created nothing new | |
| 6.1 – 6.3 Cable out / back: printed once | |
| 6.4 Paper out recovered | |
| 6.6 Quit + restart with a pending ticket | |
| 6.7 Settings survive a PC restart | |
| 6.8 Internet off: everything prints | |
| 6.9 Reprint: no new payment, invoice or stock movement | |
| 6.10 Kitchen display matches the printed KOT | |
| 6.11 Hung printer A does not hold printer B (only with 2+ printers; else N/A) | |
| 7 Drawer (driver setting, if tried) | |

Checked by ______________ date ________. Acceptance requirement 9 stays **BLOCKED** until this table is filled in at
the café with the café's own printer: Windows accepting a job is not proof that paper printed.
