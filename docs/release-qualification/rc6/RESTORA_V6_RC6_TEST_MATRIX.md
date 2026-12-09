# RESTORA V6 RC.6 — Test Results Matrix

| | |
|---|---|
| Release | RESTORA V6 RC.6, `1.0.0-rc.6`, Windows 11 x64 |
| Source revision | `deploy/v6-render` @ `4e181ea` (provenance inferred; see the main report §5.3) |
| Matrix date | 2026-11-18 |
| Companion | `RESTORA_V6_RC6_RELEASE_QUALIFICATION_REPORT.md` (narrative and evidence), `RESTORA_V6_RC6_OUTSTANDING_ITEMS.md` |

## Legend

**Results**

| Result | Meaning |
|---|---|
| PASS | Executed and verified |
| FAIL | Executed and failed |
| PARTIAL | Some acceptance criteria passed |
| BLOCKED | Could not be executed because of a dependency |
| NOT TESTED | No execution evidence |

**Evidence grades**

| Grade | Meaning |
|---|---|
| A | Verified directly by the 2026-11-18 audit |
| M-L | Manual test, corroborated by application logs, manifests or files |
| M-R | Manual test reported by the tester only; no independent evidence available |
| — | No execution |

**Builds**

| Build | Where tested |
|---|---|
| P | Portable executable, on the development host with the isolated data directory `C:\RESTORA-RC6-TEST\data` |
| I | NSIS installer, on a second Windows machine |
| — | Neither |

Log times are UTC and come from `C:\RESTORA-RC6-TEST\data\logs\main.log` unless stated otherwise.

## Summary

| Scope | PASS | PARTIAL | FAIL | BLOCKED | NOT TESTED | Total |
|---|---|---|---|---|---|---|
| Required categories T-01..T-30 | 25 | 2 | 1 | 0 | 2 | 30 |
| Supplementary T-31..T-38 | 3 | 0 | 1 | 0 | 4 | 8 |
| **All** | **28** | **2** | **2** | **0** | **6** | **38** |

PASS rows by evidence grade:

| Grade | PASS rows |
|---|---|
| A | 1 (T-31) |
| M-L | 19 |
| M-R | 8 (T-08, T-09, T-14, T-22 to T-26) |

The 19 M-L rows are 17 from the required categories plus T-32 and T-33.

## Matrix

