# RESTORA — rollback runbook (desktop pilot, RC.1 → RC.5)

Status: **DRAFT (Phase 5A, prepare only). Not rehearsed.** It becomes usable only after the Phase 3 VM rehearsal has
run every step below on a disposable copy, and the results are recorded in `windows-install-upgrade-report.md`.
Nothing here authorises an upgrade on the restaurant computer (that is Checkpoint D).

## 1. Facts this runbook relies on (from source, 2026-10-28)

| Fact | Where |
|---|---|
| The restaurant runs **RC.1, installed for all users** in `C:\Program Files\Aharos` (registry `HKLM`), data in `%APPDATA%\Aharos` | Phase 3 report §1.3 |
| The RC.5 installer is assisted NSIS (`oneClick: false`, `perMachine: false`): it **offers** per-user or all-users. To replace RC.1 in place, **"Anyone who uses this computer (all users)" must be chosen**. A per-user install would leave RC.1 in place as a second copy pointing at the same data | `electron-builder.yml`; to be confirmed in the VM (P1) |
| Uninstalling never deletes the data folder | `deleteAppDataOnUninstall: false` |
| On the first start of RC.5: the migrator refuses an unknown or partly migrated database without touching it; takes a **verified pre-migration backup** into `%APPDATA%\Aharos\backups\`; applies each migration in its own transaction. A failed migration is rolled back and the app refuses to start | `desktop/runtime/upgrade.ts`, `migrator.ts` |
| Pre-migration, pre-restore and manual backups are **never rotated**; only automatic ones are | `desktop/runtime/backup.ts:10` |
| An older version **refuses** a database (or backup) that has migrations it does not know ("made by a newer Aharos version") | `desktop/runtime/dbtool.ts:98` |
| **So reinstalling RC.1 alone does not roll back.** RC.1 must also get the pre-upgrade data back | consequence of the above |
| No auto-updater (`publish: null`); nothing changes unless someone runs an installer | `electron-builder.yml` |

## 2. Before the upgrade (mandatory; without these there is no rollback)

1. Restaurant closed; no open orders, or every open order recorded on paper with its table and items.
2. Day close done in RC.1. Print or photograph the day-close summary: sales by payment method, order count, cash
   expected. These are the reference figures for checking after the upgrade or rollback.
3. In RC.1: **Backup now** (manual backup). Note the file name.
4. Close RC.1 completely (tray icon too). Confirm in Task Manager that no `Aharos.exe` is running.
5. Copy the **whole** `%APPDATA%\Aharos` folder to a USB drive as `Aharos-before-RC5-<date>`. Record the SHA-256 of
   `data\aharos.db` (and `-wal` if present) on paper.
6. Keep the verified RC.1 installer on the USB drive: `RESTORA-Setup-1.0.0-rc.1.exe`, SHA-256 `3728ec25…e741f1`
   (full value in the Phase 3 report). Check its hash before use.
7. Record the RC.5 installer's SHA-256, and check it against the release record before running it.

## 3. Rollback triggers (any one: decide within 15 minutes, owner or named manager)

- RC.5 does not start, or shows an upgrade / migration error.
- After the upgrade, the figures from §2 step 2 do not match what RC.5 shows for that day.
- Missing or changed menu items, prices, GST rates, tables, staff logins or open orders.
- Cannot take a counter payment, refund, or print a bill / KOT, and no workaround within 15 minutes.
- Any money figure that the cashier and the manager cannot explain.

## 4. Rollback A: the upgrade failed at first start (no business done on RC.5)

RC.5 refused to start, or the upgrade error dialog appeared. The failed migration was rolled back, but earlier
migrations in the same run may have been applied, so treat the database as changed.

1. Close RC.5. Copy the current `%APPDATA%\Aharos` to the USB drive as `Aharos-failed-RC5-<date>`, for diagnosis.
   Do not delete it.
2. Uninstall RC.5 (Settings → Apps). The data folder stays.
3. Install RC.1 from the verified installer, choosing **all users** (as it was).
4. Restore the data. With the app closed, replace `%APPDATA%\Aharos\data\` with the `data\` folder from
   `Aharos-before-RC5-<date>`, and `config.json` likewise. Check the SHA-256 of `data\aharos.db` against the value
   written down in §2 step 5.
5. Start RC.1 and check against §2 step 2: day totals, order count, menu, prices, tables, staff logins.
6. Record the outcome (§7) and send `Aharos-failed-RC5-<date>` and `logs\main.log` to engineering.

## 5. Rollback B: RC.5 ran and took business, then a trigger fired

Everything A does, **plus** the business done on RC.5 since the upgrade:
1. Before anything else, in RC.5: export or print every order, payment and refund since the upgrade (day report,
   order list), then **Backup now**. Copy the whole data folder to USB as `Aharos-RC5-used-<date>`.
2. Follow §4 steps 2–5. The restored RC.1 database **does not contain** the RC.5-period business.
3. Re-enter the RC.5-period orders and payments in RC.1 from the printout, marked in the notes as "re-entered after
   rollback". The manager checks the re-entered totals against the printout, payment method by payment method.
4. Cash in the drawer is counted against the combined figure.

Rollback B is error-prone. It is the reason the pilot starts on a quiet day, with the upgrade done before opening and
the go/no-go check (rollout plan §4) done before the first guest.

## 6. What does NOT work, and must not be attempted

- Reinstalling RC.1 over RC.5 **without** restoring the data. RC.1 refuses the newer database and will not start.
- Restoring a backup **made by RC.5** into RC.1 through the app. It is refused for the same reason. Use the pre-upgrade
  folder copy (or RC.5's *pre-migration* backup file, which holds RC.1-era data, only if the USB copy is unusable,
  and only after checking that its manifest says `reason: pre-migration`).
- Editing the database by hand, or deleting the migration history.
- Copying data between two RESTORA installs that are open at the same time.

## 7. Rollback record (fill in)

| Field | Value |
|---|---|
| Date / time started – finished | |
| Trigger (§3) | |
| Rollback A or B | |
| RC.1 installer SHA-256 checked | |
| `aharos.db` SHA-256 after restore = §2 step 5 | |
| Day totals / order count match §2 step 2 | |
| RC.5-period orders re-entered (B only): count, total | |
| Folders kept for engineering | |
| Decided by / performed by / checked by | |

## 8. Rehearsal status (Phase 3 VM)

| Step | Status |
|---|---|
| RC.1 all-users install, then RC.5 over it with "all users", in place | NOT RUN |
| Per-user RC.5 over all-users RC.1: what actually happens (two copies?) | NOT RUN, must be documented before the pilot |
| Rollback A end to end | NOT RUN |
| Rollback B end to end, including re-entry | NOT RUN |
| §6 refusals behave as stated | NOT RUN (source-level only) |
