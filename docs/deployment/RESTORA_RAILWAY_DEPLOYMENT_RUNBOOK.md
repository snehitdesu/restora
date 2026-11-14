# RESTORA on Railway — staging deployment runbook

Scope: **staging only.** Project `RESTORA`, environment `staging`, services `restora-app` (this repository) and
`restora-staging-db` (PostgreSQL). Source: `snehitdesu/restora`, branch `feat/password-recovery`. Production on
Railway is out of scope and needs separate written authorization. The Antideploy deployment (`restora-website`) is a
different platform and is not touched by anything here.

## What the repository provides

| File | Role |
|---|---|
| `railway.json` | Config-as-code that Railway reads from the repo root. Builder `DOCKERFILE` at `deploy/railway/Dockerfile`; health check `/api/health/ready` (300 s); restart `ON_FAILURE` ×5; 1 replica; 30 s overlap and draining. |
| `deploy/railway/Dockerfile` | Stage 1 `source`: `stage-source.mjs` (allow-list, synthetic café stand-ins, café-data and secret scan; the build fails on any finding). Stage 2 `app`: `npm ci`, `npm run build` with `PRISMA_CLIENT=postgresql`, then CMD `hosted-migrate.mjs && next start -H 0.0.0.0 -p $PORT`. |
| `deploy/railway/stage-source.mjs` | See above; tests in `tests/ops/railway-stage.test.ts`. |
| `deploy/railway/smoke.mjs` | Read-only, anonymous post-deploy smoke test; tests in `tests/ops/railway-smoke.test.ts`. |
| `src/server/config/env.ts` | Refuses to boot on Railway unless `RESTORA_DATABASE_ENVIRONMENT` matches the environment (`production` only in the environment named `production`), and refuses the production DB host on staging. |

Build facts: Node 22 (`node:22-bookworm-slim`), npm (`package-lock.json`), Next.js 15.5, Prisma 6. The output is
`.next/` inside the image, and the port comes from `$PORT`. The container runs as **root**, like the Antideploy image
(no `USER` line). Running as the non-root `node` user is a hardening follow-up, logged as a security gate in the
handover.

## One-time setup (owner, in the Railway dashboard or CLI)

Prerequisites: a Railway account whose plan allows two services. Trial credit or Hobby is enough; **any paid upgrade
needs the owner's approval.** Railway's GitHub app also needs access to `snehitdesu/restora`.

1. **Project.** Create (or reuse) project `RESTORA`. Railway creates a `production` environment by default. Leave it
   **empty**: no services are deployed there.
2. **Environment.** Create environment `staging`. Do the rest of this list in `staging` only.
3. **Database.** + New → Database → PostgreSQL. Rename it `restora-staging-db`. Do not enable the TCP proxy (public
   networking).
4. **App service.** + New → GitHub Repo → `snehitdesu/restora`. Rename it `restora-app`. Then, under Settings:
   - Source → Branch: `feat/password-recovery`. Root directory: `/` (empty). Optionally enable "Wait for CI".
   - Build and deploy settings: **set them on the service.** Railway has deprecated config-as-code, and new services do not
     read `railway.json`. Without the setting, Railway builds the root (Antideploy) `Dockerfile` and skips `stage-source`.
     Set Dockerfile path `deploy/railway/Dockerfile`, health check `/api/health/ready` (300 s), restart `ON_FAILURE` ×5,
     overlap and draining 30 s, matching `railway.json`. Check the build log for `stage-source:` before trusting a build.
   - Networking → Generate Domain. This must happen **before** the first build, so `RAILWAY_PUBLIC_DOMAIN` exists for
     `NEXT_PUBLIC_SITE_URL`.
5. **Variables** on `restora-app` (staging). Names and sources are in `RESTORA_RAILWAY_ENVIRONMENT_VARIABLES.md`.
   Minimum:
   ```
   DATABASE_URL=${{restora-staging-db.DATABASE_URL}}
   RESTORA_DATABASE_ENVIRONMENT=staging
   NEXT_PUBLIC_SITE_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
   PUBLIC_BASE_URL=https://${{RAILWAY_PUBLIC_DOMAIN}}
   PAYMENT_PROVIDER=sbi_upi
   AUTH_SECRET=<fresh: openssl rand -base64 48>
   INTEGRATION_SECRETS_KEY=<fresh: openssl rand -base64 48>
   ```
   Generate the two secrets on the machine that pastes them; never reuse another environment's values.
6. **Deploy.** Railway deploys when the service is connected and on every push to the branch. Watch the build log for
   `stage-source: … files … café markers checked`, then the deploy log for `hosted-migrate: migrations are up to date`.
7. **First Owner** (synthetic). See `RESTORA_RAILWAY_DATABASE_SETUP.md` → Initial data.
8. **Smoke test.** `node deploy/railway/smoke.mjs https://<domain>`; record the output in
   `RESTORA_RAILWAY_STAGING_SMOKE_TESTS.md`.

CLI equivalent, after `railway login` (interactive, done by the owner):

```
railway init --name RESTORA            # or: railway link (existing project)
railway environment new staging        # then: railway environment staging
railway add --database postgres        # rename to restora-staging-db in the dashboard
railway add --repo snehitdesu/restora --service restora-app
railway variables --service restora-app --set "RESTORA_DATABASE_ENVIRONMENT=staging" ...
railway domain --service restora-app
railway logs --service restora-app --deployment
```

(Check each command against `railway --help` for the installed CLI version before use.)

## Verifying the target before each deploy

`railway status` (or the dashboard header) must show project `RESTORA`, environment **`staging`** and service
`restora-app`. The service's `DATABASE_URL` must reference `restora-staging-db` (staging). An app that is accidentally
pointed at another environment's database refuses to boot only if `PRODUCTION_DATABASE_HOST` is set, so check the
reference by eye as well.

## Routine deploys

Push to `feat/password-recovery` → Railway builds and runs the health check. Only after `/api/health/ready` returns
200 does it switch traffic (`overlapSeconds: 30`). A failed build, failed migration or failed health check leaves the
previous deployment serving.

## Rollback

Dashboard → `restora-app` → Deployments → a previous successful deployment → **Redeploy** (or `railway redeploy`).
Migrations are additive and are **not** rolled back. An older image whose `EXPECTED_MIGRATION` is older than the
database still reports ready, because readiness checks that its own expected migration is applied, not that it is
the newest. Never "fix" a failed migration with `db push` or `reset`. Mark it with `prisma migrate resolve` only
after diagnosing it, and only on staging.

## Diagnosing failures

| Symptom | Where | Typical cause |
|---|---|---|
| Build fails at `stage-source` | build log | a café value, env file or secret entered an allow-listed path. Remove it from the repo; never weaken the scan. |
| Build fails: `NEXT_PUBLIC_SITE_URL must be set` | build log | variable missing, or no generated domain yet |
| Deploy log `Invalid production environment configuration` | deploy log | a missing or wrong variable (the message names it, never the value) |
| `hosted-migrate: database not reachable` | deploy log | `DATABASE_URL` not referencing the staging DB, or private networking not ready; it retries twice |
| Health check timeout | deploy events | migrations still running (first boot) or failing; read the deploy log |

## Things this runbook deliberately does not do

It does not deploy to Railway `production`, connect `main`, enable public DB access, set payment, e-mail or partner
credentials, seed demo data (`ALLOW_DEMO_SEED`), or copy any data from Antideploy or a desktop install.
