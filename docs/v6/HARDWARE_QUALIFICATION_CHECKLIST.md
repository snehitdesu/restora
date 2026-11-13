# Hardware qualification checklist (V6 increment 17)

Refreshes `docs/handover/coders-cafe-hardware-acceptance.md` (RC.3) for the V6 printing work: KOT grouping, rounds and
VOID slips (3b), printer profiles for 58 / 80 mm with optional double size and station routing (3c), receipt
templates (8). **Status: NOT RUN. Physical qualification needs the devices on site (B-20); simulated and driver tests
are not physical evidence.** Every row below stays BLOCKED in the readiness matrix until a person runs it and fills in
the evidence columns.

## Before you start

- RESTORA Desktop build under test (version, installer hash) and, for network printers, the printers' IP addresses.
- Synthetic data only (a test outlet); never a real customer's order.
- Record for every printer: make, model, firmware, connection (USB / LAN), driver name and version, roll width.
- Evidence: a photo of every printed slip next to the screen it came from, file name `HW-<row>-<printer>.jpg`.

## Supported and untested devices

| Class | Expected to work | Tested on paper |
|---|---|---|
| ESC/POS network printers, port 9100 (Epson TM-T82/T88 series and compatibles) | Yes (raw ESC/POS, Font A) | None in V6 |
| USB printers through their Windows driver (RESTORA Desktop) | Yes (HTML page sized for 48 / 72 mm printable width) | None in V6 |
| 58 mm rolls, 32 characters (Font B 42 configurable) | Yes | None |
| 80 mm rolls, 42 / 48 characters (Font B 64 configurable) | Yes | None |
| Cash drawer on a network printer's kick port | Yes (ESC p) | None in V6 |
| Cash drawer on a USB printer | Through the driver's own setting only | — |
| Non-Latin scripts on thermal paper | Printed as "?" (no code-page selection) | — |

## Checks

| ID | Check | Expected | Actual | Pass / fail | Evidence |
|---|---|---|---|---|---|
| HW-01 | Test page, 58 mm printer at 32 characters | Digit ruler exactly one line; printer name and closing sentence wrap; nothing cut off | | | |
| HW-02 | Test page, 80 mm printer at 42 and at 48 | As HW-01 at each width | | | |
| HW-03 | Receipt on 58 and 80 mm (paid order with modifiers, notes, discount, GST invoice) | Every line inside the paper; totals and tax match the screen bill exactly | | | |
| HW-04 | Receipt with a template (header / footer lines, phone hidden) | Lines as in the editor preview; amounts unchanged | | | |
| HW-05 | A4 bill from the browser print dialog | One page, every line, readable | | | |
| HW-06 | KOT, double size on, 58 mm | Quantity first, item names wrap under the name, nothing cut; token, table, KOT number, order ref | | | |
| HW-07 | KOT, double size off (printer setting) | Same lines in normal size, bold, full width | | | |
| HW-08 | Grouping: 2 + 3 of the same dish with the same modifiers in one send | One line "5 x …" | | | |
| HW-09 | Second round of the same order | New ticket "ADD-ON: ROUND 2" naming the earlier KOT | | | |
| HW-10 | Cancel a printed ticket at the KDS | One VOID slip "DO NOT PREPARE"; cancelling again prints nothing | | | |
| HW-11 | Station routing without kitchen-station records: a BAR item and a KITCHEN item in one order | BAR printer prints the BAR ticket labelled BAR; KITCHEN printer the KITCHEN ticket; an all-station printer both | | | |
| HW-12 | Reprint a KOT with a reason | Marked REPRINT with the time; no new kitchen quantity | | | |
| HW-13 | Printer switched off, send an order | Job FAILED, the order is saved; retry after power on prints once | | | |
| HW-14 | Paper out mid-print | Job state shown; nothing printed twice after reload | | | |
| HW-15 | Network cable unplugged / replugged (LAN printer) | OFFLINE status, recovers, no duplicate tickets | | | |
| HW-16 | USB printer disconnected / reconnected (Windows) | Job not lost; "Sent to Windows (paper not confirmed)" never shown as printed | | | |
| HW-17 | Desktop restart with jobs queued | Queued Windows jobs older than 5 minutes are not auto-printed | | | |
| HW-18 | Cash drawer opens on a cash payment (network printer) | Opens once per payment; not on UPI | | | |
| HW-19 | Accented and Devanagari dish names | Accents folded; unsupported scripts as "?" (not blank) on KOT; receipts as before | | | |
| HW-20 | KDS screen on a tablet: ticket lifecycle and VOID | Matches the paper | | | |

## Sign-off

| Role | Name | Date | Signature |
|---|---|---|---|
| Restaurant owner / manager | | | |
| Person who ran the checks | | | |
