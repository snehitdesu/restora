# RESTORA Desktop 1.0.0-rc.3: verification record (verified 2026-10-26, not published)

Verification of the rc.3 build that was left unverified on 2026-10-25. **Nothing was rebuilt, installed, pushed,
merged, deployed or published.** RC.2 is unchanged (hashes re-checked, below). Machine-readable manifest:
`docs/desktop-release-rc3-manifest.json`. Raw evidence (logs, hashes, comparisons): `artifacts/rc3-verification/`.

## Identity

| Item | Value |
|---|---|
| Branch / commit tested | `feat/desktop-edition-phase1` @ `673ceef` "chore(release): 1.0.0-rc.3" (never pushed) |
| Working tree during tests | only the 8 `scripts/ops/*.mjs` line-ending-only changes (no content hunks) + untracked research / records |
| Version | `package.json` 1.0.0-rc.3; `Aharos.exe` FileVersion 1.0.0-rc.3; payload `resources/server/package.json` 1.0.0-rc.3 |
| Test machine | Windows 11 Pro 10.0.26300 (the author's PC), Node 24.20.0, Prisma 6.19.3, Electron 44.5.1, 7.7 GB RAM |
| Test window | 2026-10-26 01:56-02:50 IST |
| Identity unchanged from rc.2 | appId `com.aharos.desktop`, product RESTORA, `Aharos.exe`, per-user NSIS, data `%APPDATA%\Aharos` |

## Artifacts

Folder: `dist-desktop\` (git-ignored). Built 2026-10-25 14:51-14:52, i.e. 10 minutes after the commit.

| File | Bytes | SHA-256 | Authenticode |
|---|---|---|---|
| `RESTORA-Setup-1.0.0-rc.3.exe` | 138,182,934 | `b18e612f4fd6e0f12fd9946f3c99e21aa49728bd019672a527d832894f0af33f` | NotSigned |
| `RESTORA-Portable-1.0.0-rc.3.exe` | 137,970,335 | `fb5f4f4cec627b39ec6d4427a743759d330ae23b59c8a7ad07c77796e6aaae14` | NotSigned |
| `RESTORA-Setup-1.0.0-rc.3.exe.blockmap` | 145,251 | `7a218a47b4b9021af14d59bc4cf5d8e94526264117a52223a309106e1335b772` | n/a |

Hashes: PowerShell `Get-FileHash`, the two exes re-checked with `certutil -hashfile … SHA256` (equal); identical at the
start and end of the session (files untouched). Both rc.3 exes were appended to `dist-desktop\SHA256SUMS.txt`; the
original two-line rc.2 file is preserved as `dist-desktop\SHA256SUMS.rc2-original.txt`.

**RC.2 preserved:** `RESTORA-Setup-1.0.0-rc.2.exe` `3b2da609…ee1b` and `RESTORA-Portable-1.0.0-rc.2.exe`
`8a492952…7c7f` re-hashed equal to the 2026-10-25 record.

## Results

| Check | Result |
|---|---|
| Prisma validate (SQLite schema; PostgreSQL schema) | both valid. Needs a throwaway `DATABASE_URL`: the worktree has no `.env` |
| Prisma generate | OK |
| `npm run typecheck` | **0 errors** |
| Lint (`next lint` directories = `src`) | **clean**. `npm run lint` cannot run in this worktree: the nested location makes ESLint also load the parent checkout's `.eslintrc.json` ("Plugin @next/next was conflicted"). Run as `eslint --no-eslintrc -c .eslintrc.json src` instead (CI has no parent config) |
| SQLite suite (8 shards, 221 files) | 2,653 tests: **2,640 passed, 2 failed, 11 skipped**; 219 files passed, 2 failed |
| PostgreSQL 16 suite (disposable cluster on port 55432, fresh database per shard) | 2,653 tests: **2,575 passed, 2 failed, 76 skipped**; the same 2 failures, nothing PG-specific |
| Printer / KOT / backup / void tests (inside the above, all passed) | `windows-printing` 11, `print-agent` (desktop) 7, `print-agent-route` 3, `printer-html` 6, `bill-printing` 6, `printing-safety` 3, `windows-printers` (UI) 3, `kot-concurrency` 3, `kot-lifecycle-timestamps` 15, `kitchen-production` 18, `kitchen-void-billing` 5, `pos-voided-item` 3, `desktop/backup` 4, `backup-owner` 8 |
| `npm run desktop:verify` on the rc.3 package, run 1 / 2 / 3 | **42/42, 42/42, 42/42** |
| `npm run desktop:e2e` (build/desktop, rc.3) | **12/12**, including "USB printer (Windows driver): automatic KOT + receipt print silently, unplugged → retried → spooled once; settings survive a restart" and both STARTER specs |
| Installer payload = tested build | the installer opened with 7-Zip (`7za`, **not run**): its 2,999 files are **byte-identical (SHA-256 per file)** to `dist-desktop\win-unpacked` (3,002 files; the 3 extra are Next page-cache files written by the server after packaging, same as rc.2) |
| Payload migrations = source | `resources/server/migrations` 34 files identical to `prisma/migrations` (33 migrations, newest `20261027100000_windows_printing`) |
| Upgrade rehearsal: rc.3 binary extracted from the installer, run on a **copy of the Phase 0 backup** (28 migrations, 124 tables) | integrity ok before and after; verified pre-migration backup written first; **28 → 33 migrations** (`owner_recovery`, `upi_checkout`, `recipe_estimates`, `outlet_common_qr`, `windows_printing`), all finished; every pre-existing table has identical row counts and identical values in every pre-existing column (only `_prisma_migrations` grew by the 5 new rows); restaurant 1, outlet 1, users 1, menu items 64, tables 11, orders 1, KOT 1, customer 1, vendor 1, audit rows 181, printers 0, print jobs 0; new table `RecoveryCode`; 12 added columns (`PrintJob.html`, `PrintJob.nextAttemptAt`, `PrintJob.claimedAt`, `Printer.windowsPrinterName`, `Printer.paperWidthMm`, `Printer.autoReceipt`, `Outlet.guestQrToken`, `Payment.checkoutData` / `checkoutExpiresAt` / `recheckedAt`, `RecipeVersion.estimated`, `User.emailVerifiedAt`). The Phase 0 backup's SHA-256 values were identical before and after. The copy ran with a fresh `config.json` (no DPAPI secret copied); sign-in over the real API was not repeated here (done for rc.2 and by `desktop:verify`) |
| Portable exe, throwaway data folder | started as 1.0.0-rc.3, migrated a fresh database, stopped at the setup wizard (the server starts after setup) |
| Live data untouched | metadata of `%APPDATA%\Aharos` (244 files: path, size, timestamp) identical before and after all tests; no RESTORA process was running before or after |
| Website tests | not repeated except `tests/site` inside the suites (see failure 1) |
| Not repeated | browser (web) E2E 160/160 and the PG E2E from rc.2: rc.3's change set is Windows printing and the desktop shell; they need a full `next build` that would overwrite `.next` |

## Failures and defects

Two tests fail in both databases. **Neither is a defect in the rc.3 product code.**

1. `tests/site/website.test.ts › downloads › matches the release manifest to package.json`: `src/site/release-manifest.json`
   still names `1.0.0-rc.2` (and rc.2's hashes), `package.json` says rc.3. Known and deliberate: the rc.3 commit
   message records that the website manifest needs the owner's approval, because publishing it makes the site offer rc.3.
   **Fix after approval:** run `node scripts/site/release-manifest.mjs`, which reads the exes and writes the manifest
   (`verified` stays false until clean-machine testing); the test then passes. Not changed here.
2. `tests/ui/staff-ops-screens.test.tsx › roster › paging moves a week at a time…`: expected `2026-10-26`, got
   `2026-11-02`. The test builds "this Monday" from the **UTC** date while the screen uses the outlet's
   **Asia/Kolkata** day; the fixture outlet is Kolkata. It fails only on Mondays 00:00-05:30 IST, when UTC is still
   Sunday (this run was 02:15 IST Monday; UTC was 2026-10-25). Setting `TZ=UTC` does not help, because the screen reads
   the outlet's zone, not the process's. Same family as the earlier CI fix `214118f`. Product behaviour (outlet-local
   week) is right; the test needs the outlet's day. Not changed here; re-run after 05:30 IST to see it pass.

Environment-only findings (no repo change): no `.env` in the worktree (Prisma validate needs a dummy `DATABASE_URL`);
`next lint` cascades to the parent checkout's ESLint config.

## What this does not prove

- **Build provenance from `HEAD`** is shown by version stamps, the 34 identical migration files, and the suites running on
  the same commit, **not** by a bit-for-bit rebuild (a rebuild would replace the artifacts under test).
- The installer was **opened, never run**. A clean-machine install / upgrade / uninstall has not been done.
- No paper, no cash drawer, no KDS screen, no network-off service, no signed installer.

## P0 status (actual evidence only)

| Item | Status |
|---|---|
| rc.3 built, hashed, suites + packaged checks on the exact package (P0-1 / B2) | **DONE 2026-10-26** (this record) |
| Epson USB printer on paper | **NOT RUN** (no hardware) |
| Cash drawer | **NOT RUN** (no hardware; USB drawer kick unsupported by design) |
| Clean Windows install / upgrade / uninstall | **NOT RUN** |
| Full café offline day | **NOT RUN** |
| Chef recipe approval | **NOT DONE** (61 estimated recipes, 0 signed) |
| Owner price and GST confirmation | **NOT DONE** |
| Backup procedure for unattended running | **OPEN** (`docs/handover/rc3-audit-findings-review-2026-10-26.md` A-C) |
| Code signing | **OPEN** (no certificate) |
| Publishing, website manifest | **WAITING FOR OWNER APPROVAL** |
