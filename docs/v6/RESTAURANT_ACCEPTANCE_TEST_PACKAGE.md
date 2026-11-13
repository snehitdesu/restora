# Restaurant acceptance test package (staging, synthetic data)

For a person to run on a **staging** deployment (or RESTORA Desktop on a test computer) with **synthetic data only**:
no real customer, no real payment, no real message. Nothing in this package has been run by a restaurant yet; a pilot
counts as passed only when a cooperating restaurant has run it and signed (release gate 13).

**Common preconditions.** A fresh organization created with `npm run bootstrap:owner` (staging) or the desktop first
run; payment provider = UPI emulator or cash only; messaging providers unset (links are shown on screen); one receipt
printer and one kitchen printer if hardware rows are run (see `HARDWARE_QUALIFICATION_CHECKLIST.md`).

**Synthetic data set.** Outlet "Test Kitchen" (GSTIN 36ABCDE1234F1Z1, series TST); staff: Manager, Cashier, Kitchen,
Captain (fictional names, `@example.test` addresses); menu: Masala Dosa ₹120 (modifier Extra ghee ₹15), Filter Coffee
₹40 (BAR), Veg Biryani ₹220 (Half / Full); materials: rice, oil, coffee powder with recipes; supplier "Test Traders".

Columns for every test: **Actual result · Pass / Fail · Evidence (screenshot / file) · Defect ref · Tester / date**.
They are left empty here on purpose.

| # | Scenario | Steps (summary) | Expected |
|---|---|---|---|
| 1 | Owner setup | Bootstrap / first run; sign in as Owner | Dashboard; setup guide shown |
| 2 | Restaurant configuration | Outlet details, GSTIN, invoice series, timezone | Saved; audit entry |
| 3 | Business day | Set start 04:00 effective tomorrow | Shown as scheduled; today unchanged |
| 4 | Menu creation | Create the 3 dishes, variants, modifier | Visible on POS |
| 5 | Inventory setup | Materials, units, opening stock | Stock on hand correct |
| 6 | Supplier setup | Add "Test Traders"; approve | Active vendor |
| 7 | Staff creation | Add 4 staff; set-up links | Each signs in once with own password |
| 8 | Permissions | Cashier opens Finance, Staff, P&L | "Not available"; API 403 |
| 9 | Tables | Floor with 6 tables | Shown on POS and captain app |
| 10 | Reservations | Booking for 4 at 8 pm; check-in | Table held; arrival recorded |
| 11 | Walk-in order | Takeaway, 2 dosas | Token issued; KOT |
| 12 | POS order | Table T3: dosa + coffee | One KOT per station |
| 13 | Item modification | Add ghee before sending; change qty | Bill updates; sent lines cannot change silently |
| 14 | KOT generation | Send; add a second round | ADD-ON: ROUND 2 ticket naming the first |
| 15 | Kitchen preparation | KDS: accept → ready → served | States in order; guest tracking updates |
| 16 | KOT printing | Print on 58 / 80 mm | Layout per printer; grouping; nothing cut |
| 17 | Receipt printing | Paid order receipt; reprint | Reprint marked; identical lines |
| 18 | Cash payment | Pay T3 in cash | Order PAID; invoice issued; drawer expected cash up |
| 19 | UPI (supported flow) | Emulator QR payment | Confirmed only after the bank emulator says so |
| 20 | Split billing | T4 split 3 ways | Shares add up to the paisa |
| 21 | Partial payment | Pay ₹100 of ₹367.50 | Balance due shown; acknowledgment, not a receipt |
| 22 | Payment failure | Emulator decline | Order unpaid; retry possible; nothing doubled |
| 23 | Refund | Manager refunds ₹50 (password) | Credit note; refund ≤ paid; listed with reason |
| 24 | Cancellation | Cancel a sent order with reason | VOID slip for printed tickets; stock not consumed |
| 25 | Inventory deduction | After sales, check stock | Recipe quantities consumed once |
| 26 | Stock adjustment | Count variance with reason | Ledger entry; value updated |
| 27 | Forecasting | Open Demand forecast | Estimates with confidence and explanation, or "Insufficient history" |
| 28 | Supplier RFQ | RFQ for rice to 2 suppliers | Sent; quotes recorded |
| 29 | Quotation comparison | Compare | Lowest landed cost highlighted |
| 30 | Purchase order | Award → PO | PO DRAFT → approved per rules |
| 31 | Goods receiving | GRN partial then full | Stock increases; PO status follows |
| 32 | End-of-day reconciliation | Money desk: declare, deposit, close | Variance shown; day closed; reopen needs password |
| 33 | Reports | Sales, tax, payments for the day | Agree with the bills and payments exactly |
| 34 | Export | CSV export of daily sales | Downloads; matches the report; expires later |
| 35 | Backup | Desktop: Back up now | File created; integrity check passes |
| 36 | Restoration | Restore the backup on a second test computer | Same orders, payments, stock |
| 37 | Internet disconnection | Hosted: unplug; Desktop: keep selling | Hosted shows offline state; desktop works |
| 38 | Internet recovery | Replug | Pending items complete; nothing doubled |
| 39 | Printer disconnection | Turn kitchen printer off; send order | Order saved; job failed visibly |
| 40 | Printer recovery | Turn on; retry | Prints once |
| 41 | Desktop restart | Restart Windows mid-day | App resumes; open orders intact |
| 42 | Sync interruption | (Only when Sync V2 exists; today N/A) | — |
| 43 | Sync recovery | (Only when Sync V2 exists; today N/A) | — |
| 44 | Unauthorized access | Kitchen user opens /finance, API calls with another outlet's id | Not available / 403 / 404 |
| 45 | Owner recovery | Generate recovery codes; recover with one | New password works; code works once; other sessions signed out |
