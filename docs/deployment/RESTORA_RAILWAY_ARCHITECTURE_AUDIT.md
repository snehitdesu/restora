# RESTORA on Railway — architecture audit

Audit date: 2026-11-14. Source: `feat/password-recovery` at `5c606f5` (worktree
`C:\Users\cheta\Documents\restora-worktrees\mega-engineering`), plus the Railway configuration added on top of it.
Every answer below cites the file it comes from. Nothing here was inferred from earlier plans.

## Repository state at audit start

| Item | Observed |
|---|---|
| Directory | `C:\Users\cheta\Documents\restora-worktrees\mega-engineering` (git worktree) |
| Branch | `feat/password-recovery` |
| HEAD | `5c606f59c0efc889db733381df48b5d45c92c8a9` |
| Remote | `origin` → `https://github.com/snehitdesu/restora.git` |
| Working tree | clean |
| Upstream | the branch's upstream is configured but `refs/remotes/origin/feat/password-recovery` is not fetched by this clone's refspec (see the fetch-refspec note); the push of 5c606f5 was reported by the previous session and not re-verified over the network here |
| Protected paths | `C:\Users\cheta\Documents\restora`, `%APPDATA%\Aharos`, `C:\Program Files\Aharos`, `C:\Users\cheta\RestoraTestVM`: not accessed |

## Answers

**1. What runs on Railway?** One Next.js 15 server that serves both the public website (`/`, `/product`,
`/download`) and the hosted restaurant app (`/login`, operator screens, `/api/*`). It is the same server that
already runs on Antideploy (`Dockerfile`, `deploy/antideploy/README.md`). The Electron desktop app is **not** deployed.

**2. Kind of application.** A Next.js server (`next start`), not a separate API. API routes live under
`src/app/api/**` and go through `src/server/api/router.ts`.

**3. Is Electron separate?** Yes. `desktop/` and `electron-builder.yml` build a Windows installer that packages its own
standalone Next server (`AHAROS_STANDALONE=1`, `.next-desktop`, `next.config.mjs`) on SQLite. The hosted image never
contains `desktop/` (`.dockerignore`, `deploy/railway/stage-source.mjs` allow-list).

**4. Which database?** PostgreSQL. `prisma/schema.prisma` is the SQLite schema (dev, tests, desktop);
`scripts/pg-schema.mjs` generates `prisma/postgres/schema.prisma` (provider `postgresql`, explicit decimal precision,
no desktop-only models). Builds use it when `PRISMA_CLIENT=postgresql` (`scripts/prisma-generate-for-target.mjs`).
The server reads `DATABASE_URL` only (no `directUrl` in the datasource).

**5. How do migrations run?** At container start, before the server: `node scripts/hosted-migrate.mjs` runs
`prisma migrate deploy --schema prisma/postgres/schema.prisma`, which applies the committed history in
`prisma/postgres/migrations` (39 migrations; newest `20261114180000_forecasting`). It never runs `db push`, `reset`
or a seed. A failure, or a history that Prisma reports as empty, stops the start. It retries only when the database
cannot be reached. Railway runs no migration command of its own.

**6. Uploaded files.** The hosted app has no file-upload endpoint (no `formData()`/multipart handler under
`src/app/api`). The only server-written files are background **exports** (CSV): `EXPORT_DIR`, or the OS temp
directory, unless `EXPORT_STORAGE=s3` (`src/server/services/exportStorageS3.ts`). On Railway's ephemeral disk, a local
export is lost at the next deploy or restart. Installer downloads use a private bucket on Antideploy only
(`/download/<target>`). On Railway that is unset, and the download buttons stay disabled.

**7. Authentication.** Email and password (bcrypt) plus staff PINs. The session is a signed token (`jose`, key
`AUTH_SECRET`) in an httpOnly, SameSite=Lax cookie that is `Secure` in production (`src/server/auth/cookies.ts`).
There is an idle timeout and step-up re-authentication. Mutating requests from a browser need a same-origin `Origin`
(`assertSameOrigin`, `src/server/api/router.ts`), which accepts `PUBLIC_BASE_URL` / `NEXT_PUBLIC_SITE_URL`. A linked
desktop uses per-device bearer credentials (`src/server/sync/*`; that feature is off in the desktop edition). There
is no public sign-up: the first Owner is created once with `npm run bootstrap:owner`.

