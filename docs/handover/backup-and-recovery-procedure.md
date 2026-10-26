# Backups and recovery at Coders' Cafe (RESTORA Desktop 1.0.0-rc.4)

For the owner and managers. No technical knowledge needed. Keep a printed copy near the counter PC.

## What RESTORA does by itself

- **Every 4 hours while RESTORA is open**, and **when RESTORA is closed**, it copies the restaurant's data into a
  backup and **checks the copy** before keeping it. A copy that fails the check is thrown away and reported, never kept.
- After the PC wakes from sleep, or when RESTORA starts after being closed, it takes the missed backup within a
  minute (one backup, not one for every missed hour).
- If a backup fails, it tries again after 15 minutes, and Owners and Managers see a **red banner** at the top of every
  back-office page until a backup works again. Cashiers and kitchen staff do not see it.
- It keeps the last 12 automatic backups plus one per day for 30 days. Backups you make by hand, and the backups taken
  before an upgrade or a restore, are never deleted automatically.
- With a **backup drive** set up, every backup is also copied to that drive and checked there.

Backups are in `%APPDATA%\Aharos\backups` (RESTORA menu → **Open Backups Folder**).

## Daily (manager, 1 minute)

1. Back office → **Settings → Backups**. "This computer" says **Backed up**, with today's time.
2. "Backup drive" says **Copied** with a date in the last 7 days, or plug the drive in (weekly routine below).
3. A red or yellow banner at the top of the page? Follow the "What to do" line on the Backups screen.

## Weekly (owner, 5 minutes): the off-PC copy

A backup on the same computer does **not** survive a dead disk, theft, fire or a Windows reinstall. Once a week:

1. Plug in the backup USB drive (or external disk).
2. RESTORA menu → **Back Up Now**. The message says "Copied and verified on: E:\…". If it says the copy **FAILED**,
   check the drive is plugged in and try again.
3. **Unplug the drive and take it home** (or lock it away from the PC).

First time only: RESTORA menu → **Backup Settings (Owner)** → **Choose Backup Drive Folder…**, sign in as the Owner,
confirm your password, and pick a folder on the USB drive (e.g. `E:\RESTORA backups`). Use a drive that is only for
this. Two drives swapped weekly (one at home) is better still.

Why unplug it: a drive left plugged in all the time can be damaged by the same power surge, virus or ransomware that
damages the PC, and is stolen with it. RESTORA shows a yellow "no recent copy on the backup drive" banner after
7 days without a copy: that is the reminder, not an error.

## Keeping backups private

A backup contains the whole restaurant: customers' names and phone numbers, sales, staff accounts (passwords are
stored scrambled, not readable). Treat the USB drive like the cash box:

- Use a drive with **BitLocker To Go** (Windows: right-click the drive → Turn on BitLocker; Windows 10/11 Pro).
  Write the BitLocker password in the owner's safe, not on the drive.
- Only the Owner can choose the backup drive (password confirmation), so staff cannot redirect backups to their own
  USB stick.
- Never e-mail a backup or upload it to a shared or personal cloud folder without the owner's decision.

What a restore needs: **only the backup file and the Owner's password.** Staff passwords keep working. Saved
integration keys (none are used by the desktop edition at launch) would have to be re-entered on a new PC.

## When something goes wrong

| What you see | What to do |
|---|---|
| Red banner "Backups need attention" / "The last backup failed" | RESTORA menu → **Back Up Now**. If it fails again: check the C: drive has free space (Windows → Settings → System → Storage). Then call support with RESTORA menu → Open Logs Folder |
| Red banner "Automatic backups have stopped" | Back Up Now, then close and reopen RESTORA |
| Yellow banner "The backup drive needs attention" | Plug in the backup drive, Back Up Now |
| "Status unknown" | Back Up Now. If it keeps saying unknown, call support |
| The PC will not start, or the disk died | Do **not** reinstall over anything. Follow "Recovering on another PC" |

## Restoring a backup on this PC (Owner only)

Use this only when today's data is wrong (for example a mistake that cannot be undone in RESTORA) and the owner has
decided to go back to an earlier time. **Everything after the backup's time is replaced.**

1. Sign in as the Owner. RESTORA menu → **Restore from Backup…** → confirm your password.
2. Choose the backup (the file name holds the date and time, e.g. `aharos-20261026-150000-auto.db`).
3. Read the confirmation, press **Restore**. RESTORA first saves today's data as a "pre-restore" backup, so the
   restore itself can be undone by restoring that file the same way.
4. Everyone signs in again. Check the last orders you expect are there.

## Recovering on another PC (disaster)

1. Install the same RESTORA version (or newer) on the replacement PC. On first start RESTORA asks to set up a
   restaurant: complete it with a **temporary** name and a temporary owner account (do not tick the starter menu).
   Restoring needs a signed-in Owner, and the restore replaces everything, including this temporary restaurant.
2. Sign in as that temporary owner. Plug in the backup drive.
3. RESTORA menu → **Restore from Backup…** → confirm the temporary owner's password → choose the newest file on the
   backup drive.
4. Sign in with the restaurant's real Owner account. Set up the printer again (Settings → Printers: the printer
   settings are restored, but the Windows printer driver must be installed on the new PC).
5. Choose the backup drive folder again (it is a setting of the old PC).

This procedure is rehearsed automatically (`tests/qa/restaurant-day.test.ts`: a full day restored into an empty
"new PC" folder, every table identical, staff password still valid, totals reconciled). **It has not been rehearsed
by café staff on real hardware yet: do it once, on a spare PC or the clean test machine, before launch.**
