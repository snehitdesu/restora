# RESTORA on Railway — staging handover (2026-11-14)

## Verdict

**Railway staging: DEPLOYED AND VERIFIED (2026-11-14, 06:19 UTC). GitHub auto-deploy: NOT CONNECTED.**
The first session had no Railway access (history in git). In the second session the owner's `railway login` and the
Railway MCP made the work below possible.

| Item | State |
|---|---|
| Workspace | `snehitdesu's Projects` (`a28543c8-6305-4837-b828-18969d9d39e1`), Railway user `snehitdesu` |
| Project | `RESTORA` `362ed249-246f-4b10-947f-64861513ab53`. Its only environment is `staging` `ef6bbb98-ab58-4b5c-8e6b-a0a8deb6423e`. No `production` environment exists |
| App service | `restora-app` `ee8669e0-0021-49a7-b9b4-b533ab87f446` |
| Database | `restora-staging-db` (PostgreSQL) `b18b3e54-10be-44bc-af0f-1f22f2772f90`, private network only (no TCP proxy) |
| URL | https://restora-app-staging.up.railway.app (target port 3000) |
| Deployment | `205d86da-1b9b-4512-ba98-ba1278aa513c`: SUCCESS |
| Deployed commit | `561f2f6` (`feat/password-recovery`, same as `origin`), uploaded as a `git archive` snapshot with `railway up` |
| Smoke test | `deploy/railway/smoke.mjs` against the live URL: **17/17 passed** |
| Unrelated project | `caring-love` (empty `production` env) was not touched |

### Why the snapshot upload instead of GitHub

`snehitdesu/restora` is **private**. Railway's GitHub *identity* link exists (provider `github`, user `snehitdesu`;
that is the "Authorized OAuth App" GitHub shows). But the **Railway App (GitHub App, slug `railway-app`) is not
installed** on the account. Railway's `githubRepos`, `githubWritableScopes` and `gitHubRepoAccessAvailable`
queries all return "Not Authorized", so Railway can list no repositories. A private repository is only visible to
Railway through an installation of that app. The app itself exists (`api.github.com/apps/railway-app` → 200).

Owner action (one-time). Open https://github.com/apps/railway-app/installations/new (the link in Railway's docs,
"Deploying from a GitHub repo"), signed in to GitHub as `snehitdesu`, choose the `snehitdesu` account, choose
**Only select repositories → `restora`**, and click Install. After that, connect the source:
`connect-service-source` with repo `snehitdesu/restora`, branch `feat/password-recovery` (or the dashboard:
restora-app → Settings → Source). Then restore the watch patterns from `railway.json` on the service.

### Service settings are set on the service, not read from railway.json

Railway has deprecated config-as-code, and **new services cannot opt in to `railway.json`**. The first upload was
built with Railpack's auto-detected **root** `Dockerfile` (the Antideploy image), with no `stage-source` stage.
That build failed at type check and shipped nothing. So the values from `railway.json` were set directly on
`restora-app` (staging): Dockerfile path `deploy/railway/Dockerfile`, health check `/api/health/ready` (300 s),
restart `ON_FAILURE` ×5, overlap 30 s, draining 30 s, 1 replica. Watch patterns are **empty**: with an identical
snapshot they made Railway skip the deployment (`SKIPPED`). Restore them once the GitHub source is connected.
`railway.json` stays in the repository as the reference. If a setting changes, change it in both places.
Railway's own migration path is IaC (`.railway/railway.ts`). That is a follow-up, not done here.

### Variables (restora-app, staging; names only)

