# Antideploy deploy log — 2026-11-17

Status: **DEPLOYMENT BLOCKED.** Preparation continued. No archive was built, no installer was built or uploaded, no deploy was sent, and no database was migrated, reset, seeded, or overwritten. `RATE_LIMIT_STORE` was set earlier and was not changed again.

RAM: 0.80 GB, then 1.97 GB, then **2.46 GB free** of 7.69 GB. Disk C: about 205 GB free. Hosted builds and the Windows installer stay unstarted until free RAM is at least 4 GB.

## 1. Release identity (re-checked)

| Item | Value |
|---|---|
| Intended committed release | `1.0.0-rc.6` (`package.json` at HEAD) |
| HEAD | `75a07a02b32e2f111b60505283b0b9cef573c048` |
| Subject / time | docs: technical and Phase 1 qualification package, 2026-11-16 21:21:52 +0530 |
| Branches at that commit | `phase1/qualification` (this checkout) and `phase2/engineering` |
| Not the release | `engineering/mega` and `origin/feat/password-recovery` at `0e847bc`; detached deploy worktree at `dce09db` |
| Target | `restora-website` (`3c20882d-d927-43d8-8bcf-f8c372bb6419`), `https://restora-download.antideploy.app` |

Working tree on this checkout, left untouched except this log:

- Modified: `.github/workflows/ci.yml`, four `docs/phase1/` files, `tests/db/guest-checkout-concurrency.test.ts`, `tests/domain/coders-cafe-seed.test.ts`, `tests/domain/windows-printing.test.ts`
- Untracked: `.local-safety-backup/`, `scripts/ops/pg-upgrade-rehearsal.mjs`, this log

Those files are not in `75a07a0`. An upload must use `node deploy/antideploy/build-upload.mjs --out <dir> --ref 75a07a02b32e2f111b60505283b0b9cef573c048`, not `--worktree`.

Phase 2’s uncommitted worktree was not opened for edits. Decision P2-1 does not approve it for deploy.

## 2. The eight pending PostgreSQL migrations

Recorded live history ends at 33 migrations. Counted in order, that is through `20261112100000_password_recovery` (the 33rd). `20261104100000_invoice_unclassified_tax` is the 32nd. `75a07a0` has 41. The eight pending names below are unchanged. None of the eight contains `DROP`, `DELETE`, `TRUNCATE`, `UPDATE`, a column type change, or a rename. Prisma Migrate runs each file in one transaction and holds a session advisory lock for the whole `migrate deploy`. A unique-constraint failure rolls that migration back and stops the rest. Indexes are built with plain `CREATE INDEX` (not `CONCURRENTLY`), so writes to that table wait until the index exists. On PostgreSQL 11 or newer, `ADD COLUMN` of a nullable column, or a non-volatile constant default, does not rewrite the table; it still takes a brief `ACCESS EXCLUSIVE` lock.

