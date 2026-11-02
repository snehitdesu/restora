# RESTORA Desktop: clean Windows machine test checklist (install, first run, upgrade, uninstall)

Status: **BLOCKED until run.** No clean Windows VM or spare PC was available to the development session; none of
these steps has been performed. Opening the installer as an archive is **not** an installation test.

Updated 2026-11-02 for the **staging build 1.0.0-rc.6**: the installer built from the staging commit (`3de0d55` — the
Coders' Cafe first-run import, the onboarding fixes, F1 / F2 — plus the version bump to 1.0.0-rc.6, so the staging
build can never be confused with an rc.5 build). Sections A–E were written for rc.4: run them
with the staging installer wherever they say rc.4 (B is then the upgrade rc.4 → staging build), then run section F.
CI checks the unpacked app only (`electron-builder --dir`); the NSIS installer itself is built and tested nowhere else.

Purpose: the installation checks that cannot run on the development PC (its RESTORA installation holds the owner's
real data and must not be touched). Use a **fresh Windows 10 or 11 (64-bit)** machine or VM that has never had
RESTORA / Aharos: not the café's computer, not the development PC. Take a VM snapshot named "clean" before section A
and go back to it before section B. Use made-up restaurant data only. For each row write PASS / FAIL / BLOCKED, a
note, and the screenshot file name.

## Files (copy them to the test machine; check the SHA-256 before anything else)

| File | SHA-256 |
|---|---|
| `RESTORA-Setup-1.0.0-rc.2.exe` (previous candidate, for the upgrade test) | `3b2da6094f147007ffac1d95968195127c52be0face2c77d007bcb814df2ee1b` |
| `RESTORA-Setup-1.0.0-rc.4.exe` | `1d54e2731c2fd171231a48233f8568a9801945959117f5e7f0ef949206bd8a70` (`docs/desktop-release-rc4.md`) |
| `RESTORA-Portable-1.0.0-rc.4.exe` | `f0ea9067e488da55d502217dbd6c31ded1dc77511bd190d64e2a4e756535fc2f` (`docs/desktop-release-rc4.md`) |

| `RESTORA-Setup-1.0.0-rc.6.exe` built from the **staging commit** (`git checkout <sha>`, `npm ci`, `npm run desktop:dist` on a PC with at least 8 GB of free memory — CI gives type-checking 6 GB); About RESTORA must say 1.0.0-rc.6 | commit SHA: `________________` · installer SHA-256: `________________` |

Every `1.0.0-rc.5` installer (`RESTORA-Setup-1.0.0-rc.5.exe` / `RESTORA-Portable-1.0.0-rc.5.exe`, built 1 Nov 2026)
predates the Coders' Cafe import, the onboarding fixes and F1 / F2: **do not use them** for this test.

PowerShell: `Get-FileHash .\RESTORA-Setup-1.0.0-rc.4.exe -Algorithm SHA256`. A different value: stop, do not run it.

## A. Fresh install of rc.4 (snapshot "clean")

| # | Step | Expected | Result |
|---|---|---|---|
| A1 | `Get-AuthenticodeSignature .\RESTORA-Setup-1.0.0-rc.4.exe` | `NotSigned` (expected: no certificate yet) | |
| A2 | Run the installer | SmartScreen "Windows protected your PC" (unsigned): More info → Run anyway. Not asked for administrator rights (per-user install). The installer offers a folder under `%LOCALAPPDATA%\Programs`; write it down | |
| A3 | Finish with "Run RESTORA" | Splash, then the setup screen. Desktop and Start-menu shortcut "RESTORA" exist | |
| A4 | Settings → Apps → Installed apps | "RESTORA" version 1.0.0-rc.4 listed | |
| A5 | Setup: restaurant "Test Café", outlet, time zone Asia/Kolkata, INR, owner (no starter menu) | Owner signed in, dashboard opens | |
| A6 | `%APPDATA%\Aharos\logs\main.log` | "Aharos 1.0.0-rc.4 starting", "Automatic backups every 4 h" | |
| A7 | Staff: create Manager, Cashier, Kitchen users; sign in as each | Each sees only their screens; only Owner / Manager see Settings → Backups | |
| A8 | Menu: 2 items (one food, one drink), price and GST as the owner's test values | Saved | |
| A9 | Cashier: dine-in order on a table → Send to kitchen; Kitchen: Accept → Preparing → Ready → Served | KOT appears on Kitchen; states change | |
| A10 | Cashier: pay cash + UPI (split); a second takeaway paid by card | Orders PAID; a payment over the balance is refused | |
| A11 | Wait 1 minute; Settings → Backups (Owner) | "Backed up" with a time a minute after start; next backup about 4 hours later | |
| A12 | RESTORA menu → Back Up Now | "Backup created and verified"; "No backup drive is set up" | |
| A13 | Insert a USB stick. RESTORA menu → Backup Settings (Owner) → Choose Backup Drive Folder…: confirm the password, choose a folder on the stick, Back Up Now | "Copied and verified on: E:\…"; Settings → Backups shows the drive "Copied" | |
| A14 | Remove the USB stick; Back Up Now | Local backup verified; the message says the copy to the drive FAILED; a yellow banner for the Owner / Manager; **no banner** for the Cashier | |
| A15 | Sign in as the Cashier: RESTORA menu → Backup Settings → Choose Backup Drive Folder… | Refused ("Only the restaurant Owner…") | |
| A16 | Close RESTORA (RESTORA menu → Quit) | It closes within a few seconds; a new `*-auto.db` in the backups folder unless one was taken in the last 30 minutes | |
| A17 | Reopen; sign in as Owner | Orders, payments, users still there | |
| A18 | Double-click the shortcut twice quickly | One window; the second launch focuses it | |
| A19 | With RESTORA open and signed in: Task Manager → End task; start again | Starts; data intact; the log has no "integrity" error | |
| A20 | Put the PC to sleep for 10 minutes with RESTORA open (VM: suspend), wake it | RESTORA still works; Settings → Backups still "Backed up" (no false alarm) | |

