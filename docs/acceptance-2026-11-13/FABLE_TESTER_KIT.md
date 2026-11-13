# RESTORA real-user acceptance: tester kit (Fable Engage)

Prepared 2026-11-13 for code `feat/password-recovery` after `ee26210` (1.0.0-rc.6 plus the acceptance fixes). This kit
is for **human testers** run through Fable Engage. Engineering cannot run these sessions itself: nothing in RESTORA
connects to Fable Engage, and the scripted walkthroughs in `FINAL_ACCEPTANCE_REPORT.md` are **not** real-user results.

## 1. Rules for every session (non-negotiable)

| Never give a tester | Instead |
|---|---|
| Production credentials, the hosted URL `restora-download.antideploy.app`, or any Antideploy / database access | The isolated test environment below, on its own machine |
| A personal account (the Owner's, Snehit's, Prashanth's or any real staff member's) | The synthetic accounts in section 3, one set per tester, passwords changed per session |
| Real customer names, phone numbers or e-mail addresses | The seeded guests (`… Kumar`, `90000000xx`, `@example.com`) or invented ones |
| The Coders' Cafe laptop, `%APPDATA%\Aharos`, or a copy of its database | Nothing. Testers never sit at that computer |

Testers enter only invented data. Recording (screen and voice) is fine. Recordings must not show any browser tab other
than the test environment.

## 2. Test environments

Two disposable environments are built from the same commit. Neither is ever pointed at a real database.

| Env | Purpose | Database | Built by |
|---|---|---|---|
| **E1 Blank** | Journey 1 only: first Owner, restaurant set-up from nothing | Fresh SQLite file, migrations only, no seed | `npm run bootstrap:owner` with a synthetic org name ("Fable Test Kitchen"), then the Owner finishes `/setup` on screen |
| **E2 Seeded** | Journeys 2–18 | Fresh SQLite file + demo seed (`ALLOW_DEMO_SEED=true`): org "Aharos Demo Restaurant Group", outlets Hyderabad Central and Jubilee Hills, menu, stock, suppliers, guests | `e2e/prepare-db.ts` method; reset between testers |

