# RESTORA Desktop 1.0.0-rc.9: install and rollback at the counter PC

Built 2026-12-04 from `chore/deps-security` @ `d303f6a` (Electron 44.12.1, zod 4, UI phases 1-8, order charges,
update button + cloud-mode update pop-up). UNVERIFIED test build, offered on the download page like rc.8.

| | |
|---|---|
| Installer | `RESTORA-Setup-1.0.0-rc.9.exe`, 140,740,569 bytes, SHA-256 `53ec1902909f75e956475c65b3a6ac0f83fc57ea02621b5b3c8727ad9285306a` |
| Portable (not published) | `RESTORA-Portable-1.0.0-rc.9.exe`, 140,527,865 bytes, SHA-256 `e211b6739c87e955e520e48cb75c90654afe5ffc03340d1241da289e781b3191` |
| Published | Antideploy bucket of restora-app, key `releases/1.0.0-rc.9/RESTORA-Setup-1.0.0-rc.9.exe` (size and SHA-256 verified by reading it back) |
| Checks run | full suite on the dependency updates (4895 passed); desktop + screen + website suites with the update button (1216 passed); updater tests; 44/44 packaged-app checks; owner tried it in cloud mode on a separate data folder (`AHAROS_DATA_DIR`) |
| Checks NOT run | clean Windows machine checklist; installing over a live restaurant; paper test on a real receipt printer; a real update from rc.9 to a later version |
| Updates | from rc.9 on, RESTORA checks `/download/latest.json` 2 min after start and every 6 h: in-app banner (local mode), pop-up (cloud mode, Later = ask again after 24 h), Windows notification, menu "Install Update (x)...". Installing is always the Owner's choice; the installer is checked against the published size and SHA-256 before it runs |

Not code-signed: Windows SmartScreen asks for confirmation (More info, then Run anyway).
Files are in `deps-security/dist-desktop-rc9/` on the build laptop, or download from `https://restora-app.antideploy.app/download`.
Use **Setup**, not Portable, at the counter.

## Coders' Cafe (cloud-mode counter): the short version

A cloud-mode counter keeps no restaurant data on the PC (everything is on restora-app), so there is nothing to back
up or restore on it. About 10 minutes:

1. Download `RESTORA-Setup-1.0.0-rc.9.exe` from `https://restora-app.antideploy.app/download` on the counter PC.
2. In RESTORA: **Alt → RESTORA → Quit RESTORA**.
3. Run the installer (SmartScreen: **More info → Run anyway**), accept the defaults. Do not uninstall first.
4. RESTORA opens. **Alt → RESTORA → About RESTORA** shows `1.0.0-rc.9`. Sign in if asked.
5. Check: today's orders are there; **Printing Status…** shows the printer; print a test KOT and bill.
6. **Alt → RESTORA → Check for Updates…** says "RESTORA is up to date".

Rollback (only if something fails): quit RESTORA and run the rc.8 installer
(`restora-worktrees/signin-timing/dist-desktop-ux/RESTORA-Setup-1.0.0-rc.8.exe` on the build laptop). Nothing else to
restore: the data is on the server.

The rest of this file is for a **local-mode** counter (data on the PC).

Time needed: about 30 minutes. Do it when the restaurant is closed or quiet: the counter cannot bill
while RESTORA is being replaced.

## Before you go (on the laptop)

1. Copy `RESTORA-Setup-1.0.0-rc.9.exe` to a USB drive (or Google Drive).
2. Also put the **current** installer on the same drive, for rollback. The website now offers rc.9, so take
   rc.8 from the build laptop: `restora-worktrees/signin-timing/dist-desktop-ux/RESTORA-Setup-1.0.0-rc.8.exe`
   (SHA-256 `913ad57a...b4976`). If the counter PC runs an older build than rc.8, take that build's installer
   instead (step 1 below shows the version).
3. Optional check that the copy is not damaged, in PowerShell on the counter PC:
   `Get-FileHash E:\RESTORA-Setup-1.0.0-rc.9.exe` must show the SHA-256 above (E: = the USB drive).

## Install (at the counter PC)

1. **Note the current version.** In RESTORA: menu **RESTORA → About RESTORA**. Write it down.
2. **Finish the day's work.** Settle open bills; make sure no order is mid-way.
3. **Back up.** Menu **RESTORA → Back Up Now**. Wait for the success message, then
   **RESTORA → Backup Status…** and check the time of the last backup is just now.
4. **Take a copy off the PC.** Menu **RESTORA → Open Backups Folder**. Copy the newest
   `aharos-…-manual.db` **and** its matching `.json` file to the USB drive.
5. **Close RESTORA completely**: menu **RESTORA → Quit RESTORA** (closing the window also quits; it takes a closing backup first).
   Check Task Manager shows no `Aharos` / RESTORA process.
6. **Run `RESTORA-Setup-1.0.0-rc.9.exe`** from the USB drive.
   - If Windows SmartScreen says "Windows protected your PC": **More info → Run anyway**.
   - Install for the same Windows user as before, in the same place (accept the defaults).
   - Do **not** uninstall the old version first. Installing over it keeps the data; uninstalling also
     keeps the data (`%APPDATA%\Aharos` is never deleted), but it is an unneeded extra step.
7. **Start RESTORA.** The first start after an upgrade takes longer: it saves a
   `aharos-…-pre-migration.db` backup by itself, then updates the database. Wait for the sign-in screen.
8. **Check the version**: **RESTORA → About RESTORA** shows `1.0.0-rc.9`.

## Check it works (10 minutes)

- [ ] Sign in as the Owner (password, and Google sign-in if you use it).
- [ ] Yesterday's orders and today's day summary are there.
- [ ] **RESTORA → Printing Status…** shows the TM-T88V ready.
- [ ] Place a test takeaway order: the **KOT prints** on paper and looks right.
- [ ] Bill it and take payment: the **bill prints**; the order closes.
- [ ] Cancel / void the test order the way you normally do (or keep it as a real sale).
- [ ] As the Manager: edit something small, e.g. the outlet's phone number, and save. It must save
      (this exercises the zod 4 change).
- [ ] **RESTORA → Back Up Now** works on the new version.

If everything is ticked, you are done. Keep the USB copy for a week.

## Roll back to the previous version (only if something is wrong)

The old version refuses to open a database that the new version has updated, so rolling back means
**putting back the backup from before the upgrade**. Orders entered on rc.9 after the upgrade are not in
that backup: write them down (or print their bills) before rolling back.

1. Close RESTORA completely (Install step 5).
2. Open the data folder: press **Win + R**, type `%APPDATA%\Aharos`, Enter.
3. In `data\`, rename `aharos.db` to `aharos.db.rc9-failed`. If files named `aharos.db-wal` or
   `aharos.db-shm` are there, rename them the same way (`aharos.db-wal.rc9-failed`, …).
4. In `backups\`, find the newest file ending in **`-pre-migration.db`** (written in Install step 7).
   Copy it into `data\` and rename the copy to `aharos.db`.
   (If there is no pre-migration file, use the `-manual.db` from Install step 3 / the USB drive.)
5. Run the **previous** installer from the USB drive (the one from "Before you go", step 2).
6. Start RESTORA. **About RESTORA** shows the old version; check yesterday's orders are there and a KOT prints.
7. Tell the developer which check failed, and send the `logs\` folder
   (**RESTORA → Open Logs Folder**) and the `aharos.db.rc9-failed` file. Do not delete them.

## After a successful install (developer)

- Put rc.9 on the site's download page (separate small site deploy).
- Record the install date and result in this file.
