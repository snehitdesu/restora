# RESTORA Desktop: crash, disk-full and mode runbook (V6)

Fills the two gaps named in `RESTORA_V6_FINAL_ENGINEERING_HANDOVER.md` §7 (desktop crash, disk exhaustion) and adds
the Cloud Mode cases. Every step below describes behaviour that exists in the code (file named); nothing here has been
rehearsed on a clean Windows machine yet (release gate 6).

## 1. The screen goes blank or "RESTORA's screen keeps stopping"

What RESTORA does (`desktop/main/main.ts`, `render-process-gone`): a page process that dies (out of memory, GPU
fault) is reloaded automatically, up to 3 times in 5 minutes; after that it shows "RESTORA's screen keeps stopping".
Orders and payments already saved are in the local server's database, not in the screen.

1. Close RESTORA and open it again.
2. If it happens again, restart the computer.
3. Still failing: send `Logs` (RESTORA menu → Open Logs Folder) to support; note the time.

## 2. "RESTORA stopped working" (the engine)

What RESTORA does (`desktop/main/processes.ts`): the local server is restarted automatically after a crash; more than
3 crashes in a minute stops it and shows the data folder and the logs folder. Data is not touched.

1. Note the time; quit RESTORA; restart the computer; open RESTORA.
2. If it stops again: do **not** delete or move anything in the data folder. Send the logs to support.
3. Last resort (support guided): restore the latest verified backup (RESTORA menu → Restore from Backup…, Owner
   password), which keeps the current database aside as a copy (`desktop/runtime/restore.ts`).

## 3. The disk is full

Signals: "The last backup failed… check that the C: drive has free space" on the backup status
(`server/ops/backupHealth.ts`); a backup copy whose manifest could not be written is removed so it is never mistaken
for a good backup (`desktop/runtime/backup.ts`). SQLite refuses writes when the disk is full: the order or payment
that could not be saved shows an error and is **not** recorded as saved.

1. Free space on the C: drive (Windows Settings → System → Storage). Do not delete anything inside RESTORA's data
   folder (`%APPDATA%\Aharos`), including its backups.
2. RESTORA menu → Back Up Now. It must say the backup succeeded.
3. Re-enter any order that showed an error while the disk was full (it was not saved).
4. If the backups folder itself is large: choose a backup drive (RESTORA menu → Backup Settings) so verified copies
   also go there; RESTORA rotates its own backups.

## 4. Cloud Mode (V6 increment 16)

| Situation | What RESTORA does | What to do |
|---|---|---|
| Internet down | Shows "No connection to RESTORA cloud" (`offline.html`) and retries on its own (5 s … every 60 s). Nothing is stored or queued on the computer | Fix the connection. Orders already sent are on the server. Do not switch to local mode to "keep selling": that is a different restaurant |
| Wrong or invalid cloud address | Refuses to start with "restaurant mode is not set up correctly" and offers to choose the mode again | Enter the address you use in a browser (https://…) |
| Switching mode | RESTORA menu → Restaurant Mode…; asks for confirmation; restarts; moves and merges nothing | A local restaurant on the computer stays untouched and can be switched back to |

## 5. Escalation record (fill in)

| Time | Computer | What was seen | What was done | Outcome | Who |
|---|---|---|---|---|---|
