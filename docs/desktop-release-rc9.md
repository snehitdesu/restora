# RESTORA Desktop 1.0.0-rc.9: install and rollback at the counter PC

Built 2026-12-04 from `chore/deps-security` @ `7de0b6e` (Electron 44.12.1, zod 4, UI phases 1-8, order charges).
Packaged-app check: 44/44. Google sign-in in the exe: on.

| File | Size | SHA-256 |
|---|---|---|
| `RESTORA-Setup-1.0.0-rc.9.exe` | 140 MB | `27f27e9d43f8b761dc2a86f3fa46aca47ef992a9b79bc7012feee1946df6c274` |
| `RESTORA-Portable-1.0.0-rc.9.exe` | 140 MB | `0d0bca4a79f54680960f16b0890d7f59fddffc6798fbce7d4ce326b40c4f2dab` |

Files are in `deps-security/dist-desktop-rc9/` on the build laptop. Use **Setup**, not Portable, at the counter.

Time needed: about 30 minutes. Do it when the restaurant is closed or quiet: the counter cannot bill
while RESTORA is being replaced.

## Before you go (on the laptop)

1. Copy `RESTORA-Setup-1.0.0-rc.9.exe` to a USB drive (or Google Drive).
2. Also put the **current** installer on the same drive, for rollback: download it from
   `https://restora-app.antideploy.app/download` (it offers rc.8). If the counter PC runs an older
   build than rc.8, take that build's installer instead (step 1 below shows the version).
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