| # | Migration | What it does | Writes existing rows? | Lock | Rollback limit |
|---|---|---|---|---|---|
| 1 | `20261113110000_business_day_rules` | New empty table `OutletDayRule`. FK to `Outlet` is `ON DELETE CASCADE`. | No. No rules means the outlet keeps local midnight. | New table only, plus a brief lock on `Outlet` while the FK is added. | Previous release ignores the table. Dropping it is a later, separate decision. |
| 2 | `20261113120000_order_tokens` | Nullable `Outlet.tokenPrefix`; nullable `Order.tokenNo`, `tokenDate`, `token`; non-unique index on those order columns. `INSERT` one `InvoiceSequence` row per outlet that already has tickets: id `kotseq_` plus the outlet id, `fiscalYear` `ALL`, `kind` `KOT`, `lastNumber` = that outlet’s max ticket number. Leaves `kot_number_seq` in place. | Inserts new counter rows only. Existing orders stay without a token. | `ACCESS EXCLUSIVE` on `Outlet` and `Order` for the new columns; index build blocks `Order` writes; the insert reads `Kot` and writes `InvoiceSequence`. | Previous release ignores the new columns and still has `kot_number_seq`. The insert fails the migration if any outlet already has `InvoiceSequence` `(outletId, 'ALL', 'KOT')` (`@@unique` in `prisma/schema.prisma`) or if id `kotseq_<outletId>` already exists. Rehearsal must count those rows first. |
| 3 | `20261114100000_kot_round` | Nullable `Kot.round`. | No backfill. Null prints by creation order. | Brief `ACCESS EXCLUSIVE` on `Kot`. | Previous release ignores the column. |
| 4 | `20261114140000_printer_profile` | `Printer.kotDoubleSize BOOLEAN NOT NULL DEFAULT true`. | Existing printers receive the default (double-size stays on). No rewrite of other columns. | Brief `ACCESS EXCLUSIVE` on `Printer`. | Previous release ignores the column. |
| 5 | `20261114160000_receipt_templates` | Nullable `TaxInvoice.templateSnapshot`. New tables `ReceiptTemplate` and `ReceiptTemplateVersion`. | No existing invoice row is updated. | Brief lock on `TaxInvoice`; new tables otherwise. | Previous release ignores the column and the tables. Issued invoices keep the default layout. |
| 6 | `20261114180000_forecasting` | New empty tables `ForecastOverride` and `ForecastSnapshot`. | No. | New tables only. | Previous release ignores them. |
| 7 | `20261115100000_cyclic_tokens` | `Outlet.tokenMode` default `CYCLIC`, `tokenRangeMin` default 1, `tokenRangeMax` default 30, all `NOT NULL`. Nullable `Order.activeTokenId` and `tokenReleasedAt`. New table `ActiveToken` with a unique `(outletId, number)`. | Every existing outlet row receives those three defaults. Historical orders are not renumbered. After the new server starts, token numbering for every outlet becomes 1–30 cyclic until an administrator changes it. | Brief `ACCESS EXCLUSIVE` on `Outlet` and `Order`; index build blocks `Order` writes. | Previous release ignores the columns. It does not undo the new numbering behavior, because that behavior lives in the new server. |
| 8 | `20261116100000_auth06_password_scheme_marker` | Comments only. Prisma records the name in `_prisma_migrations`. No password is rewritten here. | No. | The migration transaction and the advisory lock only. | See below. This file itself changes no rows. |

**AUTH-06 rollback, separate from the SQL.** The new server hashes new passwords with scrypt and re-hashes a bcrypt password after the next successful sign-in. Builds already live (`264e7bfe`, and anything at `dce09db`) verify bcrypt only, so a scrypt hash becomes a silent 401. Their startup does not refuse this marker. After this release has served a sign-in, rolling the hosted app back to those builds is forbidden. Recovery on the old build is reset or recovery codes, then roll forward. Desktop builds since 2026-10-04 refuse a database that contains a migration they do not know, before they touch the file.

## 3. Hosted startup command

`Dockerfile` at `75a07a0`, last line:

`node scripts/hosted-migrate.mjs && exec node_modules/.bin/next start -H 0.0.0.0 -p ${PORT:-3000}`

`scripts/hosted-migrate.mjs` then:

- runs `prisma migrate deploy --schema prisma/postgres/schema.prisma` only;
- refuses an empty migration history (exit 0 with “no migrations found” is treated as failure, and the server is not started);
- never runs `db push`, `migrate dev`, `migrate reset`, or a seed;
- uses `DIRECT_DATABASE_URL` when set, otherwise rewrites a Neon host `ep-<name>-pooler.<rest>` to `ep-<name>.<rest>` because the advisory lock cannot be held through the pooler;
- refuses any other hostname that contains `pooler` or `pgbouncer`;
- sets `connect_timeout=30` when absent;
- retries only when the database cannot be reached, after 5 seconds and then 15 seconds;
- masks URLs in the log;
- on any other failure, exits non-zero and `next start` does not run.