## B. Upgrade rc.2 → rc.4 (back to snapshot "clean")

| # | Step | Expected | Result |
|---|---|---|---|
| B1 | Install `RESTORA-Setup-1.0.0-rc.2.exe`; set up an owner, a manager and a cashier | rc.2 running | |
| B2 | Representative data: 5 menu items with one modifier; a material with opening stock and a recipe; 4 orders (2 paid, 1 cancelled, 1 open with a KOT); one refund; a wastage entry; an expense; a supplier; a printer (Windows printer "Microsoft Print to PDF", 80 mm, prints receipts and kitchen tickets) | Saved | |
| B3 | Write down: number of orders by status, total of payments, stock on hand of the material, expense amount, printer settings | Written | |
| B4 | RESTORA menu → Back Up Now | Verified backup | |
| B5 | Quit RESTORA; run `RESTORA-Setup-1.0.0-rc.4.exe` over it (same folder) | Installs; never asks to remove data | |
| B6 | Start | `main.log`: "Applied migrations: 20261027100000_windows_printing" (added in rc.3; rc.4 adds none) and a `*-pre-migration.json` backup in `%APPDATA%\Aharos\backups` | |
| B7 | Owner signs in with the rc.2 password | Signed in (may need to sign in again once) | |
| B8 | Compare with B3 | Every number identical; the printer still listed with the same settings | |
| B9 | The open order: add an item, send to kitchen, pay | New KOT; order PAID | |
| B10 | Inventory → Stock; Finance → Money desk / reports | Values match B3 plus B9's sale | |
| B11 | End task during an order (after Send to kitchen, before payment); start again | The order and its KOT are there; nothing duplicated | |
| B12 | Settings → Backups | "Backed up" within a minute of the first rc.4 start | |
| B13 | Restore drill: RESTORA menu → Restore from Backup… (Owner) → the B4 backup | Data back at B3 state; a pre-restore backup exists; restore that pre-restore backup → B9's sale is back | |

## C. Installer checks

| # | Check | Expected | Result |
|---|---|---|---|
| C1 | Version: right-click the installed `Aharos.exe` → Properties → Details | Product "RESTORA", version 1.0.0-rc.4 | |
| C2 | Architecture | 64-bit Windows only (the installer refuses or is not offered on 32-bit) | |
| C3 | Install folder | Per-user, under `%LOCALAPPDATA%\Programs` (A2); data in `%APPDATA%\Aharos` (not in the install folder) | |
| C4 | Uninstall: Settings → Apps → RESTORA → Uninstall | Uninstalls; `%APPDATA%\Aharos` (data, backups, logs) **still there** | |
| C5 | Reinstall rc.4; start | No setup screen; owner signs in; data from B present | |
| C6 | Portable: with RESTORA closed, run `RESTORA-Portable-1.0.0-rc.4.exe` | Opens the **same** restaurant data as the installed copy (by design: one data folder per Windows user) | |
| C7 | Portable while the installed RESTORA is open | It exits; the open window is focused (single instance) | |
| C8 | SmartScreen / antivirus | Warning only (unsigned); note any antivirus quarantine | |

