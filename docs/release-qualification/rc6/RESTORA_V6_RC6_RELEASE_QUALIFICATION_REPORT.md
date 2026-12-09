# RESTORA V6 RC.6 — Release Qualification Report

| | |
|---|---|
| Product | RESTORA (desktop executable name `Aharos`) |
| Version | V6 RC.6, release version `1.0.0-rc.6` |
| Platform | Windows 11 x64 |
| Artifacts | `RESTORA-Portable-1.0.0-rc.6.exe`, `RESTORA-Setup-1.0.0-rc.6.exe` |
| Source revision | Branch `deploy/v6-render`, HEAD `4e181ea` (2026-11-17 22:41 IST). Build provenance is inferred, not proven (§5.3) |
| Report date | 2026-11-18 |
| Report type | Evidence audit and qualification assessment. No tests were executed for this report (§3.3) |
| **Final decision** | **QUALIFIED FOR INTERNAL TESTING — NOT READY FOR PRODUCTION** |

Companion documents in this folder:

- `RESTORA_V6_RC6_TEST_MATRIX.md`: the full test matrix (38 rows).
- `RESTORA_V6_RC6_OUTSTANDING_ITEMS.md`: the outstanding items register.

---

# 1. Executive Summary

RESTORA V6 RC.6 was qualified by manual testing on 2026-11-17/18:

- **Portable build:** tested on the development host against an isolated, synthetic data directory (`C:\RESTORA-RC6-TEST\data`).
- **Installer:** tested by the tester on a second Windows machine.

This report audits that work against the repository, the release artifacts and the application logs left by the portable run.

**What the evidence supports**

- **The portable application's core lifecycle works.** The application log independently corroborates every step:
  - first run in Local mode, with all 51 SQLite migrations in WAL mode;
  - Owner setup and the 149-item menu import with tables T01–T10;
  - five restarts with session persistence and four graceful shutdowns;
  - two verified automatic backups;
  - an Owner-authorized restore with a verified pre-restore backup;
  - restart after the restore;
  - recovery from a forced termination.
- **The backup checksum matches.** The SHA-256 recorded in the original backup's manifest equals the expected value.
- **The artifact metadata matches.** The installer is 138,720,983 bytes and **NotSigned**, as previously reported. Both executables carry version `1.0.0-rc.6`.

**What the evidence does not support**

- **The installer qualification on the second machine is tester-reported only.** No installer logs, screenshots or system evidence are available to this audit. All eight installer rows are recorded as PASS (tester-reported) or PARTIAL and must be read with that limitation.
- **POS and KDS workflows leave no trace in the logs.** They rest on the tester's report alone.
- **No automated results exist for the build commit.** No unit, desktop E2E or packaged-verification (`desktop:verify`) results are recorded for `4e181ea`. The commit itself states "results not yet recorded".

**Defects and blockers**

1. **DEF-01 (Major, open, root cause unknown).** During the first portable session the bundled server logged **100 `MODULE_NOT_FOUND` errors**. They cover **50 back-office routes**: inventory, procurement, finance, staff, analytics, settings and setup. The modules exist in the package and in the extraction directory, and the errors did not recur in the five later sessions. The cause has not been determined.
2. **DEF-02 (Release blocker for production).** Both executables are **not Authenticode-signed**.
3. **Upgrade and downgrade are NOT TESTED.** This covers RC.5 → RC.6 upgrade and the downgrade refusal on the packaged artifacts. Existing RC.5 installations make the upgrade path production-critical.

**Result counts**

| | PASS | PARTIAL | FAIL | BLOCKED | NOT TESTED | Total |
|---|---|---|---|---|---|---|
| 30 required test categories | 25 | 2 | 1 | 0 | 2 | 30 |
| Supplementary checks (T-31..T-38) | 3 | 0 | 1 | 0 | 4 | 8 |
| **All rows** | **28** | **2** | **2** | **0** | **6** | **38** |

Of the 28 PASS rows:

- 1 was verified directly by this audit (artifact identity, T-31).
- 19 are manual tests corroborated by application logs, manifests or files.
- 8 rest on the tester's report alone.

**Decision: QUALIFIED FOR INTERNAL TESTING. NOT READY FOR PRODUCTION.** RC.6 should not yet be distributed as a release candidate to restaurants. The gating items are DEF-01, the untested upgrade path, the missing automated evidence and the installer evidence gap. §17 lists the conditions for promotion.

# 2. Release Information

| Item | Value | Source |
|---|---|---|
| Product name | RESTORA | `builder-effective-config.yaml` (`productName`) |
| Executable / app ID | `Aharos.exe` / `com.aharos.desktop` | `builder-effective-config.yaml` |
| Version | `1.0.0-rc.6` | `package.json`; PE `FileVersion`/`ProductVersion` of both artifacts |
| Runtime | Electron 44.5.1, bundled Next.js 15.5.28 server, SQLite (Prisma) | `main.log`, `server.log` |
| Branch / HEAD | `deploy/v6-render` / `4e181ea` "fix(desktop): harden RC.6 first-run mode selection and recovery" | `git log` |
| Update mechanism | None (`publish: null`); updates are made by running a newer installer | `builder-effective-config.yaml` |
| Previous release | RC.5 (`docs/desktop-release-rc5.md`) | repository |

# 3. Scope of Qualification

## 3.1 In scope

- Portable executable: launch, first run, setup, data initialization, core workflows, session, restart, shutdown, crash recovery, backup/restore, database integrity.
- Windows installer: installation, first launch, relaunch, Windows restart persistence, backup/restore, uninstallation (tester-reported).
- Artifact identity, signing state and build provenance.
- Repository audit of the implementation and the automated tests that cover these areas.

## 3.2 Out of scope

- The hosted/cloud web deployment.
- Production infrastructure.
- Physical printer hardware.
- macOS builds.
- Feature-level functional acceptance beyond the workflows listed above.

## 3.3 Audit method and constraints

This report was prepared by inspection only. No application code, database, artifact, Git history or configuration was modified, and nothing was built, deployed or pushed. Specifically:

- **Executables:** read for size, PE version resources, SHA-256 and Authenticode status.
- **RC.6 test directory:** only logs (`main.log`, `server.log`, `startup.jsonl`), JSON metadata (`backup-status.json`, backup manifests) and `config.json` were read. The secret value was not reproduced.
- **Database files:** were **not** opened or hashed. Integrity and foreign-key results are therefore taken from the tester and from the application's own manifests.
- **Process listing:** was read-only.
- **Protected areas:** the RC.5 checkout, the protected host data (`%APPDATA%\Aharos`), other worktrees and production were not accessed.
- **Running instance:** at audit time (2026-11-18 ~02:00 IST) the post-crash RC.6 portable instance was still running (launcher PID 19936, started 00:39:05 IST). It was left untouched.

## 3.4 Evidence grades used in this report

| Grade | Meaning |
|---|---|
| **A** | Verified directly by this audit (file metadata, hashes, signatures, configuration, source). |
| **M-L** | Manual test executed by the tester and **corroborated** by application logs, manifests or files inspected in this audit. |
| **M-R** | Manual test **reported by the tester only**; no independent evidence was available to this audit. |
| **—** | No execution evidence. |

# 4. Test Environment

| Environment | Details | Evidence |
|---|---|---|
| Portable test host | Windows 11 Home Single Language, build 10.0.26220, x64. This is the development host; the user's protected data was not used | OS query; `main.log` reports `win32-x64` |
| Portable data isolation | User-data, database, backups and logs in `C:\RESTORA-RC6-TEST\data`; backup directory confirmed in `backup-status.json` | Directory listing; `backup-status.json` |
| Portable extraction | `%LOCALAPPDATA%\Temp\3MF9xE2YXgJqGlkJsEEBmKGFi23` (fixed name, reused across launches) | `server.log` stack traces; process paths |
| Application mode | Local (`config.json` → `mode: "local"`); loopback server on port 37310 | `config.json`, `server.log` |
| Test data | Synthetic only: Owner `owner@rc6test.local`, bundled Coders' Cafe starter menu (149 items), tables T01–T10 | `main.log` |
| Installer test machine | "Second Windows machine". Hardware, OS build and user account type were **not reported** | Tester report only |
| Execution window (portable) | 2026-11-17 22:57 IST → 2026-11-18 00:40 IST (logs in UTC: 17:27 → 19:10) | `main.log` |

# 5. Build and Artifact Information

## 5.1 Artifacts (verified, grade A)

| Artifact | Size (bytes) | SHA-256 | Authenticode | Version (PE) | Timestamp |
|---|---|---|---|---|---|
| `RESTORA-Setup-1.0.0-rc.6.exe` | 138,720,983 | `3af9873a8081fb741672d17f7fc59224e428876ef73a7dd54a770cc26bc81122` | **NotSigned** | 1.0.0-rc.6 | 2026-11-17 22:44:44 IST |
| `RESTORA-Portable-1.0.0-rc.6.exe` | 138,508,388 | `ec805b9150ed5a2c67d373ed82dede61f5f588c1a8c09e612a5abf7a17005c88` | **NotSigned** | 1.0.0-rc.6 | 2026-11-17 22:44:56 IST |
| `RESTORA-Setup-1.0.0-rc.6.exe.blockmap` | 145,808 | — | — | — | 2026-11-17 22:44:52 IST |

Location: `dist-desktop/` in the `restora-v6-render` worktree. The folder is git-ignored, so these files exist only on the build host.

The installer size matches the previously reported 138,720,983 bytes, and its NotSigned status is confirmed.

The installer copied to the second machine was not hash-checked on arrival, as far as the evidence shows. Equality with the file above is therefore assumed, not proven.

## 5.2 Packaging configuration (from `dist-desktop/builder-effective-config.yaml`)

**Targets**

| Setting | Value |
|---|---|
| Targets | NSIS and portable, both x64 |
| NSIS mode | Assisted (`oneClick: false`), per-user (`perMachine: false`) |
| Installation directory | User may change it |
| Shortcuts | Desktop shortcut always; Start-menu shortcut |
| Uninstall data | `deleteAppDataOnUninstall: false` |

**Electron fuses**

| Fuse | Setting |
|---|---|
| `runAsNode` | false |
| `enableNodeOptionsEnvironmentVariable` | false |
| `enableNodeCliInspectArguments` | false |
| `enableCookieEncryption` | true |
| `onlyLoadAppFromAsar` | true |
| `enableEmbeddedAsarIntegrityValidation` | true |

The `asar` setting is enabled. An `afterPack` hook runs `desktop/scripts/after-pack.cjs`.

These fuse values are configured. They were **not** verified in the shipped executables, because `desktop:verify` has no recorded run for RC.6 (T-37).

## 5.3 Build provenance (inferred)

| Item | Time (IST, 2026-11-17) |
|---|---|
| Desktop source last modified (`desktop/main/main.ts`, `cloudMode.ts`) | 21:46:20 |
| Compiled main process `build/desktop/app/main.js` | 22:17:01 |
| `app.asar` in `win-unpacked` | 22:17:22 |
| Commit `4e181ea` | 22:41:00 |
| electron-builder run (`builder-effective-config.yaml`) | 22:43:21 |
| Setup / Portable written | 22:44:44 / 22:44:56 |

The compiled `main.js` contains the RC.6 fix string `Mode choice closed before completion`, which was introduced in `4e181ea`.

The artifacts are therefore **consistent with** HEAD `4e181ea` for the desktop main process. No build manifest ties the artifacts to an exact source tree, so this is an inference, not proof.

There is also no `docs/desktop-release-rc6.md` or SHA256SUMS manifest. RC.3, RC.4 and RC.5 each had a release record (OBS-05).

# 6. Portable Application Qualification

Every row in this section is a **manual test executed by the tester**. The grade states whether the logs corroborate it.

Application log timeline (`C:\RESTORA-RC6-TEST\data\logs\main.log`, UTC; IST = UTC + 5:30):