The image build sets `PRISMA_CLIENT=postgresql` and `NEXT_PUBLIC_SITE_URL` from the build arg, defaulting to `https://restora-download.antideploy.app`. The container listens on `0.0.0.0` and `$PORT` (3000 if unset). It still runs as root; the non-root `USER` change is uncommitted Phase 2 work and is not part of this release.

Antideploy is not zero-downtime. A failed image build or a failed platform migration does not replace the live version. A container that is released and then fails this start leaves the site and the installer download down until a working version is deployed or the previous one is rolled back.

## 4. `RATE_LIMIT_STORE` (set 2026-11-17, not yet in the running container)

Commit `304eeb3` (`src/server/config/env.ts`, `sharedRateLimitDeployment`). Antideploy sets no Vercel or Railway variable, so a production `NODE_ENV` with a `postgres` `DATABASE_URL` is classified as a “PostgreSQL production server”. On that tier the value must be exactly `database` after trim and lower-casing.

| State | Result at startup |
|---|---|
| Unset (this was the state before 2026-11-17) | Refuses to start |
| `memory`, or any other word | Refuses to start |
| `database` | Accepted. Limit counters live in PostgreSQL and survive a restart. A store failure answers 503. |

Applied 2026-11-17 on application `3c20882d-d927-43d8-8bcf-f8c372bb6419` only, after approval. The key list is now `AUTH_SECRET`, `PUBLIC_BASE_URL`, `RATE_LIMIT_STORE`. The platform does not return values. No redeploy was sent, so the container that is serving now does not have it yet.

- name: `RATE_LIMIT_STORE`
- value: `database`
- do not send `DATABASE_URL`, the `PG*` variables, or the bucket variables; the platform sets those
- do not write it into the local `.env` in place of the SQLite URL
- do not put it in the upload archive
- apply it before the first deploy of this commit, then redeploy so the running container receives it

`RESTORA_DATABASE_ENVIRONMENT` is required for Vercel and Railway, not for Antideploy: `databaseIsolationProblems` returns nothing when `hostedDeployment()` is null.

## 5. Archive exclusions (`deploy/antideploy/build-upload.mjs`)

The upload is an allow-list, not “the whole repository minus a few paths”. `git archive` of the chosen commit sends only:

`src`, `public`, `prisma/schema.prisma`, `prisma/postgres/migrations`, `scripts/prisma-generate-for-target.mjs`, `scripts/pg-schema.mjs`, `scripts/hosted-migrate.mjs`, `scripts/hosted-prisma-config.ts`, `package.json`, `package-lock.json`, `next.config.mjs`, `tsconfig.json`, `postcss.config.mjs`, `tailwind.config.ts`, `.eslintrc.json`, `Dockerfile`, `.dockerignore`, and `deploy/antideploy/synthetic`.

After extract, the synthetic Coders’ Cafe stand-ins replace the three real café files, and `deploy/` is deleted from the stage. The builder then writes `prisma/migrations` as a SHA-256-checked copy of `prisma/postgres/migrations`, generates `prisma/postgres/schema.prisma`, and writes a hosted-only `prisma.config.ts` that allows `migrate deploy` and refuses `db push`.

Refused, and the output directory is deleted, if any staged file:

- is named like `.env`, a database, a dump, a key, an SSH key, `.npmrc`, `.netrc`, `.pgpass`, a credentials JSON, or `.antideploy.json`;
- contains a private key, AWS access key id, storage key, Antideploy account token, Neon password prefix, Razorpay live key, live API secret, GitHub token, Slack token, Resend key, or a JWT;
- contains a PostgreSQL URL whose password is not a documented placeholder;
- contains a marker taken from the real café files (GSTIN, phone, email, supplier record, review note, recipe method);
- is the real café file rather than the `SYNTHETIC` stand-in;
- has a `Dockerfile` with CR line endings;
- exceeds 4,000 files or 29,360,128 bytes (about 28 MiB), per file or in total.

