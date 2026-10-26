# RESTORA Desktop 1.0.0-rc.4: clean Windows machine test checklist (install, upgrade, uninstall)

Status: **BLOCKED until run.** No clean Windows VM or spare PC was available to the development session; none of
these steps has been performed. Opening the installer as an archive is **not** an installation test.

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

Sign-off: tester ____________________ date ____________ machine / VM ____________________ all sections PASS: yes / no
(list every FAIL and BLOCKED)
