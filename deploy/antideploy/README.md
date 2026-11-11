# Hosted RESTORA on Antideploy (website + restaurant app, one server)

One Next.js server serves the public website (`/`, `/product`, `/download`, ...) and the restaurant app (`/login`,
`/setup`, the operator screens, `/api/*`) at **https://restora-download.antideploy.app** (Antideploy application
`restora-website`, id `3c20882d-d927-43d8-8bcf-f8c372bb6419`). It is **not** the Windows desktop product: a healthy
hosted deployment says nothing about the desktop release, whose verdict is in `docs/engineering-master/`.

## What runs

| Part | Where |
|---|---|
| Image | `Dockerfile` at the repository root (Node 22, `npm ci`, `npm run build` with `PRISMA_CLIENT=postgresql`) |
| Start | `node scripts/hosted-migrate.mjs && next start -H 0.0.0.0 -p $PORT` |
| Migrations | `prisma migrate deploy --schema prisma/postgres/schema.prisma` on the database's **direct** endpoint (Prisma Migrate's advisory lock cannot live behind Neon's transaction pooler); committed history only, never `db push` |
| Database | the application's own Antideploy Postgres (Neon, Singapore). The platform sets `DATABASE_URL` (pooled) |
| Installer downloads | `/download/<target>` signs a 10-minute link to `releases/<version>/<file>` in the application's private bucket `app.files` (platform-set `AWS_*` / `BUCKET_NAME`). `RESTORA_DOWNLOAD_BASE_URL` must stay unset |
| Site address | `NEXT_PUBLIC_SITE_URL` is compiled in at build time (platform value, or the Dockerfile default) |

## Building the upload

```
node deploy/antideploy/build-upload.mjs --out <dir> --ref <commit>     # from a commit (preferred)
node deploy/antideploy/build-upload.mjs --out <dir> --worktree         # the working tree as it stands
```

The builder stages only what the image needs (`INCLUDE` in `build-upload.mjs`) from a git tree, puts the invented
stand-ins in `synthetic/` where the real Coders' Cafe files are (`prisma/coders-cafe/`: one restaurant's recipes,
suppliers, GSTINs, opening stock; the hosted edition never reads them, they only let the server type-check), and
**refuses** (exit 1, nothing written) if the staged files contain any value from the real café files, an environment
file, a database, a key or a secret-looking value, or exceed Antideploy's limits. Output: `restora-upload.tgz`,
`upload-manifest.json` (every file's size and SHA-256, the source tree id) and `stage/`. Never upload anything else, and
never put a `.env` in the upload: Antideploy imports one into the application's variables.

Two uploads built from the same commit have the same manifest; compare them to prove what was deployed.

## Deploying (owner approval required each time)

Account token: `~/.antideploy/config.json` (never print it). API contract: `GET https://antideploy.com/api/v1`.

1. `GET /api/v1/deployments?applicationId=<id>`: note the live deployment id (the rollback target).
2. `POST /api/v1/deploy?applicationId=<id>` with the archive as multipart field `archive`. Do not send `env`.
3. Poll `GET /api/v1/deployments/<taskId>` until `succeeded` or `failed`; read `error`, `failedStep`,
   `deployment.buildLog` / `runtimeLog`, `security`.
4. Verify from outside: the pages, `/download/windows` (302 to a signed link, `Cache-Control: no-store`; never print the
   link), `/api/health` and `/api/health/ready` (`database: up`, `migrations: ok`), `/login`, protected routes.

Releases are not zero-downtime on Antideploy: if a new version does not start, the site (and the installer download)
is down until a working version is deployed. A failed build or migration never goes live.

## Rollback

`POST /api/v1/rollback` with `{"applicationId":"<id>","deploymentId":"<previous live deployment>"}` rebuilds that
version from its stored source (as long as a deploy, about 5 minutes); watch it like a deploy and verify the download
again. The database and the bucket are not touched by a rollback. The website-only deployment
`a8455bf4-5888-4864-88bd-9e8b3b7d879b` needs no database.

## Variables (names only; values live in Antideploy's encrypted store)

| Name | Set by | Notes |
|---|---|---|
| `DATABASE_URL`, `PG*` | platform | pooled endpoint; never copy into secrets |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `BUCKET_NAME` (+ `S3_*` spellings) | platform | the private release bucket |
| `NEXT_PUBLIC_SITE_URL` and the other address variables | platform | also the Dockerfile default |
| `AUTH_SECRET` | owner (via `PUT /api/v1/secrets`) | at least 32 characters; the server refuses to start otherwise |
| `PUBLIC_BASE_URL` | owner | `https://restora-download.antideploy.app`: QR codes, invitation and reset links |
| `RESTORA_DOWNLOAD_BASE_URL` | nobody | must stay unset (it would replace the private bucket) |

## First Owner

The hosted app has no sign-up page. The first Owner is created once, on the empty database, with
`npm run bootstrap:owner` (`scripts/bootstrap-owner.ts`; refuses if any organization or user exists; never prints the
password) from a checkout whose `.env` holds the database variables written by
`GET /api/v1/database/env?applicationId=<id>` (redirect into the file, never print it). Only the owner decides when,
with which name and e-mail, and types the password.

## Known limits of the hosted deployment

- Background exports are written to the container's disk (`EXPORT_DIR` unset: the OS temp directory). Antideploy
  erases that disk on every deploy and the app sleeps when idle, so an export must be downloaded soon after it is made;
  a later download can fail. Durable export storage (the bucket) is not implemented.
- The app sleeps when idle: the first request after a quiet spell takes several seconds, including the migration check.
- One instance: rate limits are counted in memory per process (fine for one instance).
- Client IPs for per-IP limits come from `X-Forwarded-For` with `TRUSTED_PROXY_HOPS=1` (default); behind Antideploy's
  proxies that may be the proxy's address. The per-account limits are unaffected.
- No email delivery is configured (password resets are issued by a manager), no online payment provider (SBI UPI is not
  implemented), no printers or cash drawers (desktop only).
