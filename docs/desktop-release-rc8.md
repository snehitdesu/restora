# RESTORA Desktop 1.0.0-rc.8 (UX batches 1-9): artifact record (UNVERIFIED test build)

| | |
|---|---|
| Source | `8568934` on `feat/owner-signup` (UX batches 1-9 on top of the rc.6 cloud printing build) |
| Built | 2026-11-25, `dist-desktop-ux/` (`node desktop/scripts/build.mjs` + `electron-builder --win`) |
| Installer | `RESTORA-Setup-1.0.0-rc.8.exe`, 139,921,387 bytes, SHA-256 `913ad57ad401628e0827f617c0842dfb6ca72d9b18a187a3df2f3e2facfb4976` |
| Published | Antideploy bucket of restora-app, key `releases/1.0.0-rc.8/RESTORA-Setup-1.0.0-rc.8.exe` (size and SHA-256 verified after upload) |
| Checks run | type check; all 927 screen tests; focused database suites per batch (growth, roles, routes sweep 69/69); 44/44 packaged-app checks (`desktop/scripts/verify-package.ts`, own temporary data folder) |
| Checks NOT run | clean Windows machine checklist; installing over a live restaurant; paper test on a real receipt printer |
| Schema | adds migration `20261125100000_role_permission_overrides` (one new table, additive); the desktop migrator applies it on first start |
| Version note | rc.7 is skipped: that name was used by an earlier release line |

Not code-signed: Windows SmartScreen asks for confirmation (More info, then Run anyway).
Do not install over a live restaurant's installation without a backup and the owner's go-ahead.