| ID | Category | Test case | Acceptance criteria | Build | Test method | Evidence | Result |
|---|---|---|---|---|---|---|---|
| T-01 | Portable launch | Launch the portable executable | Process starts; splash and window shown; version `1.0.0-rc.6` | P | Manual (M-L) | Six `Aharos 1.0.0-rc.6 starting (packaged=true…)` entries; `startup.jsonl` ×6 | **PASS** |
| T-02 | First-run mode selection | Local/Cloud choice at first run | Mode page shown before any DB; Local creates DB and opens setup; Cloud creates no DB; closing or killing the page re-asks next start | P | Manual (M-L) | 17:31:23 `Restaurant mode set to local at first run`; `config.json` `mode: local`. Cloud, close and kill paths not executed on the artifact; `mode-choice.spec.ts` result not recorded | **PARTIAL** |
| T-03 | Owner setup | Create the Owner account in the setup wizard | Owner created; recovery codes issued and not logged | P | Manual (M-L) | 17:32:46 `First-run setup completed for owner@rc6test.local`; `Owner recovery codes issued: 10` (count only) | **PASS** |
| T-04 | Restaurant initialization | Restaurant and outlet initialized | Setup completes; later starts report an initialized DB | P | Manual (M-L) | Setup completed; S2–S6 `Database ready (… initialized=true)` | **PASS** |
| T-05 | Menu import | Import the starter menu | 149 items present | P | Manual (M-L) | `Coders' Cafe menu imported: 149 items`; tester saw 149 items over three pages after the restore | **PASS** |
| T-06 | Table initialization | Tables created | T01–T10 present | P | Manual (M-L) | `tables T01 … T10`; tester confirmed after the restore | **PASS** |
| T-07 | Dashboard | Dashboard loads | First page renders after start | P | Manual (M-L) | `firstPageLoaded` 18.2–24.8 s (warm), 355.5 s (first run, including setup time) | **PASS** |
| T-08 | POS | POS navigation and order workflow | Order taken and progressed without error | P | Manual (M-R) | Tester report only; no order or KOT log trace (`server.log` logs only slow requests; print spool empty) | **PASS** |
| T-09 | KDS | Kitchen display workflow | Tickets visible and actionable | P | Manual (M-R) | Tester report only | **PASS** |
| T-10 | Session persistence | Session survives an application restart | Authenticated without re-login after restart | P | Manual (M-L) | `server.log`: authenticated `GET /api/system/backup-status` 2–4 s after S3, S4, S5 and S6 start, with no login request | **PASS** |
| T-11 | Normal shutdown | Close the application normally | Orderly shutdown; closing backup; no residual processes | P | Manual (M-L) | `Shutting down` ×4 (S1–S4); closing backup verified 18:45:05; "no residual processes" tester-reported | **PASS** |
| T-12 | Restart | Relaunch after a normal shutdown | DB opens, server ready, first page loads | P | Manual (M-L) | Five restarts; migration check 2.2–4.1 s; server ready 12.9–17.6 s | **PASS** |
| T-13 | Database integrity | `PRAGMA integrity_check` | `ok` on live DB, pre-restore backup and original backup | P | Manual SQLite check (M-L) | Tester: ok ×3; manifests record `integrity: ok` for both backups; live DB tester-only | **PASS** |
| T-14 | Foreign-key integrity | `PRAGMA foreign_key_check` | 0 violations on the same three DBs | P | Manual SQLite check (M-R) | Tester: 0 ×3. Migrator design refuses FK violations at commit | **PASS** |
| T-15 | Automatic backup | Scheduled or closing automatic backup | Backup file + manifest, verified | P | Manual (M-L) | `Automatic backup aharos-20261117-230402-auto.db verified`; `…001504-auto.db verified`; `backup-status.json` | **PASS** |
| T-16 | Backup checksum | SHA-256 in manifest matches the file | Manifest SHA-256 equals expected; verified before restore | P | Manual + app verification (M-L) | Manifest `bd8d727d…789146` = expected; `verifyBackupFile` recomputes SHA-256 before restore and the restore completed. Not recomputed by the audit | **PASS** |
| T-17 | Owner authentication | Restore requires Owner authorization | Only an authenticated Owner with password confirmation can restore | P | Manual (M-L) | `Restore by owner@rc6test.local`; scope `backup.restore`. The non-Owner refusal path was not executed manually | **PASS** |
| T-18 | Restore | Restore the original automatic backup | Restore completes; server returns | P | Manual (M-L) | 18:41:36 restore started; 18:41:37.553 server restarted; 18:41:37.711 `Restore completed` | **PASS** |
| T-19 | Pre-restore backup | Automatic safety copy before restore | Pre-restore file + manifest, integrity ok | P | Manual (M-L) | `aharos-20261118-001135-pre-restore.db`, 4,005,888 B, manifest `integrity: ok`, SHA-256 `76c63c12…59af2a` | **PASS** |
| T-20 | Post-restore restart | Restart after restore; data present | App starts; menu 149, tables T01–T10, dashboard | P | Manual (M-L) | 18:45:04 shutdown → 18:46:29 start, first page loaded; tester data check | **PASS** |
| T-21 | Hard-crash recovery | Force-terminate the RC.6 process tree, relaunch | DB opens, server starts, backup service starts, first page loads | P | Manual (M-L) | S5 (19:06:08) has no shutdown entry; S6 (19:09:55): DB ready, server ready 13.7 s, backups every 4 h, first page 19.7 s. PIDs 25320/1760 tester-reported | **PASS** |
| T-22 | Second-machine installation | Install with the NSIS installer | Installation completes | I | Manual (M-R) | Tester report only | **PASS** |
| T-23 | Installer first launch | First launch and setup on the installed app | Setup completes; dashboard, POS and KDS load | I | Manual (M-R) | Tester report only | **PASS** |
| T-24 | Installer restart | Normal shutdown, desktop-shortcut relaunch, Owner login | Relaunch works; Owner signs in; data present | I | Manual (M-R) | Tester report only | **PASS** |
| T-25 | Windows restart persistence | Reboot Windows, relaunch | App and data persist | I | Manual (M-R) | Tester report only | **PASS** |
| T-26 | Installer backup and restoration | Backup and restore on the installed app | Restore completes; data correct | I | Manual (M-R) | Tester report only | **PASS** |
| T-27 | Uninstallation | Uninstall; verify data retention; reinstall over data | Uninstall completes; `%APPDATA%\Aharos` data and backups kept; reinstall opens existing data | I | Manual (M-R) | Uninstall reported successful; retention, cleanup and reinstall not reported | **PARTIAL** |
| T-28 | Code signing | Authenticode signature on both executables | Valid signature from the RESTORA publisher | — | Inspection (A) | `Get-AuthenticodeSignature`: **NotSigned** (Setup and Portable) | **FAIL** |
| T-29 | Upgrade | Install RC.6 over RC.5 with data | Pre-migration backup; pending migrations applied; Owner signs in; data intact | — | — | None (DESKTOP_RELEASE_QUALIFICATION W4: NOT RUN; L2 unit equivalent only) | **NOT TESTED** |
| T-30 | Downgrade | Install an older build over RC.6 data | Refusal message; DB untouched; reinstall current works | — | — | None (W5: NOT RUN; L2 unit equivalent only) | **NOT TESTED** |
| T-31 | Release (suppl.) | Artifact identity and metadata | Names, sizes, PE version and SHA-256 recorded | — | Inspection (A) | Setup 138,720,983 B `3af9873a…bc81122`; Portable 138,508,388 B `ec805b91…17005c88`; both `1.0.0-rc.6` | **PASS** |
| T-32 | Database (suppl.) | Migration execution | All migrations applied on a fresh DB | P | Manual (M-L) | 51 migrations listed at 17:31:26 = 51 in `prisma/migrations` | **PASS** |
| T-33 | Database (suppl.) | WAL journal configuration | `journal_mode = wal` | P | Manual (M-L) | `Database ready (journal=wal …)` on every start | **PASS** |
| T-34 | Reliability (suppl.) | Server log free of errors during normal use | No unhandled server errors | P | Inspection (A) | `server.log`: 100 `MODULE_NOT_FOUND` (50 route modules + `_error.js`) in S1; none in S2–S6 (DEF-01) | **FAIL** |
| T-35 | Automated (suppl.) | Unit/integration suite on `4e181ea` | Full suite green | — | — | No result recorded for this commit (last: `75a07a0`, desktop + security 152/0/1) | **NOT TESTED** |
| T-36 | Automated (suppl.) | Desktop E2E, including `mode-choice.spec.ts`, on `4e181ea` | All specs pass | — | — | "results not yet recorded" (`docs/v6/DESKTOP_CLOUD_ACCEPTANCE.md`) | **NOT TESTED** |
| T-37 | Automated (suppl.) | `desktop:verify` on the RC.6 executables | Fuses, asar integrity, Host 421, first-run and early-crash checks pass | — | — | None recorded | **NOT TESTED** |
| T-38 | Hardware (suppl.) | Receipt/KOT printing to a physical printer | Jobs print correctly | — | — | None (W13) | **NOT TESTED** |

## Quality-control notes

- **No PASS rests on the existence of an implementation alone.** Every PASS row has either a log or file record inspected by the audit (grades A and M-L) or an explicit tester report (grade M-R).
- **The 8 M-R rows are labelled throughout.** They should be re-run with captured evidence (OI-04) before they are relied on for external distribution.
- **No row is BLOCKED.** T-28 is recorded as FAIL, because the check was executed and the requirement is unmet; its root cause is the absence of a certificate. T-29, T-30 and T-38 are NOT TESTED rather than BLOCKED, because no blocking dependency was recorded for this release.