| Session | Start (UTC) | Key events | End |
|---|---|---|---|
| S1 (first run) | 17:27:38 | 17:31:23 mode **local**; 17:31:26 **51 migrations** applied; DB ready `journal=wal, initialized=false`; 17:32:46 setup completed for `owner@rc6test.local`; menu imported **149 items**, tables **T01–T10**; 10 recovery codes issued (count only, codes not logged); 17:33:32 server ready on loopback; 17:34:02 automatic backup `aharos-20261117-230402-auto.db` **verified** | 17:44:45 graceful |
| S2 | 17:53:50 | DB ready `initialized=true`; 18:41:36 **restore by owner@rc6test.local**, pre-restore backup `aharos-20261118-001135-pre-restore.db`, restoring `aharos-20261117-230402-auto.db`; 18:41:36 WARN `Print agent: fetch failed`; 18:41:37 **Restore completed** | 18:45:04 graceful, then closing backup `aharos-20261118-001504-auto.db` verified |
| S3 | 18:46:29 | Post-restore restart; first page loaded | 18:55:52 graceful |
| S4 | 18:58:32 | Restart | 19:01:03 graceful |
| S5 | 19:06:08 | Started; **no "Shutting down" entry** before the next start (forced termination) | Forced |
| S6 | 19:09:55 | Relaunch after the forced termination: DB ready, server ready, backups scheduled, first page loaded | Still running at audit time |

| ID | Test | Result | Grade | Evidence / notes |
|---|---|---|---|---|
| T-01 | Portable launch | PASS | M-L | Six `Aharos 1.0.0-rc.6 starting (packaged=true, electron=44.5.1, win32-x64)` entries; `startup.jsonl` shows six launches. The running process path is `dist-desktop\RESTORA-Portable-1.0.0-rc.6.exe` |
| T-02 | First-run mode selection | **PARTIAL** | M-L | Local choice verified (`Restaurant mode set to local at first run`; `config.json` mode `local`). The Cloud choice, close-before-choosing and kill-on-mode-page paths were **not executed against the RC.6 artifact**. `desktop/e2e/mode-choice.spec.ts` covers them, but no result is recorded |
| T-03 | Owner setup | PASS | M-L | `First-run setup completed for owner@rc6test.local`; `Owner recovery codes issued: 10` |
| T-04 | Restaurant initialization | PASS | M-L | The setup wizard completed and the server reached ready. The restart in S2 reports `initialized=true` |
| T-05 | Menu import | PASS | M-L | `Coders' Cafe menu imported: 149 items`. The tester saw 149 items across three pages after the restore |
| T-06 | Table initialization | PASS | M-L | `tables T01 … T10` in the log; the tester confirmed them present after the restore |
| T-07 | Dashboard | PASS | M-L | `firstPageLoaded` timing in all six sessions. The tester saw the dashboard load; the advisory banners are covered in §13 |
| T-08 | POS | PASS | **M-R** | Tester-reported. `server.log` records only slow requests; no order or KOT trace exists, and the print spool is empty |
| T-09 | KDS | PASS | **M-R** | Tester-reported; no log trace |
| T-10 | Session persistence | PASS | M-L | In S3, S4, S5 and S6 an authenticated `GET /api/system/backup-status` (with a user ID) appears 2–4 s after start with no `POST /api/auth/login`, so the session survived the restart. A new sign-in at 18:43 followed the restore, which is consistent with the restored database predating that session |
| T-11 | Normal shutdown | PASS | M-L | Four `Shutting down` entries (S1–S4). In S2 the closing backup ran after shutdown. "No remaining RESTORA/Aharos processes" is tester-reported (M-R); at audit time the processes present belong to S6 only |
| T-12 | Restart | PASS | M-L | Five restarts with `initialized=true`. Migration check took 2.2–4.1 s; first page loaded 18.2–24.8 s after launch |

Performance observation (OBS-01): warm starts take 18–25 s to the first page, with server ready at 12.9–17.6 s. `GET /api/system/backup-status` was logged as slow at 1.6–2.9 s on every start, and sign-in at 0.56–0.60 s. These are not failures, but they are worth tracking.

# 7. Database Qualification

| ID | Test | Result | Grade | Evidence / notes |
|---|---|---|---|---|
| T-32 | Migration execution | PASS | M-L | `Applied migrations:` lists **51** migrations, from `20260927162438_init` to `20261116100000_auth06_password_scheme_marker`. That equals the 51 directories in `prisma/migrations` and the list in each backup manifest |
| T-33 | WAL journal configuration | PASS | M-L | `Database ready (journal=wal …)` on every start; `aharos.db-wal` / `-shm` present. Implemented in `desktop/runtime/upgrade.ts` (`PRAGMA journal_mode = WAL`) |
| T-13 | Database integrity | PASS | M-L | Tester ran `PRAGMA integrity_check` on the live database, the pre-restore backup and the original automatic backup: all `ok`. Independently, the application's own manifests record `"integrity": "ok"` for both backups (`verifyDatabaseFile`, `desktop/runtime/backup.ts:66`). The live-database check is tester-reported |
| T-14 | Foreign-key integrity | PASS | **M-R** | Tester ran `PRAGMA foreign_key_check` on the same three files: 0 violations. Not independently verifiable here. By design the migrator refuses to commit a migration with FK violations (`desktop/runtime/migrator.ts:154`), and the first-run migration committed |

Database integrity results (tester-executed):

| Database | Integrity | FK violations | Independent corroboration |
|---|---|---|---|
| Live database (`data\aharos.db`) | ok | 0 | None (database not opened by this audit) |
| Pre-restore backup `aharos-20261118-001135-pre-restore.db` | ok | 0 | Manifest `integrity: ok` |
| Original automatic backup `aharos-20261117-230402-auto.db` | ok | 0 | Manifest `integrity: ok` |

Recovery after unexpected termination is covered in §9 (T-21). Data preservation after restore is covered in §8 (T-20).

# 8. Backup and Restore Qualification