## D. Offline

| # | Step | Expected | Result |
|---|---|---|---|
| D1 | Disable the network adapter; restart Windows | — | |
| D2 | Start RESTORA, sign in, order → KOT → payment → bill; stock and money desk; Back Up Now; close and reopen | Everything works; no network error | |

## E. First-run crash (optional, fresh snapshot)

| # | Step | Expected | Result |
|---|---|---|---|
| E1 | Install rc.4; end RESTORA in Task Manager within 3 seconds of the splash | — | |
| E2 | Start again | Starts normally (setup screen). "a new one was issued" in the log is the recovery working | |

## F. Staging build: first run with the Coders' Cafe data (snapshot "clean")

Upgrade B with the staging build applies, after rc.4's: `20261028100000_split_bill_shares`,
`20261029100000_reservation_lifecycle`, `20261030100000_replenishment_alerts`, `20261031100000_supplier_rfq`,
`20261101092558_add_organization_setup_completed`, `20261101100000_gateway_refunds_discount_policy`,
`20261102100000_staff_pin_terminals`, `20261103100000_setup_completed_existing_orgs`,
`20261104100000_invoice_unclassified_tax` (adds the invoice column for tax charged without a GSTIN and fills it for
invoices issued before it, from their own figures; nothing else changes).

| # | Step | Expected | Result |
|---|---|---|---|
| F1 | Install the staging build; start | Setup screen; "Start with the Coders' Cafe menu" is ticked | |
| F2 | Fill the restaurant and owner; finish the first-run screen; sign in as the owner | The dashboard opens directly (no blank screen, no setup page); signing out and in again lands on the dashboard. (Box unticked instead: the owner is sent to Setup, and "5. Finish" → Complete setup opens the dashboard) | |
| F3 | Menu | 149 items in 16 categories, each GST 5 % (prices exclude GST); hot drinks at the board prices: Americano 140, Cappuccino 130, Flat White 90, Hot Chocolate 160 | |
| F4 | Tables; Suppliers; Inventory → stock | T01–T10; 3 suppliers (Metro / Reliance, Finest Traders, Zomato Hyperpure) waiting for approval; opening stock on 11 materials (for example chicken wings 28 kg, olive oil 3 L) | |
| F5 | Recipes | 43 batch recipes (18 approved, 25 draft) and 149 dish recipes (25 approved, 124 draft); each draft says why | |
| F6 | Settings → Printers: "Microsoft Print to PDF", 80 mm, receipts. Order 2 × Baked Potato Wedges, pay cash, print the receipt | Bill ₹231.00 (₹220 + ₹11.00). With no GSTIN set (today): the PDF shows `Tax 5% Rs.11.00`, no GSTIN, no CGST / SGST. After the owner sets the confirmed GSTIN: `GSTIN …`, `CGST 2.5% Rs.5.50`, `SGST 2.5% Rs.5.50` | |
| F7 | Quit; start again | No setup screen; still 149 items (the import never runs twice); the order is there | |
| F8 | Uninstall; check `%APPDATA%\Aharos`; reinstall the staging build; start | Data folder still there after uninstall; after reinstall no setup screen and the Coders' Cafe data and the order are back | |
| F9 | Owner dashboard (GSTIN not set) | A warning "Tax is charged, but no GSTIN is set" with a link to organization settings (selling is not blocked) | |
| F10 | Reports → Tax summary for the day of F6; Integrations → Accounting export, Generic CSV, the same day | Tax summary: taxable ₹220, "Tax without GSTIN (unclassified)" ₹11.00, total tax ₹11.00 (never ₹0, no CGST / SGST). Export: the file downloads; a warning names ₹11.00 charged without a seller GSTIN; every reconciliation row "Matches"; the CSV has the ledger "Output tax - unclassified (no GSTIN)" 11.00 | |
| F11 | Second fresh data folder (`AHAROS_DATA_DIR`), first run with the box **unticked**; owner → Menu | "Start with the Coders' Cafe data" describes 149 menu items in 16 categories, 192 recipes (43 approved, 149 drafts), 172 materials, 3 pending suppliers, opening stock for 11 materials, tables T01–T10 (not the old 64-item menu). Import data → the report shows Menu items 149 created, Updated 0 everywhere, no conflicts, and the open questions; the menu then has 149 items and the offer is gone | |

Sign-off: tester ____________________ date ____________ machine / VM ____________________ all sections PASS: yes / no
(list every FAIL and BLOCKED)
