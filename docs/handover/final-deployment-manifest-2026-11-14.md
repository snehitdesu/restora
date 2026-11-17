# Final deployment manifest, DRAFT for owner approval (2026-11-14)

Status: **nothing deployed, nothing committed, nothing pushed.** This file is untracked. Evidence was gathered with
read-only Antideploy API calls (no secret or connection string was read or printed), local git reads, and one local
build of the upload into a scratch folder (not uploaded).

## 0. What changed since the earlier plan

The earlier plan assumed branch `engineering/mega` (32 PostgreSQL migrations, rc.6 uncommitted). The hosted-deploy
tooling is **not on that branch**. It is on `origin/feat/password-recovery` (57 commits ahead, 0 behind; tip `dce09db`,
2026-11-14), which already has `1.0.0-rc.6` committed and 39 PostgreSQL migrations.

| Fact | `engineering/mega` (this checkout) | `origin/feat/password-recovery` |
|---|---|---|
| package.json version | 1.0.0-rc.5 committed; rc.6 only in the 2 uncommitted files | **1.0.0-rc.6 committed** |
| PostgreSQL migrations | 32 | 39 (the same 32, byte-identical, + 7) |
| Dockerfile, hosted-migrate.mjs, deploy/antideploy, deploy/railway | absent | present |
| Live Antideploy deployment (264e7bfe, 2026-11-12) | n/a | built from this line; its DB has 33 migrations applied (last `20261112100000_password_recovery`) |

Consequence: "32 verified migrations" is true only for the first 32. Six more are not yet applied to the live DB and
have only been exercised on Railway staging (17/17 smoke): `business_day_rules`, `order_tokens`, `kot_round`,
`printer_profile`, `receipt_templates`, `forecasting`. They have **not** been through a qualification like the 32.

## 1. Existing database (4 users / 12 orders / 10 payments / 171 audit rows)

Found: it is the **Neon database attached as BYO to the Antideploy app `adprobe-migrate-test`** (subdomain
`restora-adprobe`, id `322a5c66-…`, **zero deployments, never run**). PostgreSQL 16.16, 102 tables, `_prisma_migrations`
= 12 rows (last `20261016100000_integrations_control_room`, applied 2026-10-09).

| Evidence | Reading |
|---|---|
| Organization "Coders' Cafe", 4 users at `demo.local`, roles OWNER / MANAGER / KITCHEN / CASHIER, all created 2026-10-09 | seeded demo data (the café seed makes 64 items, 10 tables, 4 users; DB has 64 items, 10 tables, 4 users) |
| 12 orders, all channel QR, 2026-10-14 → 2026-10-24; 8 PAID, 4 OPEN | demo / test traffic, not restaurant trading |
| 10 payments, provider `razorpay` (8 SUCCESS, 2 PENDING) | pre-retirement Razorpay test flow |
| 171 audit rows (first 50 inspected: all `CREATE` menu rows at one instant, 2026-10-09T17:47:16Z) | seed run plus app activity |

Ownership: it is in **your** Neon account's database that the Antideploy token can reach; the Neon account and project
name cannot be read through Antideploy, so confirm them in the Neon console. It is the old Preview / investor-demo
database that earlier docs say had no Production record. It is **not** the live site's database (that one is
Antideploy-provisioned, PostgreSQL 17.12, 0 business rows).

Rule: do not run any migration, seed or deploy against it. Running `migrate deploy` there would apply 27 migrations to
it. Do not attach it to a deploy.

Recommended staging database (clean, separate):
1. Preferred, already provisioned: Railway `restora-staging-db` (project RESTORA, env `staging`, private network,
   used by `restora-app-staging`). Verify it has 0 organizations and 0 users before bootstrap (needs a read-only check
   from inside that environment).
2. If you want an Antideploy-side staging: the Free plan allows 1 Antideploy-provisioned database and
   `restora-website` holds it, so a second needs a paid plan. Cheaper: a new Neon project `restora-staging` (own host).
   Steps: create project/branch, copy the pooled and direct URLs into the host's secret store (never a chat or a
   command line), set `RESTORA_DATABASE_ENVIRONMENT=staging` and `PRODUCTION_DATABASE_HOST=<production host label>` so
   the app refuses to start if staging ever points at production.

## 2. One-off migration procedure (all PostgreSQL migrations of the deploy commit)