**8. Health endpoints.** `src/app/api/health/route.ts` (process up and DB answers), `health/live` (liveness, no I/O),
`health/ready` (DB up, newest migration applied, append-only triggers present, not draining; 503 otherwise), and
`health/metrics` (bearer `METRICS_TOKEN`; 404 when unset). All are coarse: no version, configuration or error text.
Railway uses `/api/health/ready`.

**9. Mandatory variables.** `DATABASE_URL`, `AUTH_SECRET` (at least 32 characters, not the placeholder),
`RESTORA_DATABASE_ENVIRONMENT` (Railway, after this change), and `NEXT_PUBLIC_SITE_URL` (at build time, enforced by
`deploy/railway/Dockerfile`). See `RESTORA_RAILWAY_ENVIRONMENT_VARIABLES.md`. Startup validation is
`src/server/config/env.ts` `validateProductionEnv`, called from `src/instrumentation-node.ts`. The server refuses to
boot on any problem.

**10. Services that must run.** The app container and PostgreSQL. Nothing else: there is no Redis (rate limits are in
process with `RATE_LIMIT_STORE=memory`, or in the database), no queue (the outbox/maintenance worker runs inside
the process unless `VERCEL=1`), and no object store unless exports are switched to S3.

## Deployment-relevant findings and changes

| # | Finding | Action |
|---|---|---|
| A1 | The root `Dockerfile` copies the whole build context. Building from the GitHub repository (as Railway does) would put the real Coders' Cafe files (`prisma/coders-cafe/`: recipes, suppliers, GSTINs) into the image. The Antideploy path avoids this only because its uploader stages synthetic stand-ins. | Added `deploy/railway/Dockerfile`. Its first stage runs `deploy/railway/stage-source.mjs`: the Antideploy allow-list, synthetic stand-ins, and a scan for café values, secrets and env files that fails the build. Only that clean copy reaches the shipped stage. Tests: `tests/ops/railway-stage.test.ts`. |
| A2 | `NEXT_PUBLIC_SITE_URL` defaults to the Antideploy address in the root Dockerfile. A Railway build would compile the wrong canonical/same-origin address. | The Railway Dockerfile has no default and fails the build unless it is an `https://` URL. |
| A3 | The staging/production database-isolation guard (`databaseIsolationProblems`) recognised only Vercel. | Extended to Railway via `RAILWAY_ENVIRONMENT_NAME`: only `production` is production, every other environment is staging. Railway production also refuses mock and test-bank payment adapters. Tests in `tests/config/env-validation.test.ts`. |
| A4 | No Railway configuration existed (`railway.json`, `nixpacks.toml`: none). | Added `railway.json`: Dockerfile builder, `/api/health/ready` health check (300 s, which covers the first migration run), restart `ON_FAILURE` ×5, 1 replica. |
| A5 | CI (`.github/workflows/ci.yml`) runs on pushes and PRs to `main` and on manual dispatch. It does not deploy anywhere. | No change. Railway's GitHub integration deploys the branch (see the runbook). |
| A6 | `vercel.json` declares a Vercel cron. It is not used by Railway. The in-process worker runs on Railway. | No change. |
| A7 | Graceful shutdown: SIGTERM puts readiness at 503, drains in-flight API requests, then exits (`src/server/ops/lifecycle.ts`). | `railway.json` sets `drainingSeconds: 30`, which fits the default `SHUTDOWN_TIMEOUT_MS` of 25 s. |

## Not available in this session

- **Railway access.** No Railway CLI (`railway` not on PATH, no `~/.railway`), no `RAILWAY_TOKEN`/`RAILWAY_API_TOKEN`
  in the user environment, and the Chrome extension is not connected. So the existing Railway state (projects,
  services, environments) could **not** be inspected, and nothing was created. See `RESTORA_RAILWAY_STAGING_HANDOVER.md`.
- **Docker.** Not installed, so the image was not built locally. The equivalent stage was exercised with Node directly.