`--out` must be outside the repository. `--ref` and `--worktree` cannot be combined. Uncommitted Phase 1 and Phase 2 files are excluded when `--ref 75a07a0` is used. `.env` is not in `INCLUDE`.

## 6. Migration rehearsal plan (not executed)

Use a restored copy. Do not point this at the production database. Do not pass `--confirm-overwrite` with the production database name. Do not run it until there is an approved backup and a scratch target, and free RAM is enough for the Prisma commands (this is not the 4 GB image build, but it is still not a command to run on a 0.8 GB machine while other work is open).

The steps in `docs/production-migration-preflight.md` §3–§4 are the right shape. Their expected migration name (`20261026100000_outlet_common_qr`) and “10 applied” count are historical. For this release the expected name is `20261116100000_auth06_password_scheme_marker` and the count is 41.

1. Take a fresh production backup with `pg_dump` or the provider snapshot. Client major version must be at least the server’s. Store `BACKUP_ENCRYPTION_KEY` apart from the file. Stop if the backup or its verification fails.
2. Restore into a new empty database that nothing serves. Record row counts. Confirm the newest applied migration on that copy before continuing. If it is not `20261112100000_password_recovery`, stop and reconcile the list; do not assume the eight names above.
3. On the scratch copy only, before `migrate deploy`, count rows that would collide with migration 2: `InvoiceSequence` where `fiscalYear = 'ALL'` and `kind = 'KOT'`, and ids starting with `kotseq_`. A count above zero means that migration will fail. Fix the rehearsal copy, or stop. Do not “clean up” production.
4. From a clean checkout of `75a07a0` (not the dirty worktree), with `DATABASE_URL` set to the scratch direct URL for this command only: `node scripts/pg-schema.mjs`, then `npm run db:pg:deploy`, then `npx prisma migrate status --schema prisma/postgres/schema.prisma`. Pass: 41 applied, “up to date”, no failed migration.
5. `npx prisma migrate diff --from-url <scratch direct url> --to-schema-datamodel prisma/postgres/schema.prisma --exit-code`. Pass: no difference, exit 0. A stale generated schema makes this fail falsely; regenerate it first.
6. Compare row counts of every table that existed before step 4. They must match, except new tables (empty) and `InvoiceSequence` (one new `KOT` / `ALL` row per outlet that had tickets). `Outlet.tokenMode` must be `CYCLIC` and the range 1–30 on every existing outlet. No order’s existing columns other than the new nullable ones may change.
7. Record duration, server version, backup id, scratch result, and the before/after migration name. That duration is the expected lock window. Do not deploy from this result until it is written down and approved.

If step 4 fails, the scratch copy is the place to read `migrate status`. Production stays on the previous migration. Do not restore the scratch database over production.

## 7. Still blocked

| Needs | Why |
|---|---|
| At least 4 GB free RAM | `next build` inside the image and `npm run desktop:dist` are not started below that. Last reading: 2.46 GB free. |
| The next deploy, after the rehearsal | `RATE_LIMIT_STORE` is stored. It reaches the process only on the next deploy. That deploy was not started. |
| An approved restored-copy rehearsal of the eight migrations | Plan is written. It has not been run. The KOT-counter insert and the cyclic-token defaults are the two items the rehearsal has to prove on real rows. |
| A later approval to deploy | After the rehearsal passes and the secret is set. Upload with `--ref 75a07a0` only. |
| A Windows installer build of RC.6, then the existing upload-release script | No RC.6 installer exists. The RC.5 file is not to be replaced or deleted. The download manifest at `75a07a0` still names RC.5. Serving RC.6 needs a later commit, which is not authorized yet. |

## 8. Continuation — 17 Nov, second pass

