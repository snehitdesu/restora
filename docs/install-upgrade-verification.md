# RESTORA Desktop: installation, upgrade and data preservation (Phase 4, 2026-10-25)

Build verified: working tree of `feat/desktop-edition-phase1` (base `9f38b98`), `npm run desktop:build` +
`electron-builder --dir`, Windows 11, this development machine. Every destructive check ran against a throwaway data
folder (`AHAROS_DATA_DIR` under `%TEMP%`); the installed app and `%APPDATA%\Aharos` were never touched.

Status key: **PASS (auto)** = automated check on the real packaged binary or the real migrator; **PASS (unpacked)** =
desktop E2E on the unpacked app (same code, stock Electron, because Playwright needs `--inspect`); **BLOCKED** = needs
something this machine cannot provide safely; **NOT RUN**.

| # | Scenario | Status | Evidence / what is missing |
|---|---|---|---|
| 1 | Fresh installation on a clean Windows environment | **BLOCKED** | Needs a clean Windows machine or VM. Running the NSIS installer here would upgrade the user's real installation (same appId). |
| 2 | First application launch | PASS (auto) | `desktop:verify` "first run: empty database migrated, setup wizard page loads" |
| 3 | Owner login and initial setup | PASS (unpacked) | desktop E2E "first run: setup wizard initializes the local database and owner" |
| 4 | Application restart | PASS (unpacked + auto) | desktop E2E "restart: data persists, automatic backup is verified"; `desktop:verify` restart after crash |
| 5 | Normal application upgrade | PASS (auto) | `desktop:verify` upgrade: migrations applied on start, pre-migration backup, Owner signs in |
| 6 | Upgrade from the previously installed RC build | PASS (auto, partial) | `desktop:verify` upgrades a database at the previous release's schema (ad547ae, 9 migrations). Phase 0 dry run: a copy of the user's real installed database (28 migrations) upgraded to 32 with 0 row changes. Installing over the real rc.1 installation: BLOCKED (scenario 1). |
| 7 | Database migration during upgrade | PASS (auto) | "database is fully migrated with no problems — pending=0" |
| 8 | Failed migration recovery | PASS (auto, migrator level) | `tests/desktop/upgrade-restore.test.ts` "a failing upgrade is rolled back, keeps the data"; `tests/desktop/migrator.test.ts` "rolls a failing migration back completely". Not injected into the packaged binary. |
| 9 | Existing data preserved after upgrade | PASS (auto) | "restaurant rows survived the upgrade unchanged — Upgrade Bistro\|1050\|1050" |
| 10 | Uninstall and reinstall without unexpected data loss | **BLOCKED** | Config: `deleteAppDataOnUninstall: false` (data in `%APPDATA%\Aharos`, outside the program folder). Executing uninstall/reinstall needs scenario 1's clean machine. |
| 11 | Portable application launch | PASS (auto, same binary) / NOT RUN (portable wrapper) | The unpacked app is what the portable exe extracts and runs. The portable wrapper itself is built and launched in Phase 7. **Finding:** it shares `%APPDATA%\Aharos` with the installed app (docs/desktop-release.md). |
| 12 | Multiple launches and process locking | PASS (auto) | `desktop:verify` "a second launch on the same data folder exits; the running instance keeps serving — second exit=0" |
| 13 | Application crash and restart | PASS (auto) | `desktop:verify` hard kill while signed in, restart serves, Owner signs in, `PRAGMA integrity_check` ok, rows unchanged; first run killed early, next start starts (2 defects fixed, below) |
| 14 | Offline launch | PASS (auto, partial) / manual check required | The app serves on loopback only and the renderer blocks every external request ("no renderer request was blocked in normal operation"; desktop E2E "no external network"). Launch with the network adapter disabled: manual (Phase 5). |
| 15 | Backup creation and restore | PASS (unpacked + auto) | desktop E2E "restore from backup: owner only, verified, reversible"; automatic + pre-migration backups verified by `desktop:verify` |

`desktop:verify` result for this build: **42/42** (fuses, DPAPI secret, upgrade, lifecycle, a restaurant day on the
packaged binary, first run, first run killed early, launch attacks, tampered asar). Desktop E2E: **10/10**.

## Defects found by these checks and fixed (2026-10-25)

Both made a brand-new installation that was killed in its first seconds (crash, power cut, someone closing it from
Task Manager) **unable to start ever again**, with the data intact but unreachable. Found when the new lifecycle
checks killed the packaged app early.

1. **Install secret undecryptable.** The secret is encrypted with Electron safeStorage, whose key Chromium keeps in the
   lazily written "Local State" file. Killed before that write, the next start could not decrypt the secret and
   refused to start. A variant: a second launch (double-click) on a brand-new install quit through Chromium's shutdown
   and wrote "Local State" with its own key, so the running instance's secret became undecryptable at the next start.
   Fixes: the second launch now exits immediately (`app.exit(0)`, `desktop/main/main.ts`) without touching Chromium
   state; and `readOrRecoverSecret` (`desktop/main/config.ts`) issues a new secret whenever the stored one cannot be
   decrypted (it never becomes readable again on this machine and user), keeping the old config as
   `config.json.unreadable-*` and the install id, port, window and printer settings. Staff sign in again; integration
   keys saved under the old secret must be re-entered; restaurant data is untouched. If the OS key store itself is
   unavailable, nothing is reset. Tests: `tests/desktop/shell-policy.test.ts` (3).
2. **Half-initialized database refused.** The migrator's first step creates the empty migration-history table; killed
   before the first migration committed, the next start took a "pre-migration backup" of that empty file, which can
   never pass verification, and refused to start. Fix: `desktop/runtime/upgrade.ts` backs up only a database with at
   least one applied migration (an empty history holds no data). Test: `tests/desktop/upgrade-restore.test.ts`.

Packaged check: "first run killed before the OS key store was saved: the next start still starts". Two consecutive
`desktop:verify` runs after the fix: 42/42 each, both hitting the race (key store lost, secret re-issued, app started).

## Measured on this machine (packaged app, `desktop:verify` restaurant day, 2026-10-25)

Start-up (app log): splash 0.1 s, database migrated/checked 0.4-1.1 s, server ready 1.4-2.2 s, first page 2.0-2.7 s.
API latency (warm): order placement 13-40 ms (first 318 ms), KOT status 11-27 ms, payment 18-52 ms, verify 30-90 ms,
kitchen list 31-53 ms, money desk 385 ms, first opening-stock entry 1.26 s. Memory: the app's whole process tree
(Electron, renderer, GPU, server) about 600 MB working set after the day. All day checks passed (no refused or
failed request beyond the ones the checks expect).

## Not configured (reported, not assumed)

- **Code signing:** none. `Aharos.exe` is `NotSigned`; Windows SmartScreen will warn on install until a code-signing
  certificate is bought and `CSC_LINK` / `CSC_KEY_PASSWORD` are set.
- **Installer reputation:** none (follows from signing).
- **Automatic updates:** not implemented by decision (`publish: null`); upgrades are manual installs over the existing
  copy, which keeps the data (scenarios 5-9).

## To finish Phase 4 (needs the owner)

A clean Windows 10/11 machine or VM (not the café computer, not this one) to run scenarios 1, 10 and the real
rc.1 → new-version installer upgrade:
1. Install `RESTORA-Setup-1.0.0-rc.1.exe`, set up an owner, take an order, back up.
2. Install the new `RESTORA-Setup-<version>.exe` over it: data present, owner signs in, order still there.
3. Uninstall, confirm `%APPDATA%\Aharos` still exists; reinstall; data present.
4. Run the portable exe on that machine: it opens the same data (expected).
