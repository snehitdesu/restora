# RESTORA on Railway — staging handover (2026-11-14)

## Verdict

**Railway staging deployment: BLOCKED. Repository side: READY.** This session had no Railway access: no CLI, no
token, no logged-in CLI profile, and the Chrome extension was not connected. So no Railway project, environment,
service, database, variable or deployment was inspected or created. Everything that does not need Railway was done
and verified locally. Owner actions are in the "Unblocking" section below.

| Item | State |
|---|---|
| Railway project / environment | `RESTORA` / `staging`: **not created, not inspected** |
| Services | `restora-app`, `restora-staging-db`: **not created** |
| Deployment URL | none |
| Deployed commit | none |
| Repository / branch | `snehitdesu/restora` / `feat/password-recovery` (Railway config committed on top of `5c606f5`) |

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

## Unblocking (owner actions)

1. Make Railway reachable from this PC. Either:
   - install the Railway CLI (`npm i -g @railway/cli`; a new global tool, needs your approval) and run
     `! railway login`; or
   - create an **account** API token in Railway → Account → Tokens, and set it as user variable
     `RAILWAY_API_TOKEN` (never paste it into chat); or
   - connect the Claude Chrome extension while logged in to railway.com.
2. Confirm the plan: trial or Hobby credit covers two small services. Approve any upgrade explicitly.
3. Push `feat/password-recovery` so Railway can see `railway.json`. The Railway commit `334d703` was committed locally
   and **not pushed**, because no Railway service existed to deploy it. Ask Claude to push it, or run `git push origin feat/password-recovery`.
4. Then the remaining phases run as written in `RESTORA_RAILWAY_DEPLOYMENT_RUNBOOK.md` steps 1–8.
   Creating the first (synthetic) Owner needs you to type the password.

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