Implementation reviewed:

- `desktop/runtime/backup.ts`: verified backup, integrity check, SHA-256 manifest and rotation of automatic backups only.
- `desktop/runtime/restore.ts`: `swapInDatabase`, which verifies the copy, migrates it and rolls back to the pre-restore copy on failure.
- `desktop/main/main.ts:805–870`: `authorizeOwner` with scope `backup.restore`, then `restoreFromBackup` and `restoreLocked`. Writes are stopped before the pre-restore backup is taken.
- `desktop/main/backupSchedule.ts`: the 4-hour schedule.

| ID | Test | Result | Grade | Evidence / notes |
|---|---|---|---|---|
| T-15 | Automatic backup | PASS | M-L | `Automatic backup aharos-20261117-230402-auto.db verified` (S1) and `aharos-20261118-001504-auto.db verified` (closing backup, S2). `backup-status.json`: interval 4 h, last success 18:45:05Z. A manifest exists for each backup |
| T-16 | Backup checksum | PASS | M-L | The manifest SHA-256 of `aharos-20261117-230402-auto.db` is `bd8d727da05706c8b8c5828f7f5d837b79689da16aa06a593bcc8b8643789146`, **identical to the expected value**. Restore accepts a file only after `verifyBackupFile` recomputes SHA-256 against the manifest (`backup.ts:267`, `main.ts:843`), and that restore completed. This audit did not recompute the hash itself (database files were not accessed) |
| T-17 | Owner authentication (restore) | PASS | M-L | `Restore by owner@rc6test.local`. Code path: Owner session plus password confirmation (`/api/system/restore-authorization`, scope `backup.restore`). The negative path (a non-Owner is refused) was **not executed manually**; it is unit-tested by `tests/desktop/shell-policy.test.ts`, with no result recorded for `4e181ea` |
| T-19 | Pre-restore backup | PASS | M-L | File `aharos-20261118-001135-pre-restore.db` (4,005,888 bytes) with manifest: reason `pre-restore`, `appVersion 1.0.0-rc.6`, 51 migrations, `integrity: ok`, SHA-256 `76c63c12…59af2a`. It was created at 18:41:35.943Z, before the restore began |
| T-18 | Restore execution | PASS | M-L | `Restore completed` 18:41:37.711Z. The bundled server restarted in-process (`server started`, pid 18892, 18:41:37.553Z) |
| T-20 | Post-restore restart and data | PASS | M-L | Graceful shutdown 18:45:04, then a full application restart 18:46:29 (S3) and first page loaded. Data was inspected by the tester: 149 menu items across three pages, tables T01–T10, dashboard loads. The restored backup predates any POS activity, so preservation of transactional data through a restore was not demonstrated (see OI-13) |

The brief listed the log sequence "restore → application shut down → restart". The logs show the restore completing at 18:41:37 and the shutdown at 18:45:04. The 3.5-minute gap is a manual close, not an automatic shutdown triggered by the restore.

# 9. Hard-Crash Recovery

| ID | Test | Result | Grade | Evidence / notes |
|---|---|---|---|---|
| T-21 | Hard-crash recovery (forced termination of the RC.6 process tree, then relaunch) | PASS | M-L | Manual test. S5 started at 19:06:08Z, and **no `Shutting down` entry** precedes the next start at 19:09:55Z, which is consistent with forced termination. The no-shutdown relaunch (S6) logged, in order: `Database ready (journal=wal, initialized=true)`, then `server ready on loopback in 13685 ms`, then `Automatic backups every 4 h`, then `firstPageLoaded 19711 ms`. `server.log` shows a fresh server start (pid 22724), which is still alive at audit time |

The following details are tester-reported and could not be verified, because the processes no longer exist:

- **Process identification:** portable launcher PID 25320 and main Aharos PID 1760.
- **Process ancestry:** the child processes belonged to that launcher.
- **Isolation:** their user-data directory pointed to the isolated RC.6 test directory.

S5's server PID (25168 in `server.log`) does not appear in the current process list, which is consistent with the tree having been terminated.

Not covered by this test:

- **Termination during a write or a migration:** the termination happened during idle operation.
- **Termination during first run on the mode page:** that case is covered only by `desktop/e2e/mode-choice.spec.ts`, which has no recorded result.

# 10. Windows Installer Qualification

All installer results are **manual tests reported by the tester** on a second Windows machine (grade **M-R**). This audit had no access to that machine:

- No installer log, screenshot, Windows Event Viewer entry or file listing is available.
- There is no record that the copied installer's SHA-256 was checked on that machine.
- The machine's Windows edition and build, the account type and the installation path were not reported.

| ID | Test | Result | Grade | Evidence / notes |
|---|---|---|---|---|
| T-22 | Second-machine installation | PASS | M-R | Tester: installation succeeded. SmartScreen behaviour for the unsigned installer was not documented |
| T-23 | Installer first launch and setup | PASS | M-R | Tester: first launch succeeded; initial setup completed; dashboard, POS and KDS loaded |
| T-24 | Installer restart (normal shutdown, desktop-shortcut relaunch, Owner login) | PASS | M-R | Tester: normal shutdown, shortcut relaunch and Owner login succeeded; data persisted |
| T-25 | Windows restart persistence | PASS | M-R | Tester: data and application persisted across a Windows restart |
| T-26 | Installer backup and restoration | PASS | M-R | Tester: backup and restore succeeded. No file names or hashes reported |
| T-27 | Uninstallation | **PARTIAL** | M-R | Tester: uninstallation succeeded. Not reported: whether `%APPDATA%\Aharos` data and backups were kept (configured `deleteAppDataOnUninstall: false`), shortcut and registry cleanup, and reinstall over the retained data (DESKTOP_RELEASE_QUALIFICATION W6) |

The repository's own desktop qualification record (`docs/release/DESKTOP_RELEASE_QUALIFICATION.md`, dated 2026-11-16) still reads "NOT QUALIFIED — no package of this tree exists", and W1–W14 still read NOT RUN. It predates the 2026-11-17 build and was not updated by this audit (OBS-04).

