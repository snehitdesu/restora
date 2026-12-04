# RESTORA Desktop 1.0.0-rc.10 (offline billing for cloud counters): artifact record (UNVERIFIED test build)

| | |
|---|---|
| Source | `dad6994` on `feat/offline-billing` (offline billing slices 1-7 on top of rc.9's update button, zod 4 and Electron 44.12.1) |
| Source note | The installer was built from `dad6994`. The first website deploy of this release failed at the hosted build (PostgreSQL type-check); fix `5f44cac` changes only how the counter engine's queue table is typed (`desktopSync(db)`, an identity cast): desktop behaviour is identical, so the installer was not rebuilt. |
| Built | 2026-12-04, `dist-desktop-rc10/` (`node desktop/scripts/build.mjs` + `electron-builder --win`), Electron 44.12.1 |
| Installer | `RESTORA-Setup-1.0.0-rc.10.exe`, 140,813,078 bytes, SHA-256 `55993be28ec2c561ed345ed15de1371c7979c37e0ea8f6184eb18a685215462e` |
| Portable (not published) | `RESTORA-Portable-1.0.0-rc.10.exe`, 140,600,471 bytes, SHA-256 `f570b93f53439f4ae348` (first 20 characters recorded; the portable file is not offered) |
| Published | Antideploy bucket of restora-app, key `releases/1.0.0-rc.10/RESTORA-Setup-1.0.0-rc.10.exe` (size and SHA-256 verified by reading it back) |
| Checks run | tests for every changed area (offline cloud rules, counter engine, day close, controller, screens, route and tenant-scope guards: 89 + the full suite before the last fix, 4,982 of 4,999 with its 4 failures fixed); 44/44 packaged-app checks; automated offline-billing drill against the packaged server (`scripts/offline-drill/drill.ts`, 14/14) |
| Checks NOT run | the whole suite on the final code (memory kills it; only the affected files were rerun); clean Windows machine checklist; a real internet outage at a counter; paper test of an offline bill and KOT; installing over a live restaurant; a real update from rc.9 to rc.10 through the update button |
| Schema (cloud) | migration `20261204100000_counter_offline` (additive: five columns and a unique index on PrintStation); the desktop's own offline database is created by the app on first use |
| Plan | `docs/rc10-offline-billing-plan.md` |

## What is new
- **Offline billing for a cloud-mode counter** (Owner switches it on per counter under Print stations; each counter gets its own invoice series CT1, CT2, ...).
  When the internet drops for about 30 seconds the counter keeps billing as the person who was signed in, prints KOTs and bills, takes cash, card and counter UPI,
  discounts and cancels (a person can only do offline what their role does online). Offline billing stops at the end of the business day.
  When the internet returns the bills are sent in invoice order, exactly once; the day close waits for counters that still hold bills; the Owner can close
  past a broken counter with a reason, and can record a refused invoice number as cancelled.
- Everything in rc.9 (update button and pop-up, Electron 44.12.1, zod 4).

## Install
Same steps as rc.9 (`docs/desktop-release-rc9.md`): quit RESTORA, run the installer (SmartScreen: More info, then Run anyway), accept the defaults.
For a counter that will bill offline, the Owner first turns it on under Print stations (after the cloud has been updated).

Not code-signed: Windows SmartScreen asks for confirmation.