`DATABASE_URL=${{restora-staging-db.DATABASE_URL}}` (resolves to `postgres.railway.internal`),
`RESTORA_DATABASE_ENVIRONMENT=staging`, `NEXT_PUBLIC_SITE_URL` and `PUBLIC_BASE_URL` =
`https://${{RAILWAY_PUBLIC_DOMAIN}}`, `PAYMENT_PROVIDER=sbi_upi` (disabled state), `TRUSTED_PROXY_HOPS=1`,
`RATE_LIMIT_STORE=memory`, `PORT=3000` (pinned to match the domain's target port). `AUTH_SECRET` and
`INTEGRATION_SECRETS_KEY` were generated fresh for staging (48 random bytes, base64), piped into Railway by stdin,
and never printed or stored anywhere else. External credentials (Resend, SBI UPI, S3 export bucket, alert webhook,
metrics token) are **not set**. The boot log names each one as a warning.

## Intended architecture (implemented in the repository)

```
GitHub feat/password-recovery ──push──▶ Railway "RESTORA" / env "staging"
                                         ├─ restora-app  (deploy/railway/Dockerfile via railway.json)
                                         │    start: hosted-migrate.mjs (prisma migrate deploy) → next start 0.0.0.0:$PORT
                                         │    health: /api/health/ready
                                         └─ restora-staging-db (PostgreSQL, private network only)
                                              ▲ DATABASE_URL = ${{restora-staging-db.DATABASE_URL}}
Railway env "production": left empty (out of scope).  Desktop (Electron/SQLite): not deployed; unaffected.
```

## Changes made

| File | Change |
|---|---|
| `railway.json` | new: Dockerfile builder, health check, restart policy, 1 replica, overlap and draining |
| `deploy/railway/Dockerfile` | new: three stages. The clean source stage keeps the real Coders' Cafe files out of the shipped image. `NEXT_PUBLIC_SITE_URL` is required at build. Migrate, then serve on `$PORT`. |
| `deploy/railway/stage-source.mjs` | new: allow-list copy, synthetic stand-ins, café-data, secret and env-file scan that fails the build |
| `deploy/railway/smoke.mjs` | new: read-only anonymous staging smoke test (16 checks) |
| `deploy/antideploy/build-upload.mjs` | patterns and `SYNTHETIC_DIR` exported for reuse; Antideploy behaviour unchanged (its 7 tests pass) |
| `src/server/config/env.ts` | the database-isolation guard now covers Railway (`RAILWAY_ENVIRONMENT_NAME`); Railway `production` refuses mock and test-bank payment adapters |
| `tests/config/env-validation.test.ts` | +5 Railway isolation tests |
| `tests/ops/railway-stage.test.ts`, `tests/ops/railway-smoke.test.ts` | new (4 + 2 tests) |
| `.gitattributes` | `deploy/railway/Dockerfile` kept LF |
| `docs/deployment/RESTORA_RAILWAY_*.md` | the six documents |

## Verification evidence (local, this session)

| Check | Result | Evidence |
|---|---|---|
| Repository state | PASS | worktree `mega-engineering`, branch `feat/password-recovery`, HEAD `5c606f5`, clean at start |
| Targeted tests | PASS | env-validation 22, infrastructure 27, railway-stage 4, railway-smoke 2, hosted-package 7, hosted-migrate 7: all passed |
| Typecheck / lint | PASS | `tsc --noEmit` exit 0; eslint on the changed files exit 0 |
| Stage (clean source) | PASS | 663 files, 276 café markers checked, 0 findings; the stand-ins replace the real files |
| PostgreSQL production build of the staged tree | PASS | fresh `npm ci` + `npm run build` (`PRISMA_CLIENT=postgresql`) in a scratch copy, exit 0, 4 min 12 s. Docker itself is not installed, so the image was **not** built. |
| Boot guard | PASS | built server with `RAILWAY_ENVIRONMENT_NAME=staging` and no declaration: logs `refusing to start … RESTORA_DATABASE_ENVIRONMENT is required … (expected "staging" for Railway staging)` |
| Boot with valid staging config | PASS | binds `$PORT`. `live` 200; `health` 503 `db: down` and `ready` 503 (unreachable test DB); `metrics` 404; anonymous `/api/auth/me` 401; `/dashboard` 307 → `/login`; no host or connection string in any response |
| Migration fail-closed | PASS | `hosted-migrate.mjs` against an unreachable DB: `failed (exit 1); the server is not started` |
| Railway build / startup / health / PostgreSQL / migrations / HTTPS / smoke tests | NOT RUN | no Railway access |
| Full SQLite suite / full browser suite | NOT RUN | only the targeted suites above were run; the historical 3,656/191+1 results are not re-verified here |

Observation: when startup validation fails, `next start` logs the fatal error but the process keeps running without
serving. On Railway that fails the health check, so the deployment is not promoted, but the container is not
restarted with a clear exit. This is existing behaviour, shared with Antideploy, and was not changed here.

## Remaining owner actions

1. Install the Railway GitHub App on `snehitdesu` with access to `restora` (see the Verdict section). Until then,
   pushes do **not** deploy. A redeploy means another `git archive` + `railway up` of a pushed commit.
2. Create the first (synthetic) Owner (`RESTORA_RAILWAY_DATABASE_SETUP.md` → Initial data). You type the password.
3. Decide on paid or external items: an export bucket, Resend, and a plan beyond trial credit.

## External dependencies

| Integration | Status |
|---|---|
| SBI UPI | Disabled; not implemented; waiting for SBI's specification and UAT. Staging: `PAYMENT_PROVIDER=sbi_upi` → "unavailable" |
| Razorpay | Retired / increment 15 excluded; no keys on staging |
| Resend (reset e-mail) | Blocked by external credentials; managers issue reset links |
| Petpooja, Zomato/Swiggy, Google Sheets, WhatsApp | Mock or not integrated; unset |
| Export object storage (S3-compatible) | Implemented (increment 14); not configured, as it needs a bucket (cost decision) |
| Installer downloads | Antideploy bucket only; disabled on Railway |
| Multi-outlet | Deferred; not added |

## Hybrid desktop-cloud compatibility

| Behaviour | Status |
|---|---|
| Hosted app on PostgreSQL (multi-device via browser) | Verified locally (build and boot); not verified on Railway |
| Desktop offline-first on SQLite | Unaffected (no desktop code changed); not re-tested here |
| Desktop ↔ cloud pairing and online-order mirror (`src/server/sync/*`) | Built, **switched off in the desktop edition** (`docs/cloud-sync-status.md`); not tested against Railway |
| Sync V2, offline catch-up, two-way conflict handling | **Not built.** Sync V2 numbering decision still open. Not qualified. |
| Idempotent pushes / retries | Implemented for the three mirrored-order actions (stable operation ids); not tested against Railway |
| Version compatibility desktop ↔ hosted | Unverified |

## Backup, storage and recovery

- PostgreSQL: Railway's backups for database volumes depend on the plan. They were not configured or inspected
  (no access). **No restore test has been performed.** The repository's own `scripts/ops/pg-backup.mjs`
  (encrypted dumps) needs a scheduler and storage outside the container, and is not set up for Railway.
- Files: only exports are written. Without `EXPORT_STORAGE=s3` they are lost at every redeploy or restart.
  Acceptable for staging; must be resolved before production.
- Disaster recovery: **NOT VERIFIED.**

## CI/CD

GitHub Actions (`.github/workflows/ci.yml`) runs on pushes and PRs to `main` and on manual dispatch, with SQLite and
PostgreSQL 16 jobs. It is unchanged. Railway deploys `feat/password-recovery` to staging through its GitHub
integration. "Wait for CI" only helps if CI runs on that branch, which it does not on push today. `main` is not
connected to any Railway environment, and production auto-deploy is not enabled.

## Rollback

Railway → `restora-app` → Deployments → a previous deployment → Redeploy. Migrations are additive and are not rolled
back (see the runbook). The Antideploy deployment is unaffected by anything here.

## Remaining production-readiness gates

Railway staging deployed and smoke-tested; restore test; durable export storage; non-root container user;
production secrets and an isolated production DB with `PRODUCTION_DATABASE_HOST`; Resend or another e-mail provider;
SBI UPI (external); Sync V2 decision; full SQLite and browser suites re-run on the final tree; the existing V6
external gates (hardware, Better Auth gate B, signing). **Production readiness: NOT READY.**