# 11. Security and Reliability Assessment

| Area | Finding | Grade |
|---|---|---|
| Code signing | Both executables are **NotSigned**. Windows SmartScreen will show "unknown publisher"; users cannot verify the publisher, and tampering is detectable only by comparing published hashes | A |
| Loopback-only server | `main.log`: "server ready on loopback"; Next.js binds `http://127.0.0.1:37310`. External reachability (W9) and the Host-header 421 check (W8) were not tested on RC.6 | A (config/log) |
| Electron hardening | Fuses and asar integrity are configured (§5.2), but **not verified on the artifacts** (`desktop:verify` not run, T-37) | A (config only) |
| Secrets at rest | The `config.json` secret is DPAPI-encrypted (`enc: "dpapi"`). The value is not reproduced in this report | A |
| Recovery codes | The log records only the count ("issued: 10"); the codes go to the setup wizard only (`main.ts:223`) | A |
| Restore authorization | Owner session plus password re-confirmation, scoped grant `backup.restore`; the attempt and its outcome are logged | A (code) + M-L |
| Single instance | `app.requestSingleInstanceLock()` (`main.ts:90`) | A (code) |
| Downgrade protection | Designed refusal when the database has unknown migrations (AUTH-06 marker); not executed on packaged builds (T-30) | A (code/docs) |
| Data durability | WAL, verified backups with SHA-256 manifests, pre-restore and pre-migration backups, a closing backup on quit, and transactional migrations with FK checks | A (code) + M-L |
| Crash tolerance | One idle forced-termination test passed (T-21) | M-L |
| Error hygiene | **DEF-01**: 100 `MODULE_NOT_FOUND` server errors in session 1 | A (log) |
| Updates | No auto-updater. Update integrity depends on users obtaining the correct file; no RC.6 checksum manifest is published in the repository | A |

Reliability summary: the data-protection path (backup → verify → restore → restart) is well engineered and was demonstrated end to end on the portable build. Recovery from an idle forced termination was demonstrated once. Reliability under load, during writes, during migration, or across a version upgrade was not demonstrated for RC.6.

# 12. Complete Test Results Matrix

Result key:

- **PASS**: executed and verified.
- **FAIL**: executed and failed.
- **PARTIAL**: some acceptance criteria passed.
- **BLOCKED**: could not run because of a dependency.
- **NOT TESTED**: no execution evidence.

The grade column is defined in §3.4. The standalone version, with acceptance criteria, is `RESTORA_V6_RC6_TEST_MATRIX.md`.

| ID | Category | Test case | Test method | Evidence | Result |
|---|---|---|---|---|---|
| T-01 | Portable | Portable launch | Manual (M-L) | `main.log` ×6 starts; `startup.jsonl` | PASS |
| T-02 | Portable | First-run Local/Cloud mode selection | Manual (M-L) | `main.log` "mode set to local"; `config.json`. Cloud and interrupt paths not run | PARTIAL |
| T-03 | Portable | Owner setup | Manual (M-L) | `main.log` "First-run setup completed…" | PASS |
| T-04 | Portable | Restaurant initialization | Manual (M-L) | `main.log` setup completed, `initialized=true` | PASS |
| T-05 | Portable | Menu import (149 items) | Manual (M-L) | `main.log` "149 items"; tester post-restore view | PASS |
| T-06 | Portable | Table initialization T01–T10 | Manual (M-L) | `main.log` table list; tester view | PASS |
| T-07 | Portable | Dashboard | Manual (M-L) | `firstPageLoaded` ×6; tester view | PASS |
| T-08 | Portable | POS workflow | Manual (M-R) | Tester report only | PASS |
| T-09 | Portable | KDS workflow | Manual (M-R) | Tester report only | PASS |
| T-10 | Portable | Session persistence | Manual (M-L) | `server.log`: authenticated requests after restart without login | PASS |
| T-11 | Portable | Normal shutdown | Manual (M-L) | `main.log` "Shutting down" ×4; process check tester-reported | PASS |
| T-12 | Portable | Restart | Manual (M-L) | `main.log` ×5 restarts, `initialized=true` | PASS |
| T-13 | Database | Database integrity | Manual SQLite check (M-L) | Tester `integrity_check` ok ×3; manifests `integrity: ok` | PASS |
| T-14 | Database | Foreign-key integrity | Manual SQLite check (M-R) | Tester `foreign_key_check` 0 ×3 | PASS |
| T-15 | Backup | Automatic backup | Manual (M-L) | `main.log` "verified" ×2; manifests; `backup-status.json` | PASS |
| T-16 | Backup | Backup checksum (SHA-256) | Manual + app verification (M-L) | Manifest SHA-256 = expected; restore verification path | PASS |
| T-17 | Backup | Owner authentication for restore | Manual (M-L) | `main.log` "Restore by owner@rc6test.local" | PASS |
| T-18 | Backup | Restore | Manual (M-L) | `main.log` "Restore completed" | PASS |
| T-19 | Backup | Pre-restore backup | Manual (M-L) | File and manifest, `integrity: ok` | PASS |
| T-20 | Backup | Post-restore restart and data | Manual (M-L) | `main.log` S3 start; tester data check | PASS |
| T-21 | Recovery | Hard-crash recovery | Manual (M-L) | `main.log` S5 without shutdown → S6 healthy start | PASS |
| T-22 | Installer | Second-machine installation | Manual (M-R) | Tester report only | PASS |
| T-23 | Installer | Installer first launch and setup | Manual (M-R) | Tester report only | PASS |
| T-24 | Installer | Installer restart / shortcut relaunch / login | Manual (M-R) | Tester report only | PASS |
| T-25 | Installer | Windows restart persistence | Manual (M-R) | Tester report only | PASS |
| T-26 | Installer | Installer backup and restoration | Manual (M-R) | Tester report only | PASS |
| T-27 | Installer | Uninstallation (incl. data retention) | Manual (M-R) | Uninstall reported; retention/reinstall not reported | PARTIAL |
| T-28 | Release | Authenticode code signing | Inspection (A) | `Get-AuthenticodeSignature`: NotSigned ×2 | FAIL |
| T-29 | Release | Upgrade RC.5 → RC.6 with data | — | None (W4 NOT RUN) | NOT TESTED |
| T-30 | Release | Downgrade refusal | — | None (W5 NOT RUN) | NOT TESTED |
| T-31 | Release | Artifact identity and metadata | Inspection (A) | Size, PE version, SHA-256 (§5.1) | PASS |
| T-32 | Database | Migration execution (51) | Manual (M-L) | `main.log` migration list | PASS |
| T-33 | Database | WAL journal configuration | Manual (M-L) | `main.log` `journal=wal` | PASS |
| T-34 | Reliability | Server error log clean during sessions | Inspection (A) | `server.log`: 100 `MODULE_NOT_FOUND` in S1 | FAIL |
| T-35 | Automated | Unit/integration suite on build commit `4e181ea` | — | None recorded | NOT TESTED |
| T-36 | Automated | Desktop E2E (`desktop:e2e`, incl. `mode-choice.spec.ts`) on `4e181ea` | — | None recorded ("results not yet recorded") | NOT TESTED |
| T-37 | Automated | Packaged verification (`desktop:verify`: fuses, asar, Host 421) on RC.6 exe | — | None recorded | NOT TESTED |
| T-38 | Hardware | Receipt/KOT printing to a physical printer | — | None | NOT TESTED |