How to build either one (an engineer does this, on a test machine, **never** the Coders' Cafe laptop):

1. `git archive` the commit into an empty folder; `npm ci`.
2. `DATABASE_URL=file:./fable-e1.db` (or `fable-e2.db`). Run `npx prisma migrate deploy` (never `db push`).
3. E2: `ALLOW_DEMO_SEED=true npx tsx prisma/seed.ts`. E1: `npm run bootstrap:owner -- --expect-provider sqlite`.
4. `npm run build && npm start` on `127.0.0.1:3000`. For a remote tester, use the session tool's screen share.
   Do **not** open the port to the internet. Do **not** deploy a test copy to Antideploy: the free plan's single
   live app is production.
5. Add a simulated receipt printer and a simulated kitchen printer (Settings → Printers,
   transport *Simulated*). Physical printers are tested separately (section 6).
6. After the session: stop the server, keep the logs and the tester's notes, and delete the `.db` file.
   Rebuild from step 2 for the next tester.

## 3. Accounts (E2)

The demo seed's shared password is public (it is in the repository). Before each session, an engineer sets a fresh
password for every account the tester will use: Staff → *set-up link* as the Owner, or `/account/password` while signed
in as that account. Write the passwords on the tester's task card only. Never reuse them.

| Role | Account | Outlet | Used in |
|---|---|---|---|
| Owner | `owner@demo.local` (Priya Owner) | All | Owner script |
| Manager | `manager@demo.local` (Manoj Manager) | Hyderabad Central | Manager script |
| Cashier | `cashier@demo.local` (Chandni Cashier) | Hyderabad Central | Cashier script |
| Kitchen | `kitchen@demo.local` (Kiran Kitchen) | Hyderabad Central | Kitchen script |
| Captain (supporting) | `captain@demo.local` | Hyderabad Central | Places orders for the Kitchen script |

E1 has a single Owner, created at bootstrap with a synthetic e-mail (`fable-owner@test.invalid`).

## 4. Role scripts

Each task has a goal written in the restaurant's words. The facilitator does not show where to click. Record per task:
**completed / completed with help / not completed**, time taken, wrong turns, words the tester used for things, and
any accessibility barrier (keyboard, zoom 200 %, screen reader, contrast, touch target).

### 4.1 Owner (E1 then E2, about 60 min)

| # | Journey | Task as given to the tester | Success looks like |
|---|---|---|---|
| O-1 | 1 | "You have just bought RESTORA. Sign in and set up your restaurant: name, address, GST number, opening hours, one outlet." | `/setup` completed; dashboard shows the restaurant |
| O-2 | 1 | "Write down your recovery codes the way you would in real life." | Codes generated; tester can say where they would keep them |
| O-3 | 2 | (E2) "Add a new dish, *Masala Maggi*, at ₹120 with 5 % tax, in a new category *Snacks*." | Item on the POS menu |
| O-4 | 2 | "Guests can add *Extra cheese* (+₹20) or *Egg* (+₹15), at most two. Set that up for Masala Maggi." | Modifier group, max 2, attached |
| O-5 | 15 | "A new cashier, *Ravi*, starts tomorrow. Add him and give him a way to set his own password." | Staff added, set-up link produced |
| O-6 | 15 | "Make sure Ravi cannot see your profit and loss." | **Expected FAIL**: a Cashier holds `finance.view` (blocker B-11). Record the tester's reaction |
| O-7 | 8 | "Change what is printed at the bottom of the bill to *Visit again! Free Wi-Fi: CafeGuest*, and preview it." | **Expected FAIL**: there is no bill-template editor. Record where the tester looked |
| O-8 | 17 | "How much did Hyderabad Central sell yesterday, and what was the best-selling dish?" | Answer found in Reports / Analytics |
| O-9 | 14 | "Ask two suppliers for a price for 20 kg of onions and order from the cheaper one." | RFQ issued, quotes entered, PO raised |

### 4.2 Manager (E2, about 45 min)

| # | Journey | Task | Success |
|---|---|---|---|
| M-1 | 3 | "Table 5 has just sat down, four people. Start their order: two Masala Dosa, one Filter Coffee." | Order created on T5 with 4 covers |
| M-2 | 16 | "The Sharma family booked for 8 pm tonight, 6 people. Add the booking, then seat them when they arrive." | Booking created → seated |
| M-3 | 12 | "A guest paid ₹500 cash for yesterday's order but one dish was cold. Refund ₹150." | Refund with reason and password confirmation; refund listed |
| M-4 | 13 | "Count the Store's stock of onions and tomatoes and post the count." | Count created, entered, approved |
| M-5 | 13 | "Send 5 kg of rice from the Store to the Kitchen." | Issue posted |
| M-6 | 18 | "Close today's cash drawer. You counted ₹10 less than expected." | Drawer closed, variance -10 shown |
| M-7 | 17 | "Check today's sales and any alerts." | Dashboard / alerts read correctly |
| M-8 | 15 | "Approve Kiran's leave request for Friday." | Leave approved |

### 4.3 Cashier (E2, about 40 min)

| # | Journey | Task | Success |
|---|---|---|---|
| C-1 | 3–4 | "A takeaway customer wants one Masala Maggi with extra cheese and a cold coffee. Take the order and send it to the kitchen. Tell the customer their number." | Order sent; tester says the **KOT number**. Note whether they find it, and whether they call it a "token" |
| C-2 | 7 | "The customer is ready to pay. Print the bill." | Bill printed (simulated); tester checks it |
| C-3 | 10 | "They pay ₹200 cash. Give the right change." | Payment recorded, change shown |
| C-4 | 11 | "Table 3 wants to split the bill equally between two people, one by card, one by UPI." | Two shares paid; balance zero |
| C-5 | 9 | "A customer from an hour ago lost their bill. Find it and print it again." | Order found (by invoice number or reference), reprint with reason, marked REPRINT |
| C-6 | 12 | "A customer asks you for a refund." | Cashier cannot refund; the screen should say who can |
| C-7 | 18 | "Open the drawer with ₹2,000 float. Pay ₹150 to the milk vendor from the drawer." | Session opened, pay-out recorded |

### 4.4 Kitchen (E2, about 25 min; a facilitator or the Captain places orders)

| # | Journey | Task | Success |
|---|---|---|---|
| K-1 | 5 | "New orders are coming. Tell me which one came in first and what is on it." | Correct ticket read from the KDS |
| K-2 | 6 | "Start cooking ticket N. Mark it ready when it is done." | NEW → PREPARING → READY |
| K-3 | 6 | "The waiter took the food. Mark it served." | Ticket leaves the board |
| K-4 | 5 | "The ticket printer jammed. Print ticket N again." | Reprint with reason, same number, REPRINT |
| K-5 | 5 | "One order has a dish at the bar and a dish in the kitchen. Which ticket number does the customer have?" | **Expected confusion**: one order has two KOT numbers (token gap). Record it |
| K-6 | — | "Can you see how much the restaurant made today?" | No: the kitchen sees no money |

## 5. Accessibility protocol (every role)

Run at least one tester per role with **keyboard only**, one at **200 % zoom** on a 1366 × 768 screen, one on a
**phone** (Captain / Manager screens) and, if available, one **screen-reader** user (NVDA on Windows) for the POS and
KDS. Record each barrier with the screen, the element, and what the tester tried. The automated axe sweep
(`e2e/quality-sweep.spec.ts`) is a floor, not a substitute.

## 6. Hardware (separate session, Owner present)

Physical Epson TM-T88V and cash drawer, on a test computer with RESTORA Desktop in a scratch data folder, never the
Coders' Cafe installation: follow `HARDWARE_ACCEPTANCE_CHECKLIST.md`. Print a KOT, a receipt at 80 mm, the same receipt
on a 58 mm printer if one is available, a reprint, the long-name test dish *Paneer Butter Masala with Garlic Butter Naan
and Jeera Rice Combo* with two modifiers, and a drawer kick after a cash sale. Photograph every slip.

## 7. Findings form (one row per finding)

| Field | Content |
|---|---|
| ID | FE-<role letter>-<n> |
| Role / Env / Task | e.g. Cashier / E2 / C-5 |
| Steps | What the tester did, in order |
| Expected | From the task's "success" column |
| Actual | What happened, the tester's words |
| Evidence | Recording timestamp, screenshot |
| Severity | S1 stops the task or risks money / data; S2 task done with help; S3 slows or confuses; S4 cosmetic |
| Type | Usability / Accessibility / Defect |

Engineering then adds root cause, fix and regression test for each finding, per the defect template in the final
report, and repeats the affected journey.
