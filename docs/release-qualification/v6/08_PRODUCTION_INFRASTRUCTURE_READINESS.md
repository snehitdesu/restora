# 08 — Production infrastructure readiness

Audit sources:

- repository code at `4e181ea`;
- `deploy/antideploy/README.md` and `docs/deployment/ANTIDEPLOY_DEPLOY_LOG_2026-11-17.md`;
- the Railway record of 2026-11-14.

**No provider API or console was read live in this audit.**

## 1. Environments

| Environment | Host | Database | Code | Status |
|---|---|---|---|---|
| Development | This laptop | SQLite; disposable PostgreSQL only with approval | Any | — |
| Staging | Railway `RESTORA` / `staging`, `https://restora-app-staging.up.railway.app` | Railway PostgreSQL `restora-staging-db` (no public proxy) | `561f2f6` (2026-11-14) | Live then (smoke 17/17); **older than RC.6** |
| Production | Antideploy `restora-website` (`3c20882d-…`), `https://restora-download.antideploy.app` | Neon PostgreSQL 17, 33 migrations applied | `872fefe` (2026-11-12 record) | Live per last record; **first Owner not yet created**; no data |

**Staging cannot reach production by construction.** They are different providers and different databases. In code,
the RC.6 guard (`src/server/config/database-environment.mjs`, run by `hosted-migrate.mjs` **before** migrating) refuses
a staging server whose `DATABASE_URL` or `DIRECT_DATABASE_URL` host equals `PRODUCTION_DATABASE_HOST`.

## 2. Findings

| ID | Finding | Class |
|---|---|---|
| INF-01 | **Missing production variables for RC.6.** On a PostgreSQL production server with no platform variable (Antideploy), RC.6 requires `RESTORA_DEPLOYMENT_ENVIRONMENT=production`, `RESTORA_DATABASE_ENVIRONMENT` and `PRODUCTION_DATABASE_HOST` (`da97372`). Antideploy has only `AUTH_SECRET`, `PUBLIC_BASE_URL`, `RATE_LIMIT_STORE` (2026-11-17 log). Without them `hosted-migrate.mjs` exits non-zero and `next start` never runs | **P0** |
| INF-02 | **Migration ordering on Antideploy.** The platform runs its **own** `prisma migrate deploy` step before releasing the container (2026-11-11 finding). That step does **not** run our environment guard. With INF-01 unresolved, the platform could apply the 8 migrations and then the container would refuse to start. A release failure leaves **nothing serving** (Antideploy behaviour), with the database already at 41 | **P0** |
| INF-03 | Antideploy is not zero-downtime, and the Free plan allows one live app. No pre-production slot exists on that provider; staging is on Railway | P1 (accept or upgrade the plan: billing is an owner decision) |
| INF-04 | No scheduler on Antideploy or Railway for `/api/cron/*`. The in-process worker covers maintenance; durable exports need a bucket and a scheduler | P1 |
| INF-05 | Backups: Neon's provider-side point-in-time restore is **unverified** for this plan. No `pg_dump` client exists on this laptop. The CI drill is synthetic | **P0** before running the 8 migrations |
| INF-06 | Monitoring: logs only (the Antideploy API returns the last 100 lines). No uptime check, alerting or error tracker | P1 |
| INF-07 | The container ran as root up to `872fefe`; RC.6 runs as `node` (`70624ab`) | Fixed in RC.6 |
| INF-08 | This laptop's network: WARP cuts large uploads; the Wi-Fi DNS refuses the Neon bucket host | Operational note |
| INF-09 | The hosted DB has no Owner. Hosted Owner bootstrap (B-01) is still open | P1 (blocks the pilot, not the deploy) |

## 3. Security controls present in code (RC.6)

| Control | Implementation |
|---|---|
| TLS | Platform-terminated (Antideploy, Railway). `Secure` cookies in production |
| Trusted proxies | `TRUSTED_PROXY_HOPS` |
| CORS / CSRF | `src/server/api/originPolicy.ts`: same-origin checks for mutating requests |
| Sessions | Opaque, hashed at rest, TTL `SESSION_TTL_SECONDS`; revoke everywhere |
| Rate limiting | Database-backed, fail-closed |
| Secrets in the image | `build-upload.mjs` is an allow-list with a secret scan; it refuses `.env` files, keys, tokens and real café data |
| DB connections | Migrations use the direct (non-pooler) endpoint. Pooler and pgbouncer hosts are refused for migrate |

## 4. Production environment checklist (each item an owner action or approval)

| # | Item | Status |
|---|---|---|
| E-1 | `RESTORA_DEPLOYMENT_ENVIRONMENT=production` set on Antideploy | **Not set**: A-11 |
| E-2 | `RESTORA_DATABASE_ENVIRONMENT` set (value per `database-environment.mjs`: production) | **Not set**: A-11 |
| E-3 | `PRODUCTION_DATABASE_HOST` = the Neon direct host name (a label, not a secret) | **Not set**: A-11 |
| E-4 | `RATE_LIMIT_STORE=database` | Set 2026-11-17; reaches the container on the next deploy |
| E-5 | `AUTH_SECRET` (≥ minimum length, not the placeholder), `PUBLIC_BASE_URL` | Set |
| E-6 | `CRON_SECRET` if any scheduler is added | Not set (no scheduler) |
| E-7 | A provider backup and point-in-time restore confirmed, with retention known | **Unverified** |
| E-8 | Uptime monitor on `/api/health/ready` | None |
| E-9 | Staging on Railway updated to the RC.7 commit and smoke-tested | Pending |
| E-10 | `RESTORA_DATABASE_ENVIRONMENT` on Railway staging matches `staging` | Set at `561f2f6`; re-check |