# 13. Defects and Warnings

## 13.1 Defects

**DEF-01: Transient `MODULE_NOT_FOUND` for 50 route modules in the first portable session**

| | |
|---|---|
| Severity | **Major** |
| Status | Open; root cause unknown |
| Test | T-34 |

What the log shows:

- `server.log`, lines 9–908, all within S1 (17:33:31Z to S2 start).
- 50 `Cannot find module …\.next-desktop\server\app\(app)\<route>\page.js` errors, each followed by a `pages\_error.js` error: 100 in total, all `MODULE_NOT_FOUND`.
- Affected routes: analytics (4), anomalies, audit, customers (2), exports, finance (7), inventory (6), master (3), procurement (8), reports, settings (8), setup and staff (6).
- Not affected: dashboard, menu and tables.

What this audit established:

- Every module is present in `dist-desktop/win-unpacked` and in the current extraction directory, with matching sizes.
- The errors did **not** recur in S2–S6.

Likely trigger: the sidebar prefetching every back-office route. If a user had opened one of those pages during S1, they would probably have seen an error page. The tester did not report one.

Hypotheses, none verified:

- The portable launcher was still extracting into the fixed-name temp directory, or re-extracted into it while the server ran.
- Antivirus scanning delayed file access.

It is unknown whether the installer build (which installs files rather than extracting them at runtime) is affected. The portable build may be the only one affected.

**DEF-02: Release executables are not Authenticode-signed**

| | |
|---|---|
| Severity | Major; production release blocker |
| Status | Open; no code-signing certificate available (`DESKTOP_RELEASE_QUALIFICATION.md` §2) |
| Test | T-28 |

Both executables are NotSigned. Consequences:

- SmartScreen shows "unknown publisher".
- Users cannot verify the publisher.
- Enterprise policies may block the installer.

## 13.2 Warnings (not classified as application failures)

**WRN-01: `Print agent: fetch failed`**

| | |
|---|---|
| Classification | Expected transient; Informational |
| Logged | Once, at 18:41:36.228Z |

The warning came 66 ms after the restore began, while `restoreLocked` had stopped the local server to swap the database. `printAgent.ts:90–95` treats a failed poll as "server restarting or busy" and logs a repeated problem only once. It did not recur after the server restarted at 18:41:37.553Z, and no print jobs existed (the spool was empty).

Recommendation: pause the print agent during a planned server stop, so that operators do not read the warning as a fault.

**WRN-02: Owner account recovery not fully set up (dashboard banner)**

| | |
|---|---|
| Classification | Configuration advisory |

The banner is produced by `recoverySetupGaps` (`src/server/auth/recoveryCodes.ts:112`). Ten codes were issued at setup, so "no codes" and "few codes" do not apply. The remaining triggers are:

- `email_not_verified`, which is expected for the synthetic `.local` address;
- `sole_owner`, which is expected with a single Owner.

The exact banner text shown to the tester was not recorded. For production onboarding, Owners should verify their email and consider adding a second Owner.

**WRN-03: Tax charged with no GSTIN set (dashboard banner)**

| | |
|---|---|
| Classification | Configuration advisory; production compliance prerequisite |

`taxWithoutGstin` (`src/server/services/invoicing.ts:290`) fires because the starter menu has taxed items and the synthetic outlet has no seller GSTIN. Billing is not blocked, by design. A real restaurant charging GST must configure its GSTIN before issuing invoices.

## 13.3 Observations

| ID | Observation |
|---|---|
| OBS-01 | Warm start to first page takes 18–25 s; `backup-status` is logged as a slow request (1.6–2.9 s) on every start |
| OBS-02 | Six untracked `*.before-*-fix` backup copies of desktop sources and tests are in the worktree. They are not part of the build, but should be removed or archived before tagging |
| OBS-03 | A sign-in was required after the restore, consistent with the restored database not containing the later session. Owners should be told to expect this |
| OBS-04 | `docs/release/DESKTOP_RELEASE_QUALIFICATION.md` (2026-11-16) is stale relative to the 2026-11-17 build |
| OBS-05 | There is no RC.6 desktop release record or checksum manifest (RC.3, RC.4 and RC.5 each had one) |
| OBS-06 | The tester's raw evidence (SQLite command output, process-tree listing, installer-machine observations) is not archived in the repository or the test directory |

# 14. Outstanding Qualification Items

The full register, with owners, acceptance criteria and dependencies, is `RESTORA_V6_RC6_OUTSTANDING_ITEMS.md`. Summary:

