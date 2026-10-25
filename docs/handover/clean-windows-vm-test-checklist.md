# RESTORA Desktop 1.0.0-rc.2: clean Windows machine test checklist

Purpose: the installation checks that cannot run on the development PC (its RESTORA installation is the owner's real
data). Use a **fresh Windows 10 or 11 (64-bit)** machine or VM that has never had RESTORA / Aharos: not the café's
computer, not the development PC. Record every result (PASS / FAIL + note + screenshot) in the "Result" column.

Files (copy them to the test machine, then check the SHA-256 first):

| File | SHA-256 |
|---|---|
| `RESTORA-Setup-1.0.0-rc.1.exe` (previous release, from the draft GitHub release `v1.0.0-rc.1`) | `67ec34c5c607b8c7f4a8f499dd65e9aecf9df37967aecf801924bc9b7578e0a1` |
| `RESTORA-Setup-1.0.0-rc.2.exe` | see `docs/desktop-release-rc2.md` |
| `RESTORA-Portable-1.0.0-rc.2.exe` | see `docs/desktop-release-rc2.md` |

Check a hash in PowerShell: `Get-FileHash .\RESTORA-Setup-1.0.0-rc.2.exe -Algorithm SHA256`.

## A. Fresh install of rc.2 (VM snapshot "clean" first)

| # | Step | Expected | Result |
|---|---|---|---|
| A1 | Run `RESTORA-Setup-1.0.0-rc.2.exe` | SmartScreen warns (unsigned): More info → Run anyway. Installer offers a folder (default under `%LOCALAPPDATA%\Programs`) | |
| A2 | Finish; "Run RESTORA" | Splash, then the setup screen | |
| A3 | Setup: restaurant, outlet, time zone, currency, owner (tick the Coders' Cafe starter menu once, on a second snapshot) | Owner signed in, dashboard opens | |
| A4 | Help / About or the log `%APPDATA%\Aharos\logs\main.log` | "Aharos 1.0.0-rc.2 starting" | |
| A5 | Create a cashier and a kitchen user (Staff); sign in as each in turn | Each sees only their screens | |
| A6 | POS: takeaway order, 2 items → Send to kitchen | KOT on Kitchen | |
| A7 | Kitchen: Accept → Preparing → Ready → Served | States change | |
| A8 | Cashier: split payment (cash + card) | Order PAID; a payment over the balance is refused | |
| A9 | Kitchen voids a second order's ticket; cashier sees "Voided by kitchen"; manager removes it with password | Bill total drops; audit entry | |
| A10 | Close RESTORA, reopen | Orders still there; owner signs in | |
| A11 | Double-click the shortcut twice quickly | One window; the second launch just focuses it | |
| A12 | App menu → Back Up Now | "Backup created and verified" | |
| A13 | End RESTORA in Task Manager (End task) while signed in; start again | Starts; data intact | |

## B. Upgrade rc.1 → rc.2 (VM snapshot "clean" again)

| # | Step | Expected | Result |
|---|---|---|---|
| B1 | Install `RESTORA-Setup-1.0.0-rc.1.exe`, set up an owner, add 3 orders (one paid), a material with opening stock, an expense | Data present | |
| B2 | Note: order count, payment total, stock on hand, the expense | Written down | |
| B3 | Close RESTORA; run `RESTORA-Setup-1.0.0-rc.2.exe` over it (same folder) | Installs without asking to remove data | |
| B4 | Start | log shows "Applied migrations" and a `*-pre-migration.json` backup in `%APPDATA%\Aharos\backups` | |
| B5 | Owner signs in with the rc.1 password | Signed in (may need to sign in again once) | |
| B6 | Compare with B2 | Every number identical | |
| B7 | Guest QR / phone apps / Cloud sync menus | Gone (deferred in rc.2), no errors | |

## C. Uninstall and reinstall

| # | Step | Expected | Result |
|---|---|---|---|
| C1 | Windows Settings → Apps → RESTORA → Uninstall | Uninstalls | |
| C2 | Check `%APPDATA%\Aharos` | Still there (data, backups, logs) | |
| C3 | Install rc.2 again; start | No setup screen; owner signs in; data from B6 present | |

## D. Portable build (on the same VM, to see the shared data folder)

| # | Step | Expected | Result |
|---|---|---|---|
| D1 | With RESTORA closed, run `RESTORA-Portable-1.0.0-rc.2.exe` | Opens the SAME restaurant data as the installed copy (by design) | |
| D2 | With the installed RESTORA open, run the portable | It exits; the open window is focused | |

## E. Offline

| # | Step | Expected | Result |
|---|---|---|---|
| E1 | Disconnect the network (VM: disable the adapter) and restart Windows | — | |
| E2 | Start RESTORA, sign in, take an order through KOT, payment, bill; check Stock and Money desk; close and reopen | Everything works; no error about the network | |

## F. First-run crash (optional, on a fresh snapshot)

| # | Step | Expected | Result |
|---|---|---|---|
| F1 | Install rc.2; at the splash, end RESTORA in Task Manager within 3 seconds | — | |
| F2 | Start again | Starts normally (setup screen). If the log says "a new one was issued", that is the recovery working | |

Sign-off: tester ____________________  date ____________  all sections PASS: yes / no (list FAILs)
