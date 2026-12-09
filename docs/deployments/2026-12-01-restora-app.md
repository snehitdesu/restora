# Deployment record: restora-app, feat/must-do (2026-12-01)

**Result: LIVE.** Antideploy application `restora-app` (`14a0a7ac-230f-49dc-9857-c3636f7bc7db`, account restoramain@gmail.com), https://restora-app.antideploy.app.

| | |
|---|---|
| Live deployment | **`db563443-9853-4ef7-aad9-d220a806ac85`** (task `5cd2bbfc-8c0b-4b96-95df-f1c308a80c0b`) |
| Source | branch `feat/must-do`, commit **`b4077f3`** (contains the previous live commit `e5b001d`; lineage check OK) |
| Date | 2026-12-01 (after the owner's explicit yes), about 18:15 to 18:20 IST |
| Rollback target | **`5d9fd120-d4cc-4ade-8b4e-77dc1954b613`** (live hotfix `e5b001d`); before it `ae6d6055`, `fd3559d8` |
| Upload | 814 files, 5.5 MB, 0 builder problems, 59 migrations (51 + 8); built to `Documents/RESTORA-Qualification/antideploy-2026-11-24/restora-must-do-b4077f3/` |
| Backup (before migrating) | `restora-app-pre-must-do-1bf2b78-2026-12-01T11-53-49-490Z.jsonl.gz`: 146 tables, 13,598 rows, 674,584 bytes, SHA-256 `aa8d3baa...1e86`, read back and verified; recorded for the owner's Backups screen. Live was on `20261127100000_outlet_online_pause` |
| Gate variables | `RESTORA_MIGRATION_TARGET=20261201073123_buyer_address`; `RESTORA_PRE_MIGRATION_BACKUP=20261201073123_buyer_address:<backup name above, without .jsonl.gz>`; pasted by the owner through a `POST /secrets/request` link. `DEMO_SIGNIN` NOT set |
| Migrations | 8 applied by the platform step `npx prisma migrate deploy` (53 s); readiness: `database: up`, `migrations: ok` against pin `20261201073123_buyer_address` |
| Smoke test | **16 of 17 passed.** The one failure: "HTTP redirects to HTTPS" (http answered 200). Same failure as the previous deployment, not a regression (see below) |

## The first attempt failed, and nothing went live

Task `a5694db4-df81-4f3c-9945-2809c0729b33` (upload from `1bf2b78`) failed at **Building the container**: `src/server/services/demo.ts` imports `prisma/demo-cafe/seed`, which the upload builder did not ship. Live stayed on `5d9fd120` (readiness 200) throughout. Fix `b4077f3`: `prisma/demo-cafe` added to the builder's file list; `deleteOrganizationData` moved to `prisma/demo-cafe/deleteOrganization.ts` (the real café seed re-exports it, and the builder still refuses to ship the real café files); a guard test in `tests/ops/hosted-package.test.ts` (fails without the fix, passes with it).

## Checks done after the deploy (from outside, no sign-in)

`/` 200, `/login` 200 (title "Sign in"), `/download` 200, `/api/health` db up, `/api/health/ready` ok, `/api/auth/me` 401, `/dashboard` 307 to sign-in, `/demo` 404 and `POST /api/auth/demo` 404 (**public demo is off**).

## Known gap: http is not redirected to https

`src/middleware.ts` redirects only when Cloudflare's `cf-visitor` header says the visitor used http (`x-forwarded-proto` is deliberately not trusted: an http hop behind Cloudflare could loop an https visitor). On Antideploy that header does not reach the app (the previous deployment failed the same check), so `http://restora-app.antideploy.app` is still served. Mitigation in place: `Strict-Transport-Security: max-age=31536000; includeSubDomains` is sent, so a browser that has visited over https stays on https. To close it: ask Antideploy to turn on "Always Use HTTPS" at their edge, or confirm which header their proxy forwards. The release plan's "17/17 expected" was wrong on this point.

The platform also prints a generic hazard "SQLite data will be lost" because the upload carries the SQLite schema file on purpose (the hosted app runs on PostgreSQL; seen on earlier deployments too).

## Not yet checked (needs a signed-in person; the browser tests were skipped by the owner for this release)

- Dashboard tiles load; Settings > Staff > Discount limits shows the refund limit; Settings > Account security offers two-step sign-in.
- POS: send an order, press **GST bill**, enter a test buyer, pay, print: buyer lines on the bill.
- Reports: the four GSTR-1 reports open and export CSV.
- Kitchen ticket with an allergen prints the allergy line; sending an order on an already-paid table prints no extra proforma bill (the one test that failed once under load, `bill-on-send`); a normal bill still prints on send.
- Sentry shows the release; UptimeRobot stays green.
- The next real bill carries the outlet GSTIN, CGST and SGST.

## Rollback

`node deploy/antideploy/deploy.mjs` has no rollback command: redeploy the previous upload (`restora-hotfix-e5b001d` folder next to the new one) the same way, or use Antideploy's dashboard to promote `5d9fd120`. The migrations are additive, so the previous code runs on the new schema.
