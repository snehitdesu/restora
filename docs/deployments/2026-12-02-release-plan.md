# Release plan: restora-app, feat/charges-customer-upload (prepared 2026-12-02)

Status: **PLAN ONLY. Nothing is deployed or pushed.** Production deploys need the owner's explicit yes, given after the checks below pass.

## What would go live

- Source: branch `feat/charges-customer-upload`, on top of the live `fix/site-seo` line (live deployment `9b14cb51`, commit `332f045`).
- **1 database migration**, additive only: `20261201190704_order_charges` (**the pin the gate variable must name**).
  - `OrderItem.kind` (default `ITEM`) and `OrderItem.chargeKind`, `Order.chargeChoices`, new table `OutletCharge`.
  - SQLite (desktop): two `ALTER TABLE ... ADD COLUMN`, no table rebuild. PostgreSQL: `ALTER TABLE ... ADD COLUMN`.
- User-visible:
  - **Customers → Import customers** (managers and owners): a CSV of names and phone numbers, checked first, imported all or nothing. Numbers already in the list are skipped and only counted. Nobody is signed up for offers.
  - **Service, packaging and delivery charges.** Settings → Outlets → **Charges** (Owner / Admin). At the till the running bill shows each charge under the subtotal, with **Remove**, and **+ Service charge · guest agreed** where the outlet offers it.
    - Service charge is never added by default (CCPA guidelines 2022, upheld by the Delhi High Court on 28 March 2025).
    - Packaging / delivery can be added automatically to staff bills of the chosen order types; never to a guest's own QR or online order, never to an aggregator's.
    - A charge is a priced line on the bill, the tax invoice, the GSTR-1 reports and credit notes. The order discount is on the dishes only. The GST rate and SAC are the owner's (5% and 996331 until the CA answers question 4 of the CA pack).
    - No outlet has a charge until the owner sets one: **this deploy changes no bill by itself.**
  - **Discord alerts:** server alerts arrive as readable messages once `ALERT_WEBHOOK_URL` is set to a Discord channel webhook.
- Not part of this deploy: RESTORA Desktop (the Windows installer is built separately). Telugu / Hindi (removed from the must-do list by the owner, 2026-12-01).

## Host settings to request with the gate variables (one Antideploy request link, at most 10 names)

| Name | Value | Why |
|---|---|---|
| `RESTORA_MIGRATION_TARGET` | `20261201190704_order_charges` | migration gate |
| `RESTORA_PRE_MIGRATION_BACKUP` | `20261201190704_order_charges:<backup name, without .jsonl.gz>` | migration gate |
| `ALERT_WEBHOOK_URL` | the Discord channel's webhook link (the owner creates it) | Discord alerts |
| `DEMO_SIGNIN` | `on` | public demo (owner asked 2026-12-01), if not saved already |
| `RESTORA_LIVE_PAYMENTS` | `enabled` | live Razorpay payments (owner asked 2026-12-01), if not saved already |

## Before asking for the yes (all must be green)

1. Full suite with 0 failed (a file that fails only under load must pass alone, and be named).
2. `PRISMA_CLIENT=postgresql npx tsc --noEmit -p .` clean.
3. `npm run migration:check`, `npm run secrets:scan`, `npm run release:lineage` pass.
4. A charge on a real bill checked by hand on the deployed site **at the training outlet** (Settings → Outlets → Charges on the practice outlet, then a takeaway bill: packaging appears, + Service charge adds 10%, the printed bill shows both, the invoice adds up).

## Deploy steps (owner approval required)

1. DNS: WARP on (the home router refuses the Neon host).
2. Backup: `node Documents/RESTORA-Qualification/antideploy-2026-11-24/backup-production.mjs pre-charges --record`, verify it opens.
3. Gate and host settings through `POST /api/v1/secrets/request` (table above). Never `PUT /secrets`. No restart between saving them and the deploy.
4. Build: `node deploy/antideploy/build-upload.mjs --out <dir> --ref <head sha>`.
5. Deploy: `node deploy/antideploy/deploy.mjs deploy --app 14a0a7ac-230f-49dc-9857-c3636f7bc7db --archive <dir>/restora-upload.tgz --smoke https://restora-app.antideploy.app --live-commit 332f045`.
6. Verify from outside: `/api/health/ready` (`migrations: ok`), smoke 16/17 (the known http → https gap), `/demo` 200 if `DEMO_SIGNIN` was saved.

## Rollback

- Previous live deployment: **`9b14cb51`**; before it `685fe4b7`, `db563443`.
- The migration is additive: the previous code runs on the new schema (it ignores the new columns and table). A bill priced with charges after the deploy keeps its charge lines as ordinary lines if rolled back.
