# Deployment record: restora-app, roadmap M1–M3 without the floor plan (2026-12-09)

**Result: LIVE.** Antideploy application `restora-app` (`14a0a7ac-230f-49dc-9857-c3636f7bc7db`, account restoramain@gmail.com), https://restora-app.antideploy.app.

| | |
|---|---|
| Live deployment | **`716bc5d2-0de0-40ed-8ad0-338df4ddcd37`** (task `f8676320-fac1-4155-88c1-8fa9c013ef2c`) |
| Source | branch `release/roadmap-no-migration`, commit **`914ace4`** (contains the previous live commit `664b20c`; lineage check OK) |
| Date | 2026-12-09, about 11:10 to 11:25 IST, after the owner's "ok deploy when tests pass" |
| Rollback target | **`6aac8d54-1828-4644-9d1e-a8471758aec5`** (`664b20c`, rc.10 + offline billing); before it `755be6df` |
| Upload | 857 files, 5.6 MB archive, 0 builder problems; built to `Documents/RESTORA-Qualification/antideploy-2026-11-24/upload-roadmap-914ace4/` |
| Database | **No migration.** The release changes nothing in `prisma/` against `664b20c`; production's newest migration stays `20261204100000_counter_offline`; the gate variables were not touched |
| Backup (before deploying) | `restora-app-restora-app-pre-roadmap-914ace4-2026-12-09T05-30-04-179Z.jsonl.gz`: 150 tables, 19,678 rows, 956,244 bytes, SHA-256 `234b4aa6…ee918`, read back and verified (read-only; not recorded in the database) |
| Hosted-build check | the upload builds with the PostgreSQL client (`scripts/ops/hosted-build-check.mjs`, 296 s); the deploy then ran with `--skip-hosted-build-check` |
| Smoke test | **16 of 17 passed.** The one failure is the known "HTTP redirects to HTTPS" (platform does not forward Cloudflare's `cf-visitor`), as on every deployment since 2026-12-01 |

## What went live

- Roadmap M1–M3 (feat/roadmap-m1-m3 up to `96cb375`, with the floor plan G-26 held back because it needs a migration): owner profit cockpit (G-20, G-21, G-24, G-09), week's profit lines in the morning summary (G-32), KDS item ticks, late-ticket alert and live board (G-11, G-12, G-13), supplier price chart and vendor scorecard (G-22), wastage trend, WhatsApp Cloud provider (G-35), first-bill path in setup (G-40), hosted-build check (G-03), tenant-scope burn-down batches 1–4 (G-08), guest phone checks (G-28, G-29).
- UX plan items: Stock and Buying pages grouped by task with the everyday stock jobs first; the offline banner counts the bills waiting and says when offline billing stops; recent screens in the search palette; KDS station buttons with what is still to cook; the owner's watch list in rupees, biggest first; a stock count says where it came up short in rupees; a Popular tab on the POS menu.
- Fixes: the morning-summary preview (`GET /api/growth/digest`) now covers only the outlets where the caller holds `reports.view`, with the week's profit lines only where they hold `dashboard.owner` (before, a Manager of one outlet saw every outlet's figures); the route test helper cancels live event streams instead of reading them for 10 minutes.

## Qualification

- Full suite, 489 files: the background run (2026-12-09 09:20–10:41) completed 335 files (3,772 passed, 10 skipped, 2 failed) before Claude Code stopped it for low memory; the remaining 154 files ran in the foreground in six batches (1,323 passed, 3 skipped, 0 failed), as the owner chose.
- The two failures: the Stage A4 route sweep's over-restriction check, which found the summary-preview problem above (fixed in `914ace4`; sweep 69/69 after the fix), and `day-close-jobs` timing out at 20 s under memory pressure (passed on rerun). Digest and growth files were rerun after the fix (7 files, 69 tests, all passed).
- `tsc --noEmit` and eslint clean on `914ace4`.
- The night before, the first full run was stopped the same way after 14 files; it showed the route sweep hanging 10 minutes on `GET /api/kitchen/stream` (fixed in the route helper).

## Not yet checked (needs a signed-in person)

- Owner Dashboard: the profit cockpit and the watch list in rupees; Growth > summary preview as an Owner and as a Manager.
- Kitchen board: station buttons and counts, item ticks, late alert, live updates on a real tablet.
- POS: the Popular tab once the outlet has paid orders in the last 14 days.
- Stock count: the shortfall summary after a count with losses.

## Rollback

Redeploy the previous upload the same way, or promote `6aac8d54` in Antideploy's dashboard. There is no migration to undo.
