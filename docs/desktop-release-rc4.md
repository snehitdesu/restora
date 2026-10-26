# RESTORA Desktop 1.0.0-rc.4: verification record (verified locally, NOT published)

Status 2026-10-26 10:40 IST: **built and verified on the build PC.** Installer and portable exist in `dist-desktop/rc4/`.
Nothing was installed, pushed, merged, deployed or published. rc.2 and rc.3 are unchanged (hashes below). The café-side
gates (clean machine, Epson paper, menu, GST, recipes, offline day, training, owner signature) are still open:
`docs/handover/coders-cafe-final-readiness.md`.

## Identity

| Item | Value |
|---|---|
| Branch / source commit | `feat/desktop-edition-phase1`, source commit `c2180b05861aff41be90687ce82962d5ecaec644` (parent `673ceef`, rc.3); this record is the next commit |
| Version | 1.0.0-rc.4 in `package.json`, `package-lock.json`, `app.asar` `package.json`, server payload, and the Windows version resource of both executables |
| Identity unchanged | appId `com.aharos.desktop`, product RESTORA, `Aharos.exe`, per-user NSIS, data `%APPDATA%\Aharos` |
| Migrations | **no new migration**: 33, newest `20261027100000_windows_printing`; the installer's 33 `migration.sql` files are byte-identical to `prisma/migrations` |
| Output | `dist-desktop/rc4/` (own folder: rc.3's `dist-desktop/win-unpacked` is left as released) |
| Toolchain | Windows 11 Pro 10.0.26300, Node 24.20.0, Electron 44.5.1, electron-builder 26.15.3, Prisma 6.19.3, 7.7 GB RAM |

## Artifacts

| File | Bytes | SHA-256 | Authenticode |
|---|---|---|---|
| `dist-desktop/rc4/RESTORA-Setup-1.0.0-rc.4.exe` | 138,196,598 | `1d54e2731c2fd171231a48233f8568a9801945959117f5e7f0ef949206bd8a70` | NotSigned |
| `dist-desktop/rc4/RESTORA-Portable-1.0.0-rc.4.exe` | 137,983,998 | `f0ea9067e488da55d502217dbd6c31ded1dc77511bd190d64e2a4e756535fc2f` | NotSigned |
| `dist-desktop/rc4/RESTORA-Setup-1.0.0-rc.4.exe.blockmap` | 145,316 | `c47ffdd37c05e5ca7fc0375399b6a878150a58b7bffaf78adb54afde226e8dde` | - |

`dist-desktop/rc4/SHA256SUMS.txt` holds the same three lines (`sha256sum -c` OK). Check on another PC with
`certutil -hashfile RESTORA-Setup-1.0.0-rc.4.exe SHA256`. Not signed, as rc.2 and rc.3 (no certificate yet).

## What changed since rc.3

- Automatic backups every 4 h while open (2 / 4 / 6 / 12, Owner), on clean quit, 15-minute retry after a failure, one
  catch-up after sleep or a closed night, one backup at a time (scheduled / manual / quit / restore), no routine backup
  in an unsafe migration state, day-aware retention (newest 12 + one per day for 30 days).
- Backup health: `backup-status.json` (BACKUP_STATUS_FILE), GET `/api/system/backup-status` (Owner / Manager only),
  banner and Settings → Backups; "unknown", never "ok", for an unreadable status.
- Backup drive (off-PC copy): Owner + password re-confirmation (`backup.settings`), copy verified by SHA-256 and
  `integrity_check`, an unplugged drive is a failure and never creates a folder, never blocks the local backup.
- Test fixes: website release manifest test (site still advertises rc.2), roster week test (fixed clock, IST
  boundaries); `release-manifest.mjs` requires `--version`; one stale ESLint comment removed in a test.

## Defect found by packaged verification (fixed before release)

The first rc.4 package (10:07) failed one `desktop:verify` check: **no automatic backup after start-up**. Reproduced on
the packaged exe with a disposable copy of the test data: the 30-second first look ran but decided "not due".
Cause: with no earlier backup, `BackupScheduler.dueAt()` returned "now" from a **second** clock read, taken after the
status file was read, so it was always a millisecond or more later than the `now` it was compared with. A new install, or
data with no automatic-backup history, would have had **no scheduled backup** until a manual backup or a clean quit.
The unit tests used a frozen fake clock and could not see it; the desktop E2E passed because the previous test's
quit backup already existed. Fix: `tick()` and `start()` read the clock once and pass it to `dueAt(now)`
(`desktop/main/backupSchedule.ts`). New test: a clock that advances 1 ms per read (failed before the fix, passes after).
The pre-fix package is kept, marked `SUPERSEDED-NOT-A-RELEASE.txt`, in
`dist-desktop/invalid-rc4-prefix-2026-10-26-1007/` (Setup `ecc251b7…5870`, Portable `254a42bc…4c6c`): **do not use**.

## Results

| Check | Result |
|---|---|
| Prisma validate (SQLite, PostgreSQL) | both valid |
| TypeScript | 0 errors (after the fix too) |
| ESLint (`src`, `desktop`, `tests`, `scripts/menu`, `scripts/site`) | clean; changed files re-checked after the fix |
| SQLite suite, 8 shards | **224/224 files, 2,698 passed, 11 skipped, 0 failed** (before the scheduler fix; the fix touches only `desktop/main/backupSchedule.ts`, which no server code imports) |
| PostgreSQL 16 suite, disposable cluster | **220 files + 4 skipped (desktop-only), 2,627 passed, 82 skipped, 0 failed** (same note) |
| Scheduler + runtime backup unit tests after the fix | 26/26 (backup-schedule 15 incl. the new test, backup 11) |
| Desktop build | `next build` once (09:40, `NODE_OPTIONS=--max-old-space-size=4096`); after the fix `build.mjs --skip-next` (no `src` / `prisma` file newer than the Next output) |
| Desktop E2E on the fixed build | **12/12** (run 3). Run 2 had one failure: test 9 `page.goto("/dashboard")` timed out at 30 s before any restore step, with ~1.2 GB free RAM; the scheduler cannot act in that test (its data has a recent backup). Run 3 passed it in 14.6 s. Logged as the known intermittent navigation stall, not a product change |
| `desktop:verify` on `dist-desktop/rc4/win-unpacked` | **42/42** (fuses, DPAPI, upgrade from the previous release with verified pre-migration backup, **automatic backup after start-up**, renderer lock-down, first run, crash-before-key-store, single instance, `--inspect` / remote debugging refused, tampered `app.asar` rejected, a full restaurant day to the gram) |
| Installer and portable payload vs `win-unpacked` | both **3,006 / 3,006 files byte-identical** (none missing, extra or different) |
| Rehearsal: extracted portable payload on a copy of the Phase 0 backup | 28 → 33 migrations, verified pre-migration backup (integrity ok, 28 migrations), **scheduled backup 33 s after start** (integrity ok, 33 migrations, app 1.0.0-rc.4), next due +4 h; Phase 0 files' SHA-256 unchanged |
| Live data `%APPDATA%\Aharos` | 274 entries, path / size / timestamp identical before and after every step; never used as a data folder |

Evidence: `artifacts/rc4-verification/` (shard logs and summaries, build logs `desktop-build*.log`,
`electron-builder-attempt2.log` (pre-fix) and `-attempt3.log` (release), `desktop-verify-rc4.log` (41/42, pre-fix) and
`desktop-verify-rc4-2.log` (42/42), `desktop-e2e-2.log` / `desktop-e2e-3.log`, `payload-compare-rc4.txt`, live-data
metadata before / after).

## Interruptions (machine, not code)

1. SQLite shard 5: the laptop lid closed 07:33-08:52 (Modern Standby); re-run alone 28/28 files, 344 passed.
2. Packaging 09:47: low memory; electron-builder's module collector exited 0xC0000142. The incomplete output (only the
   stock Electron runtime, no app, no installer) is isolated in `dist-desktop/invalid-rc4-attempt-2026-10-26-0947/`.
   The 10:07 re-run completed with ~0.7-1.2 GB free; no stale build or test process was running.

