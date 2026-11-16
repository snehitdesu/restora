# Production environment audit (hosted)

| | |
|---|---|
| Date | 2026-11-16 |
| Source of truth | `src/server/config/env.ts` (`validateProductionEnv`, `productionEnvWarnings`, `hostedDeployment`, `sharedRateLimitDeployment`, `databaseIsolationProblems`) |
| Full variable reference | `docs/production-infrastructure.md` §2, `.env.example`, `docs/deployment/RESTORA_RAILWAY_ENVIRONMENT_VARIABLES.md`, `deploy/antideploy/README.md` (not duplicated here) |
| Live values | **Not read.** No hosting API or dashboard was accessed in this session; no secret value appears in this document |

## 1. Release-critical variables

"Refused" means `validateProductionEnv` throws at start-up (`NODE_ENV=production`), so the server does not start and
logs the problem names without values.

| Name | Purpose | Req. | Validation / failure | Secret | Rotation |
|---|---|---|---|---|---|
| `DATABASE_URL` | PostgreSQL (hosted) / SQLite (desktop) | Yes | Missing → Prisma fails at boot; readiness `down` | **Secret** | Provider console → update host secret → redeploy |
| `DIRECT_DATABASE_URL` | Non-pooler endpoint for `hosted-migrate.mjs` | When `DATABASE_URL` is a non-Neon pooler | Pooler without direct endpoint → migration refused, server not started | **Secret** | As above |
| `AUTH_SECRET` | Keys sign-in log reference and integration-secret fallback (sessions do **not** depend on it: `tests/auth/auth-secret-rotation.test.ts`) | Yes | Missing / dev placeholder / < 32 chars → refused | **Secret** | Change + redeploy. Sessions survive. Integration secrets become unreadable **unless** `INTEGRATION_SECRETS_KEY` is set |
| `INTEGRATION_SECRETS_KEY` | AES-256-GCM key for stored integration secrets | Recommended | < 32 chars → refused; unset → warning | **Secret** | Rotation makes stored tenant secrets unreadable; re-enter them |
| `RATE_LIMIT_STORE` | `memory` / `database` | **`database` required** on hosted production and on any PostgreSQL production server (Antideploy, self-hosted) | Other value → refused; not `database` on production → refused (AUTH-03); staging must set it explicitly | No | — |
| `TRUSTED_PROXY_HOPS` | X-Forwarded-For / X-Forwarded-Host entries trusted from the right | Default 1 | Integer 1–10, else refused | No | — |
| `PUBLIC_BASE_URL` | Public https origin (QR links, reset links, Origin checks behind proxies) | Strongly recommended | Not https → refused; unset → warning | No | — |
| `RESTORA_DATABASE_ENVIRONMENT` / `PRODUCTION_DATABASE_HOST` | Staging ≠ production isolation | Required on Vercel / Railway | Mismatch → refused | No (labels) | — |
| `CRON_SECRET` | Bearer for `/api/cron/*` | Required with `VERCEL=1`; needed for any external scheduler | Placeholder → refused | **Secret** | Update host + scheduler together |
| `PAYMENT_PROVIDER` etc. | Integrations | — | `mock` / dev webhook secrets refused unless `ALLOW_MOCK_PROVIDERS=true` | Webhook secrets are **secret** | Per provider |
| `METRICS_TOKEN` | Bearer for `/api/health/metrics` | Optional | Set and < 24 chars → refused; unset → endpoint disabled (404) + warning | **Secret** | Update host + scraper |
| `ALERT_WEBHOOK_URL` | Alert delivery | Optional | Not https → refused | **Secret** (URL embeds a token) | Rotate at the receiver |
| `BACKUP_STATUS_FILE` / `BACKUP_MAX_AGE_HOURS` | Backup freshness alert | Optional | — | No | — |
| `EXPORT_STORAGE=s3` + `EXPORT_S3_*` | Durable exports | Optional | Partial set → warning ("exports will fail until the bucket is fully configured"), **not** refused; unset → warning (exports on local disk, lost on redeploy) | Keys are **secret** | Provider console |

## 2. Antideploy (live production target) — status

| Requirement | Evidence | Status |
|---|---|---|
| `RATE_LIMIT_STORE=database` | Runbook corrected (`deploy/antideploy/README.md`); the live env was not read | **BLOCKED: Owner sets it before the next deploy** (otherwise the new build refuses to start) |
| `TRUSTED_PROXY_HOPS` from real topology | No deployed endpoint reflects forwarded headers; Antideploy's proxy chain is not documented in the repo | **BLOCKED** (Q3). Do not assume 1 |
| `PUBLIC_BASE_URL` = public https origin | Not read | **NOT VERIFIED**. Owner sets it; it also removes the dependence on forwarded hosts for sign-in |
| HTTPS + secure cookie | Platform terminates TLS (not measured); cookie `Secure` in production (code) | NOT VERIFIED at the live edge |
| Spoofed `X-Forwarded-For` rejected | Code: right-most N entries only (`clientIp`); unit tests in `api/security` | Code PASS; live NOT RUN |
| Distinct clients → distinct rate-limit identities | Depends on the hop count | BLOCKED with Q3 |

### How to establish `TRUSTED_PROXY_HOPS` (needs approval: it is a deployment)

1. Obtain Antideploy's documented proxy chain (support / docs). If it states the number of proxies that **append** to
   `X-Forwarded-For`, use that.
2. Otherwise deploy to **staging** a build with a temporary, authenticated diagnostic that logs the raw
   `X-Forwarded-For` / `X-Forwarded-Host` / `Forwarded` chain for a request whose client IP is known. Count the entries
   appended after the known client IP. Remove the diagnostic. Record the evidence (no IPs of real customers).
3. Verify: two clients from different networks → different `login-ip` keys; a request with a forged
   `X-Forwarded-For: 1.2.3.4` → the resolved IP is still the real one.

## 3. Startup-failure behaviour

Verified by tests (`tests/config/env-validation.test.ts`, `tests/api/rate-limit-store.test.ts`): missing / unsafe
production configuration throws a single error listing problem **names**, never values, before the server accepts a
request. `hosted-migrate.mjs` runs before `next start` and stops the start on any migration failure, with URLs masked.

## 4. Open actions

| # | Action | Owner | Blocks |
|---|---|---|---|
| E1 | Set `RATE_LIMIT_STORE=database` on Antideploy | Owner | Production deploy |
| E2 | Provide / measure the proxy chain; set `TRUSTED_PROXY_HOPS` | Owner (+ approved staging diagnostic) | Production |
| E3 | Set `PUBLIC_BASE_URL` to the https origin | Owner | Production |
| E4 | Set `INTEGRATION_SECRETS_KEY` (separate from `AUTH_SECRET`) | Owner | Recommended |
| E5 | Configure the backup job variables (`BACKUP_*`) on a backup runner | Owner | Production (see `BACKUP_AND_DISASTER_RECOVERY.md`) |
