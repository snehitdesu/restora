# Printing: Owner changes of 2026-11-22

Branch `release/counter-batch`. Supersedes the layout part of the 2026-11-19 format (KOT / bill) and keeps its
placement (centred 2 mm inset, 6–74 mm on an 80 mm roll for the EPSON TM-T88V on its Windows driver).

## 1. Bills print like the KOT: no preview page, no Windows dialog

- **POS cart → Print bill**, the bill page's **Print bill / Print receipt**, and **Print bill** after payment send the
  bill straight to the outlet's receipt printer through the same silent queue as kitchen tickets.
- A second tap for the same amount offers **Print a copy** (marked as a copy, the reason recorded).
- Only an outlet with **no** receipt printer uses the browser's print page ("Print from this browser / save PDF").

## 2. "KOT & Print"

Per printer (Settings → Printers): **Print the bill when the order is sent to the kitchen** (on for every existing
bill printer and for new ones, as the Owner chose) and **Print the receipt automatically when the bill is paid**.
Sending prints the KOT, then the PROFORMA BILL; paying prints the TAX INVOICE / RECEIPT. Sending more food later prints
the updated bill; pressing Print bill for the same amount prints nothing more. Paid orders print no proforma.

## 3. Layouts (Owner sample)

- **KOT:** white-on-black banner "DINE-IN | TABLE 04", big white-on-black TOKEN box, KOT #, Date, Server, Station,
  `2x Item` with `>> MODIFIER / NOTE` lines, order note, `Total Items / Total Qty`. Every line bold.
- **PROFORMA BILL:** title, name, GSTIN, FSSAI, bill and table, date and time, server, ITEM QTY RATE AMOUNT (RATE
  is dropped on 58 mm rolls), Discount (n%), CGST / SGST, **GRAND TOTAL** large, and a UPI **Scan to pay** QR for
  the exact amount due when the outlet has a UPI ID.
- **TAX INVOICE / RECEIPT:** name, TOKEN box, GSTIN, FSSAI, server, items, GRAND TOTAL, **NET PAID** large, payment
  box (Mode | Txn Ref, Status).
- Font: Lucida Console (heavier than Courier New, same width), bold, exact black.

Outlet settings (Settings → Outlets → Edit → On the bill, Owner / Admin only): **UPI ID for Scan to pay** (guests pay
into it; a QR payment is still recorded by the cashier) and **FSSAI licence number** (14 digits).

## 4. Day sales summary

**Reports → Day summary** (also linked from the Money desk): one business day on screen and **Print on receipt
printer**. Sections: sales (gross, discounts, sales return, net, tax, refunds, total revenue, payments, balance due),
net sales by category, tax by rate (from the tax invoices), payments by method, sale metrics (number of sales, average
sale, people, average per person), open orders, complimentary and cancelled bills, channels. `reports.view` at the
outlet. Each press prints (kind REPORT).

## Paper test: PASSED (2026-11-22)

The Owner ran the paper test on the EPSON TM-T88V with the release/counter-batch exe (dist-desktop-batch, 09:37,
Setup SHA-256 e12a026e...8dc2) and reported the output as excellent: KOT, bill and receipt printed correctly.

## Paper test steps (for the next printer or a new layout)

1. Send an order with a modifier and a note: KOT prints, then the proforma bill. Check the **"2x" at the left edge is
   fully on the paper**, the banner and TOKEN box are solid black with white letters, every line dark.
2. Press Print bill on the POS: "Already printed" and no second paper; Print a copy prints one marked copy.
3. Set the outlet UPI ID; print a bill: scan the QR with a phone UPI app; the payee and amount must be right.
4. Pay: the tax invoice prints by itself with NET PAID and the payment box; no Windows dialog appears anywhere.
5. Reports → Day summary → Print: the summary prints in full, nothing cut at either edge.
6. Turn the kitchen display off for the outlet (Plan 1) and repeat 1 and 4: tokens free up after payment.