| ID | Item | Gate |
|---|---|---|
| OI-01 | Investigate and resolve or explain DEF-01 (`MODULE_NOT_FOUND`) | RC distribution |
| OI-02 | Record automated results for `4e181ea`: unit/integration, `desktop:e2e` and `desktop:verify` on the RC.6 executables (T-35..T-37) | RC distribution |
| OI-03 | Upgrade RC.5 → RC.6 with data on an isolated machine (T-29) | RC distribution |
| OI-04 | Re-run the installer qualification with captured evidence: hash check on arrival, screenshots, `%APPDATA%\Aharos` listing, logs | RC distribution |
| OI-05 | Downgrade refusal on packaged builds (T-30) | Production |
| OI-06 | Uninstall data retention, cleanup and reinstall-over-data (T-27) | Production |
| OI-07 | Authenticode signing of both executables (T-28 / DEF-02) | Production |
| OI-08 | Packaged security checks W8–W10 (Host 421, loopback only, cookie flags) | Production |
| OI-09 | Cloud mode and mode-page interruption on the packaged build (T-02) | Production |
| OI-10 | Physical printer qualification (T-38) | Production, if printing is in the release promise |
| OI-11 | RC.6 release record and SHA-256 manifest; update the stale desktop qualification doc | RC distribution |
| OI-12 | Production deployment and onboarding checks (signing, distribution channel, GSTIN and recovery onboarding, SmartScreen guidance) | Production |
| OI-13 | Restore with transactional data (orders, bills, payments) and a post-restore reconciliation | Production |

# 15. Risk Assessment

| Risk | Likelihood | Impact | Rating | Mitigation |
|---|---|---|---|---|
| R-1 DEF-01 recurs on customer machines: back-office pages fail on first launch | Medium (unknown cause) | High (pages unusable; trust) | **High** | OI-01; reproduce on a clean machine with a fresh `%TEMP%`; test the installer build too |
| R-2 RC.5 → RC.6 upgrade damages or blocks existing restaurant data | Low–Medium (L2 tests exist; 8+ new migrations) | Critical (live data) | **High** | OI-03; the pre-migration backup is designed in, but the packaged rehearsal is required |
| R-3 Unsigned executables blocked or distrusted | High | Medium | **High** for production; Medium for internal use | OI-07 |
| R-4 Installer behaviour differs from the tester's report (no evidence) | Low | High | **Medium** | OI-04 |
| R-5 Regression in untested automated areas of `4e181ea` | Low–Medium | Medium | **Medium** | OI-02 |
| R-6 Crash during a write or migration corrupts data | Low (WAL and transactional migrations) | High | **Medium** | Extend T-21 to termination during a write; W7 |
| R-7 Uninstall removes or orphans data unexpectedly | Low (config keeps data) | High | **Medium** | OI-06 |
| R-8 GST invoices issued without a GSTIN | Medium (onboarding) | Medium (compliance) | **Medium** | WRN-03 onboarding checklist |
| R-9 Owner lockout (single Owner, unverified email) | Medium | High | **Medium** | WRN-02; recovery codes are issued at setup |
| R-10 Slow startup perceived as a hang | Medium | Low | **Low** | OBS-01; profile `backup-status` and server start |

# 16. Production Readiness Assessment

## 16.1 Functional qualification

**Satisfactory for the workflows exercised on the portable build.**

- Setup, data initialization, dashboard, session handling, restart, shutdown, backup, restore and crash recovery all passed, and the logs corroborate them.
- POS and KDS passed on the tester's report alone.
- The installer workflows passed on the tester's report alone.
- First-run mode selection is PARTIAL: only the Local path was exercised.

The back-office route failures in session 1 (DEF-01) leave a functional gap. Nothing shows those pages were usable on first launch.

## 16.2 Technical qualification

**Partially satisfactory.**

Strengths:

- Database initialization: 51 migrations, WAL.
- Integrity: tester and application checks both report ok.
- Backup verification with SHA-256 manifests.
- Owner-authorized restore with an automatic pre-restore backup.
- Restart after an idle forced termination.
- Loopback-only server, DPAPI-protected secret, recovery codes kept out of logs.

Gaps:

- An unexplained server error burst (DEF-01).
- No automated test, E2E or packaged-verification evidence for the build commit.
- Fuses and asar integrity configured but not verified on the artifacts.
- Installer evidence that cannot be audited.
- Build provenance that is inferred, not recorded.

## 16.3 Production release readiness

**Not ready.**

Production blockers:

- Unsigned executables (DEF-02).
- Untested upgrade from RC.5 and untested downgrade refusal.
- Unresolved DEF-01.
- Unverified uninstall data retention.
- Packaged security checks (W8–W10) not run.

Neither a release record nor a checksum manifest exists for RC.6. Manual tests passing on one portable host and one tester-reported installer machine do not, on their own, establish production readiness.

# 17. Final Qualification Decision

> **QUALIFIED FOR INTERNAL TESTING.**
> **NOT READY FOR PRODUCTION.**

Rationale:

1. The portable build's core lifecycle and data-protection path are demonstrated with corroborating log evidence, which supports continued internal testing on synthetic data.
2. **RC distribution is withheld** because:
   - an open Major defect has an unknown root cause (DEF-01);
   - the upgrade path from RC.5 — the path every existing restaurant will take — is untested;
   - the build commit has no recorded automated evidence;
   - the installer results cannot be audited.
3. **Production is withheld** because of all of the above, plus the unsigned executables, the untested downgrade and uninstall-retention behaviour, and the unverified packaged security checks.

**Conditions for promotion to "QUALIFIED FOR RELEASE CANDIDATE DISTRIBUTION":** OI-01, OI-02, OI-03, OI-04 and OI-11 closed with recorded evidence.

**Conditions for "CONDITIONALLY READY FOR PRODUCTION":** in addition, OI-05 to OI-09, OI-12 and OI-13 closed, and OI-10 either closed or explicitly excluded from the release promise.

This report does not constitute production certification.

# 18. Evidence and References Appendix

## 18.1 Artifacts inspected

