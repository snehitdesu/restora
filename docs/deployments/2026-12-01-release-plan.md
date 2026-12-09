# Release plan: restora-app, feat/must-do (prepared 2026-12-01)

Status: **PLAN ONLY. Nothing is deployed or pushed.** Production deploys need the owner's explicit yes, given after the checks below pass.

## What would go live

- Source: branch `feat/must-do`, head at the time of the final test run (`git log -1`), 37 commits after the live hotfix `e5b001d` (live deployment `5d9fd120`).
- **8 database migrations** (all additive: new columns, one new table, new indexes; the append-only guards are re-created with a delete exemption for the public demo restaurant only):
  1. `20261130100000_two_factor_sign_in`
  2. `20261130120000_menu_allergens_spice`
  3. `20261130130000_training_outlet`
  4. `20261130163830_dashboard_speed_indexes`
  5. `20261201043709_refund_limit`
  6. `20261201045423_feature_usage`
  7. `20261201051224_public_demo`
  8. `20261201073123_buyer_address` (**newest: the pin the gate variable must name**)
- User-visible: optional two-step sign-in (and after Google sign-in); allergens and spice on the menu, kitchen tickets and guest menu; training (practice) outlets; Help & support page and status link; weekly digest; ready-made day-open / day-close checklists; menu data-quality card; food-cost rise alert; guest data download / erase (Owner); owner refund limit (Settings > Staff > Discount limits); "GST bill" button on the POS; month-end GSTR-1 reports; default SAC 996331 on invoice lines; late credit note warning; demo restaurant code (OFF); built-in usage counts; Sentry error reporting; http to https redirect; Reconciliation CSV upload; dashboard speed indexes.
- Not part of this deploy: RESTORA Desktop (the Windows installer is built separately), the public demo (stays OFF: `DEMO_SIGNIN` is not set), Telugu / Hindi.

## Before asking for the yes (all must be green)

1. Final full suite: `tests/` JSON result in `Documents/RESTORA-Qualification/release-2026-12-01/` has 0 failed (a file that fails only under load must pass when run alone, and be named in the report).
2. `PRISMA_CLIENT=postgresql npx tsc --noEmit -p .` clean (ignore `customerImport.ts`).
3. `npm run migration:check`, `npm run secrets:scan`, `npm run release:lineage` pass.
4. Browser tests (Playwright): **skipped by the owner's decision, 2026-12-01.** Not run for this release (the new `e2e/guest-booking-pause.spec.ts` has never run). The screens they cover (dashboard tiles, GST bill, guest table request and Pause switch, sign-in, POS payment, invoices) are checked by hand right after the deploy, using the list below. Run them later with `npm run e2e` when memory allows.
5. A restore rehearsal is not new for this release; the **pre-deploy backup is** (next section).

## Deploy steps (owner approval required)

1. **DNS check.** The home router DNS (192.168.29.1) refuses the Neon host (error P1001). Use the local DNS helper (127.0.2.2) or a phone hotspot before any database script.
2. **Backup:** `node Documents/RESTORA-Qualification/antideploy-2026-11-24/backup-production.mjs --record` (the operator script used on 2026-11-28/30; it keeps the file in that folder's `backups/`), then verify the backup opens.
3. **Gate variables** for the migration step, through `POST /api/v1/secrets/request` (the owner pastes the values on Antideploy's page; never `PUT /secrets`): `RESTORA_MIGRATION_TARGET` = `20261201073123_buyer_address`, `RESTORA_PRE_MIGRATION_BACKUP` = the backup record name. Do not set `DEMO_SIGNIN`.
4. **Build the upload:** `node deploy/antideploy/build-upload.mjs --out <dir> --ref <head sha>`; keep `upload-manifest.json`.
5. **Deploy:** `node deploy/antideploy/deploy.mjs deploy --app 14a0a7ac-230f-49dc-9857-c3636f7bc7db --archive <dir>/restora-upload.tgz --smoke https://restora-app.antideploy.app --live-commit e5b001d`. The migration step must show `prisma migrate deploy`, 8 migrations applied, then `Prisma schema loaded from prisma/postgres/schema.prisma`.
6. **Verify from outside:** `/api/health/ready` (`database: up`, `migrations: ok`), `/login`, the smoke test (17/17 expected: the http to https redirect now passes), and `GET /deployments?applicationId=` shows the new deployment as live.

## After the deploy: check as a real user

- Sign in as the owner and as the manager; dashboard loads; the "no GSTIN" warning is gone (done by hand on 2026-12-01).
- Settings > Staff: Discount limits shows the refund limit field. Settings > Account security: two-step sign-in is offered.
- POS: send an order, press **GST bill**, enter a test buyer, pay, print: buyer lines on the bill.
- Reports: the four GSTR-1 reports open and export CSV.
- A kitchen ticket with an allergen prints the allergy line (paper test at the café).
- Sentry shows the release; UptimeRobot stays green.

## Operator scripts changed by this release

`scripts/import-customers.ts` (and `import-customers-antideploy.ps1` that calls it) now needs `OPERATOR_REASON` (at least 10 characters): it is written to the restaurant's audit history and told to its Owner. `npm run ops:health` prints each restaurant's health score.

## Rollback

- Previous live deployment: **`5d9fd120`**; before it `ae6d6055`, `fd3559d8`.
- The migrations are additive, so the previous code runs on the new schema. A failed build or migration never goes live. If the new version does not start the site is down until a working version is deployed: have the rollback command ready before pressing deploy.

## Tell the staff (WhatsApp, after deploy)

"RESTORA update: (1) new GST bill button on the POS for company bills, (2) allergens show on kitchen tickets, (3) refunds above [limit] need the owner, (4) ready-made opening and closing checklists under Staff > Checklists, (5) the owner can turn on two-step sign-in. Tell [name] if anything looks wrong."

## Record to keep

Fill after the deploy: deployment id, time, head sha, backup name, migration log lines, smoke result, rollback id. Save as `docs/deployments/2026-12-XX-restora-app.md`.