Commit `75a07a02b32e2f111b60505283b0b9cef573c048` exists. `package.json` at that commit is `1.0.0-rc.6`. Present there: `Dockerfile`, `scripts/hosted-migrate.mjs`, `deploy/antideploy/build-upload.mjs`, `website/scripts/upload-release.ts`, `electron-builder.yml`, both release manifests, and the three special migrations. `electron-builder.yml` writes `dist-desktop/RESTORA-Setup-${version}.exe`. No `RESTORA-Setup-1.0.0-rc.6.exe` is on disk. `psql`, `pg_dump`, and Docker are not installed. No database dump was found in the repository.

`scripts/ops/pg-upgrade-rehearsal.mjs` (untracked, not modified) is a synthetic drill. It refuses any database whose name does not contain `drill`, `test`, or `verify`, builds the 33-migration state, inserts fake outlets and tickets, then applies the pending migrations and checks the KOT counters, the cyclic defaults, and that existing orders stay untokened. Its own header says this does not replace a restored production copy. It was not run: there is no disposable database, and it is not the production-copy rehearsal.

The archive command, not run:

`node deploy/antideploy/build-upload.mjs --out <directory outside this repo> --ref 75a07a02b32e2f111b60505283b0b9cef573c048`

`--ref` reads that commit. It does not include the dirty Phase 1 files or the Phase 2 worktree. Do not pass `--worktree`.

The installer commands, not run, from a clean checkout of that commit once free RAM is at least 4 GB:

`npm run desktop:dist`

Then record size and SHA-256 of `dist-desktop/RESTORA-Setup-1.0.0-rc.6.exe`. Do not rename the RC.5 file. `website/scripts/upload-release.ts` refuses any file whose name, size, or SHA-256 differs from `website/src/site/release-manifest.json`. At `75a07a0` that manifest is still `1.0.0-rc.5` / `RESTORA-Setup-1.0.0-rc.5.exe`. Updating it, and `src/site/release-manifest.json`, requires a new commit. That commit is not authorized. Deploying `75a07a0` as it stands keeps `/download/windows` on RC.5 even if an RC.6 object is later placed in the bucket.

| Gate | Result |
|---|---|
| Approved commit and version | PASS |
| Required files at that commit | PASS |
| `RATE_LIMIT_STORE` name stored; other owner names kept | PASS (not in the running container until a deploy) |
| Eight migrations reviewed | PASS (review only) |
| Restored-copy rehearsal | BLOCKED — no backup client, no Docker, no restored database. Production was not used. |
| Hosted archive | NOT RUN — 2.46 GB free, threshold 4 GB |
| RC.6 installer | NOT RUN — same threshold. No RC.6 file exists. |
| Bucket upload | NOT RUN — nothing to upload, and the manifest still names RC.5 |
| Manifest points at RC.6 | NEEDS APPROVAL — a commit after the installer hash is known |
| Production deploy and production `migrate deploy` | NEEDS APPROVAL — not requested by the `RATE_LIMIT_STORE` approval |
| Live verification | NOT RUN |

Verdict: **DEPLOYMENT BLOCKED.**

## 9. Fast-track routes — 17 Nov, third pass

Free RAM at this pass: 1.87 GB. The hosted Next.js build does not have to run on this laptop. `build-upload.mjs` only packs the commit. Antideploy runs `npm ci` and `npm run build` inside its own image build. That pack was run and passed.

| Method | Local RAM | Feasible now | Recommended |
|---|---|---|---|
| Pack the source archive here, image built by Antideploy | Low (done) | Yes | Yes, for the cloud app |
| `next build` on this laptop | About 4 GB | No | No |
| Windows installer on this laptop | At least 4 GB | No | No |
| GitHub Actions `desktop` job (`windows-latest`, NSIS, artifact `restora-windows-x64`, 14 days) | Low | The workflow is in `.github/workflows/ci.yml` and the commit is `origin/phase1/qualification`. `gh` is not installed. The GitHub API for this repository returned 404 without credentials, so the run was not listed or started. | Yes, once Actions can be dispatched. Use `workflow_dispatch` with `scope=qualification` so the two macOS jobs are skipped. |
| A second Windows machine | Low here | None found | No |

Archive, not uploaded:

| Item | Value |
|---|---|
| Command | `node deploy/antideploy/build-upload.mjs --out <temp dir outside the repo> --ref 75a07a02b32e2f111b60505283b0b9cef573c048` |
| Result | PASS, exit 0, 0 secret or café-data problems |
| Source | commit `75a07a02b32e2f111b60505283b0b9cef573c048`, tree `15b8daf9fe5031a111ae4f963d05d2d63104eecc` |
| Files / unpacked bytes | 668 files, 9,572,717 bytes |
| Archive | `restora-upload.tgz`, 5,227,788 bytes |
| SHA-256 | `7eaa114f701ecc377e8018989a61f78f3de9c6c6aaa376c79f321a6628a1e79b` |
| Migrations in the pack | 41, newest `20261116100000_auth06_password_scheme_marker` |
| Top level | Dockerfile, src, public, prisma, scripts, package.json, package-lock.json, configs. No `.env`. |

The pack still contains the RC.5 download manifest, because that is what the approved commit contains. Deploying it does not publish an RC.6 installer.

PostgreSQL rehearsal remains BLOCKED. No client, no Docker, no restored copy. The synthetic script was not run. A future CI `postgres` job on an empty database would also be a synthetic drill, not a restored production copy.

Production deploy: NOT RUN. The release authorization in this session does not allow a deploy without a restored-copy rehearsal and a verified recoverable backup. Both are missing, so the upload was not sent.

## 10. Execution pass — safety gates

Archive re-checked on disk: 5,227,788 bytes, SHA-256 `7eaa114f701ecc377e8018989a61f78f3de9c6c6aaa376c79f321a6628a1e79b`. Match: PASS. It was not rebuilt and not uploaded.

Free RAM: 3.41 GB of 7.69 GB. Below the 4 GB line for `desktop:dist`. No installer build was started. `psql`, `pg_dump`, Docker, a PostgreSQL install, and `gh` are absent. No database dump was found under Documents. No second Windows machine is available from this session. GitHub Actions was not used.

Antideploy database read (no connection string printed): state `ready`, PostgreSQL 17.12, 14,819,328 bytes, 135 tables, source `provisioned`. The response has no backup or PITR field. `docs/operations/BACKUP_AND_DISASTER_RECOVERY.md` already records that no durable hosted backup is configured or verified. Owner secret names remain `AUTH_SECRET`, `PUBLIC_BASE_URL`, `RATE_LIMIT_STORE`. Recent deployments include `264e7bfe-8ec3-48d1-85af-205d70a644cb` with status `live`. No new deploy was sent.

| Mandatory gate | Result |
|---|---|
| Archive integrity | PASS |
| Restored-copy rehearsal of the eight migrations | BLOCKED. No restored copy, no PostgreSQL, no dump. Production was not used. |
| Recoverable production backup verified | FAIL as evidence. The platform response does not report one, and the operations record says none is verified. |
| RC.6 installer | NOT RUN. No Windows builder other than this laptop, and free RAM is under 4 GB. |
| Manifests updated to real RC.6 size and SHA-256 | NOT RUN. Those numbers do not exist. They were not invented. |
| Production deploy and production migrations | NOT RUN. Blocked by the rehearsal and the backup gate. |

Verdict: **DEPLOYMENT BLOCKED.** The live site is still the previous deployment. RC.5 was not renamed or deleted.

## 11. Backup and builder search

The public API catalog was scanned for backup, dump, snapshot, export, PITR, and restore. The only hit is `included.database.development.backups`: a database whose application has never gone live is not in the daily backup. There is no endpoint to create, download, list, or restore a backup. This application has gone live, so a platform-side daily backup may exist, and this session cannot retrieve it or prove it restores.

`pg_dump` is not installed. `C:\Program Files\PostgreSQL` and `C:\Program Files (x86)\PostgreSQL` are absent. Free RAM at this pass: 3.36 GB. The installer build was not started. The hosted archive was not rebuilt and was not uploaded.