| Path | Inspection |
|---|---|
| `dist-desktop/RESTORA-Setup-1.0.0-rc.6.exe` | Size, SHA-256, Authenticode, PE version |
| `dist-desktop/RESTORA-Portable-1.0.0-rc.6.exe` | Size, SHA-256, Authenticode, PE version |
| `dist-desktop/builder-effective-config.yaml` | Packaging configuration |
| `dist-desktop/win-unpacked/resources/...` | Timestamps; presence of the route modules named in DEF-01 |
| `build/desktop/app/main.js` | Build timestamp; contains the `4e181ea` fix string |

## 18.2 Test-run evidence (isolated RC.6 directory; synthetic data)

| Path | Use |
|---|---|
| `C:\RESTORA-RC6-TEST\data\logs\main.log` | Session timeline, setup, migrations, backups, restore, shutdowns |
| `C:\RESTORA-RC6-TEST\data\logs\server.log` (966 lines) | DEF-01; session persistence; slow-request warnings; server PIDs |
| `C:\RESTORA-RC6-TEST\data\logs\startup.jsonl` | Startup timings ×6 |
| `C:\RESTORA-RC6-TEST\data\backup-status.json` | Backup schedule and last success |
| `C:\RESTORA-RC6-TEST\data\config.json` | Mode `local`, loopback port, DPAPI secret (value not reproduced) |
| `C:\RESTORA-RC6-TEST\data\backups\*.json` (3 manifests) | SHA-256, reason, version, migrations, integrity |
| Backup and database files | **Listed only**, not opened or hashed |

Backup files:

| File | Size | Manifest SHA-256 | Reason |
|---|---|---|---|
| `aharos-20261117-230402-auto.db` | 4,001,792 | `bd8d727da05706c8b8c5828f7f5d837b79689da16aa06a593bcc8b8643789146` | auto |
| `aharos-20261118-001135-pre-restore.db` | 4,005,888 | `76c63c12a72f5db36476fbe216b46cf39b19e828a53364180bf80476b559af2a` | pre-restore |
| `aharos-20261118-001504-auto.db` | 4,001,792 | `d743064daf9a27a9c40381cee05cc34dc0f936b7185a4ad2004c0d09e0a6d01d` | auto (closing) |

## 18.3 Source files reviewed

| Area | Files |
|---|---|
| Startup, shutdown, single instance, restore flow | `desktop/main/main.ts` (lines 90, 223–225, 451–456, 805–870, 1016–1025) |
| Mode selection | `desktop/main/cloudMode.ts` (`needsModeChoice`) |
| Backup | `desktop/runtime/backup.ts`, `desktop/main/backupSchedule.ts` |
| Restore | `desktop/runtime/restore.ts` |
| Migrations and FK checks | `desktop/runtime/migrator.ts`, `desktop/runtime/upgrade.ts`, `desktop/runtime/dbtool.ts` |
| Print agent | `desktop/main/printAgent.ts` |
| Dashboard advisories | `src/app/(app)/dashboard/page.tsx`, `src/server/auth/recoveryCodes.ts`, `src/server/services/invoicing.ts` |
| Packaging and verification | `package.json` scripts (`desktop:dist`, `desktop:verify`, `desktop:e2e`), `desktop/scripts/verify-package.ts`, `desktop/scripts/after-pack.cjs` |

## 18.4 Automated tests relevant to this release (no results recorded for `4e181ea`)

- **Unit/integration (`tests/desktop/`):**
  - `backup.test.ts`, `backup-schedule.test.ts`, `durable.test.ts`, `migrator.test.ts`
  - `upgrade-restore.test.ts`, `auth06-downgrade-guard.test.ts`, `rc1-owner-recovery.test.ts`
  - `first-run.test.ts`, `first-run-starter.test.ts`, `cloud-mode.test.ts`
  - `shell-policy.test.ts`, `print-agent.test.ts`, `identity-freeze.test.ts`, `edition-boundary.test.ts`, `hardware-testpage.test.ts`
- **Desktop E2E (`desktop/e2e/`):** `desktop.spec.ts`, `mode-choice.spec.ts`, `recovery.spec.ts`, `cloud.spec.ts`, `starter.spec.ts`.
- **Packaged verification:** `desktop/scripts/verify-package.ts`.
- **Most recent recorded run:** `npx vitest run tests/desktop tests/security` on `75a07a0` (an ancestor of HEAD, 15 commits earlier), recorded in `docs/phase1/PHASE_1_MASTER_QUALIFICATION.md`: 17 files, 152 passed, 0 failed, 1 skipped. That run does not include the `4e181ea` changes to `cloud-mode.test.ts` and `mode-choice.spec.ts`.

## 18.5 Related documents

| Document | Relevance |
|---|---|
| `docs/release/DESKTOP_RELEASE_QUALIFICATION.md` | W1–W14 checklist; signing statement (stale verdict, OBS-04) |
| `docs/v6/DESKTOP_CLOUD_ACCEPTANCE.md` | RC.6 first-run mode-selection design; "results not yet recorded" |
| `docs/phase1/PHASE_1_MASTER_QUALIFICATION.md`, `PHASE_1_ACCEPTANCE_MATRIX.md` | Phase 1 verdict "NOT COMPLETE: EXTERNAL DEPENDENCIES BLOCKED"; WIN-03/04 BLOCKED |
| `docs/desktop-release-rc5.md` | Previous release record (pattern for OI-11) |
| `docs/security/AUTH06_ROLLBACK_COMPATIBILITY.md` | Downgrade-guard design (T-30) |
| `docs/handover/clean-windows-vm-test-checklist.md`, `docs/install-upgrade-verification.md` | Procedures for OI-03 to OI-06 |

## 18.6 Data handling statement

- The only account identifier that appears in this report is the synthetic test Owner, `owner@rc6test.local`.
- No password, recovery code, session token, DPAPI secret value, installation ID or user ID is reproduced.
- No production system, production credential, real restaurant data, RC.5 checkout or protected host data directory was accessed.