## Preserved (checked 10:38)

| File | SHA-256 |
|---|---|
| `RESTORA-Setup-1.0.0-rc.2.exe` | `3b2da6094f147007ffac1d95968195127c52be0face2c77d007bcb814df2ee1b` (OK) |
| `RESTORA-Portable-1.0.0-rc.2.exe` | `8a49295241fbfaf7af7f2f6826ab485494e4fb7437a9b5bb244358a058857c7f` (OK) |
| `RESTORA-Setup-1.0.0-rc.3.exe` | `b18e612f4fd6e0f12fd9946f3c99e21aa49728bd019672a527d832894f0af33f` (OK) |
| `RESTORA-Portable-1.0.0-rc.3.exe` | `fb5f4f4cec627b39ec6d4427a743759d330ae23b59c8a7ad07c77796e6aaae14` (OK) |

Both blockmaps, `dist-desktop/SHA256SUMS.txt` and `SHA256SUMS.rc2-original.txt` also unchanged; `dist-desktop/win-unpacked`
(rc.3) untouched (2026-10-25 14:47).

## Not verified

- The installer was **opened (extracted), never run**. No clean-machine install / upgrade / uninstall.
- Epson USB printing on paper, cash drawer, KDS screen, network-off service day.
- Chef recipe approval, owner price / GST approval, staff training, owner sign-off.
- Code signing (no certificate); a bit-for-bit rebuild from the source commit.

## Publishing (needs the owner's approval; not done)

The website still offers rc.2. Only after approval: `node scripts/site/release-manifest.mjs --version 1.0.0-rc.4
dist-desktop/rc4`, upload both executables, compare the host's digests with the table above.