Existing mechanism, reviewed: `scripts/hosted-migrate.mjs` = `prisma migrate deploy` only (never `db push`, `reset`,
seed), runs on the direct (non-pooler) endpoint, masks URLs in all output, fails closed on "no migrations found",
retries only when the database is unreachable. Prisma's advisory lock serialises concurrent runners.

Procedure (operator's own shell; run only after approval, against the **staging** DB first):
1. Check out the deploy commit in a clean worktree (not this checkout). `node scripts/pg-schema.mjs`.
2. Put the URL into the shell from the secret store (`read -s`, or the host's secret injection). Never `DATABASE_URL=…`
   on a command line, never in a file that is echoed, never in chat.
3. Read-only first: `npx prisma migrate status --schema prisma/postgres/schema.prisma`. Expect "N applied, M pending",
   no failed rows, no names this commit lacks. Stop otherwise; never edit `_prisma_migrations`.
4. Backup/snapshot (empty staging: provider snapshot; anything with data: `scripts/ops/pg-backup.mjs`).
5. `node scripts/hosted-migrate.mjs` (it prints "migrations are up to date").
6. `node scripts/ops/db-verify.mjs` (expects the newest migration name) and `/api/health/ready` = `database: up`,
   `migrations: ok`.
7. Record the migration names and timestamps. Unset the variable.

Startup migrations: **already present** in both images (Antideploy `Dockerfile` and `deploy/railway/Dockerfile` run
`hosted-migrate.mjs && next start`). Risk review:
- Failure: a failed migration stops the container. Railway keeps the previous deployment serving (health check).
  **Antideploy is not zero-downtime**: a failed start means the site and installer download are down until a good
  version is deployed or rolled back.
- Concurrency: safe on one instance and under Prisma's advisory lock; with overlap (Railway 30 s) old and new code run
  against a migrated schema, so every migration must be expand-only. The six pending ones were not reviewed for that.
- A cold start after idle also runs the migration check (slow first request, ~22 s observed on the live site today).
Recommendation: keep startup migration for staging; for production run the one-off procedure first, so the start only
confirms "up to date". No change to the images is proposed.

## 3. Antideploy slot

- Contract limits: Free = **1 live application**, 1 provisioned database, 1 bucket, 30 deploys/month, 28 MiB upload;
  Pro = 9 live applications. The account's plan is not returned by the API calls I used; the earlier handoff records
  Free.
- `restora-website` (`3c20882d-…`, `restora-download.antideploy.app`) is live (latest 264e7bfe, healthy, asleep when idle)
  and **is the only deployed server app, so it occupies the one slot**. `adprobe-migrate-test` has no deployments and
  does not count until its first deploy (it would be refused on Free).
- The live app is already the combined website + restaurant app (one server, one slot). Public `/api/health/ready`
  answers `{"database":"up","migrations":"ok"}`.
- Therefore, to deploy rc.6 without touching what is live there is **no free option on Antideploy**. Exact choices:
  A. Redeploy onto `restora-website`: this replaces the live deployment (rollback target 264e7bfe). Needs approval
     because you said not to replace it.
  B. Upgrade the account to Pro (9 live apps), create a second app, give it its own database. Nothing live is touched.
  C. Use Railway staging for rc.6 (already live, 17/17 smoke) and leave Antideploy as is until you choose A or B.

## 4. RC.6 artifact

- The two uncommitted files (`package.json`, `package-lock.json`) are preserved byte for byte (`git status` shows only
  them). They are not needed for the deploy branch: rc.6 is already committed there.
- Local build of the upload from `origin/feat/password-recovery` (`dce09db`, tree `c481cb39…`) into scratch, not
  uploaded: **staged `package.json` = 1.0.0-rc.6**, 39 migrations staged, 5,203,307 bytes (limit 29,360,128), 0 problems
  (no real café data, env files, keys or secrets). Archive SHA-256
  `10d2152b98b02f6e0f4667db420fc88120583030f109a649f7062994f4411a9d`. The app does not expose its version over HTTP,
  so verify by `upload-manifest.json` and the commit/tree id, not by the live site.
- Deploying from `engineering/mega` is not possible without merging 57 commits (no Dockerfile, no hosted tooling).
  Not recommended.

## 5. Production environment variables (names only)

Required by `src/server/config/env.ts` / the image: `DATABASE_URL`, `AUTH_SECRET` (>= 32 chars, not the placeholder),
`NEXT_PUBLIC_SITE_URL` (https, compiled at build), `NODE_ENV=production` (image). On Railway also
`RESTORA_DATABASE_ENVIRONMENT` (`staging`, or `production` only in an environment named production).
**Required (AUTH-03, corrected 2026-11-16): `RATE_LIMIT_STORE=database`.** The earlier draft said `memory` (one
instance). That was wrong: Antideploy sets no platform variable, so the AUTH-03 startup gate did not recognise it as
hosted production and the limiter would have counted per process (reset on every sleep / restart) and fallen back to
per-process counting when the database failed. From engineering/mega (working tree, 2026-11-16) any PostgreSQL
production server refuses to start without `RATE_LIMIT_STORE=database` and fails closed (503) when the store is
unreachable. **A build carrying that change deployed to Antideploy without the variable will not start, and Antideploy
is not zero-downtime: set the variable before the upload.** The deploy branch (`dce09db`) does not yet contain the fix.
Recommended: `PUBLIC_BASE_URL`, `INTEGRATION_SECRETS_KEY` (>= 32 chars), `TRUSTED_PROXY_HOPS` (default 1; the number of
proxies Antideploy puts in front of the app is **not verified** — see `RESTORA_RELEASE_BLOCKERS.md`),
`PAYMENT_PROVIDER=sbi_upi` (the documented disabled state: unset falls back to
mock, which fails closed at checkout), `PRODUCTION_DATABASE_HOST` (once a production host exists).
Must stay unset or false: `ALLOW_MOCK_PROVIDERS`, `DEMO_DEPLOYMENT`, `RATE_LIMIT_DISABLED`, `RAZORPAY_*`, `SBI_UPI_*`,
`UPI_EMULATOR_*`, `RESTORA_DOWNLOAD_BASE_URL`, `BOOTSTRAP_OWNER_PASSWORD`.
Live Antideploy app today: owner-set secrets are only `AUTH_SECRET` and `PUBLIC_BASE_URL` (names listed by the API,
values not readable); the platform sets `DATABASE_URL`, bucket and address variables. `INTEGRATION_SECRETS_KEY` and
`PAYMENT_PROVIDER` are not set there.

## 6. Owner bootstrap (verified in `scripts/bootstrap-owner.ts` on the deploy branch)

Creates the first organization, outlet and Owner on an **empty, migrated PostgreSQL** database; refuses (exit 2) if any
organization or user exists; never prints the password. The live site's DB is empty (0 business rows) and the old
demo DB is not (never bootstrap there).
Inputs you decide: `BOOTSTRAP_ORG_NAME`, `BOOTSTRAP_OUTLET_NAME`, `BOOTSTRAP_OUTLET_CODE`, `BOOTSTRAP_OWNER_NAME`,
`BOOTSTRAP_OWNER_EMAIL` (optional `BOOTSTRAP_TIMEZONE`, `BOOTSTRAP_CURRENCY`). Run with
`npm run bootstrap:owner -- --expect-provider postgresql --password-stdin`, you typing the password at a hidden prompt.
The database variables reach the local `.env` through `GET /api/v1/database/env` redirected to a file (never shown).

## 7. Actions requiring your explicit approval

| # | Action | Effect | Needs |
|---|---|---|---|
| 1 | Pick the target: A (redeploy over `restora-website`), B (Pro + second app), or C (Railway staging only) | A replaces live deployment; B costs money | your choice |
| 2 | Apply the 6 pending migrations to the chosen database (staging first, then production) | schema change; they were not qualified like the 32 | approval per database |
| 3 | Confirm the staging database: Railway `restora-staging-db`, or a new Neon project | new resource or reuse | approval |
| 4 | Set `PAYMENT_PROVIDER=sbi_upi` and a new `INTEGRATION_SECRETS_KEY` on the target app | secrets write (values never shown) | approval |
| 5 | Owner bootstrap: choose name, e-mail, organization, outlet; type the password; write DB variables to a local `.env` | creates the Owner account | you present |
| 6 | Upload the built archive (`10d2152b…`) to Antideploy or Railway | the actual deploy | final "deploy" from you |
| 7 | Old Neon demo database: keep, archive or delete (outside this task; I touch nothing) | data loss if deleted | your decision |
| 8 | Whether to rotate the bucket key printed in the 2026-11-02 incident (console only) | key rotation | your decision |

Not requested and not done: commit, push, merge PR #3, deploy, install, any write to any database, any secret write.
