# RESTORA Desktop 1.0.0-rc.2 (built 2026-10-25, not yet published)

Built from commit `796ea34` ("chore(release): 1.0.0-rc.2") on `feat/desktop-edition-phase1`, a clean working tree
(only line-ending-identical `scripts/ops/*.mjs` differ), with `npm run desktop:build` then
`npx electron-builder --win --publish never`. Not pushed, not uploaded, not installed anywhere.

## Files

Folder: `C:\Users\ADMIN\Downloads\food\.claude\worktrees\desktop-edition-phase1\dist-desktop\` (also `SHA256SUMS.txt`)

| File | Bytes | SHA-256 | Authenticode |
|---|---|---|---|
| `RESTORA-Setup-1.0.0-rc.2.exe` | 138,155,183 | `3b2da6094f147007ffac1d95968195127c52be0face2c77d007bcb814df2ee1b` | NotSigned |
| `RESTORA-Portable-1.0.0-rc.2.exe` | 137,942,601 | `8a49295241fbfaf7af7f2f6826ab485494e4fb7437a9b5bb244358a058857c7f` | NotSigned |

Hashes: PowerShell `Get-FileHash`, the installer re-checked with `certutil -hashfile … SHA256` (equal), and
`scripts/site/release-manifest.mjs` (equal; written to `src/site/release-manifest.json`).

Identity (unchanged): appId `com.aharos.desktop`, product RESTORA, `Aharos.exe`, per-user NSIS
(`%LOCALAPPDATA%\Programs\…`, folder selectable), data `%APPDATA%\Aharos`, data kept on uninstall.

## Checks on this build

| Check | Result |
|---|---|
| Diff review before commit | Clean: all 72 modified + new files belong to the mission; no secrets (scan: 3 benign hits: test-only passwords, a form label); no generated artifacts tracked; no weakened assertions |
| Full suites on the committed code (run before the version-only bump) | SQLite 2605 passed / 0 failed; PostgreSQL 2540 / 0; web E2E 160/160; typecheck and lint clean |
| `npm run desktop:verify` on the rc.2 package | **42/42** (fuses, DPAPI secret, previous-release upgrade, lifecycle, packaged restaurant day, first run, first-run crash recovery, launch attacks, tampered asar); app memory 610 MB after the day |
| `npm run desktop:e2e` on the rc.2 build | **10/10** |
| Installer smoke (without installing) | The NSIS installer opened with 7-Zip (electron-builder's `7za.exe`): its 2,992 files are byte-identical (SHA-256 per file) to the verified `win-unpacked` (3 extra files there are page-cache files the server wrote during the checks) |
| Upgrade rehearsal on a copy of the owner's real database (Phase 0 backup, read only; binary extracted from the installer) | **PASS**: 28 → 32 migrations; verified pre-migration backup (28 migrations, integrity ok); every table count identical (restaurant 1, outlet 1, users 1, menu items 64, tables 11, orders 1 = ₹157.50, KOT 1, customer 1, vendor 1, audit rows kept); users' password hashes unchanged; `integrity_check` ok; sign-in, orders, stock and expenses served by the real API (a temporary owner added to the copy only). The copy was deleted afterwards; the Phase 0 backup's hashes still match its record |
| Portable exe on a throwaway data folder | Started as 1.0.0-rc.2, migrated a fresh database, reached the setup wizard; `%APPDATA%\Aharos` untouched |
| `tests/site` (manifest ↔ package.json ↔ files) | 11/11 |
| Website unit tests | 14/14 (its manifest names rc.2 with `verified: false`) |

The owner's real database holds no payments, stock movements or expenses yet, so preservation of those records was
proven by the packaged upgrade check (`desktop:verify`: previous-release order + payment rows unchanged) and the
restaurant-day check, not by the real copy.

## Not done (needs the owner)

| Blocker | Why | Checklist |
|---|---|---|
| Install / upgrade / uninstall with the real installer | Running it on this PC would upgrade the owner's installation | `docs/handover/clean-windows-vm-test-checklist.md` |
| Code signing | No certificate (SmartScreen will warn) | — |
| Printers, cash drawer, KDS screen | No hardware here | `docs/handover/coders-cafe-hardware-acceptance.md` |
| Recipes, ingredient prices, menu prices | Drafts only; never approved on anyone's behalf | `docs/recipe-ingredient-signoff.md` |
| Offline service, training, handover | On the café PC | `docs/handover/coders-cafe-handover-checklist.md` |
| Publishing | Push, GitHub draft release upload, website `verified: true` + hosting: owner approval | `docs/desktop-release.md` |
