# RESTORA on Railway — environment variables (staging)

Names, purpose and source only. **No value is recorded here, and none may be.** The startup check is
`src/server/config/env.ts` (`validateProductionEnv` refuses to boot; `productionEnvWarnings` logs at every boot). The
full reference for every platform is `.env.example` and `docs/production-infrastructure.md` §2.

Set the variables on the **`restora-app`** service in the **`staging`** environment only. Railway variables are scoped
per environment: a value set in `staging` is not visible in `production`.

## 1. Required (the server or the build refuses without them)

| Name | Purpose | Source for staging |
|---|---|---|
| `DATABASE_URL` | PostgreSQL connection for the app and for `hosted-migrate.mjs` | Railway reference `${{restora-staging-db.DATABASE_URL}}`: the **private** `*.railway.internal` URL. Never `DATABASE_PUBLIC_URL`. |
| `AUTH_SECRET` | Signs sessions; fallback key for encrypted integration secrets | Generate a fresh staging-only value: `openssl rand -base64 48` (≥ 32 characters). Never the production value or the `.env.example` placeholder. |
| `RESTORA_DATABASE_ENVIRONMENT` | Declares which database this is. Must be `staging` in every Railway environment except one named `production` | Literal `staging` |
| `NEXT_PUBLIC_SITE_URL` | Compiled in at **build** time: canonical links, sitemap, same-origin trust. `deploy/railway/Dockerfile` fails without an `https://` value | `https://${{RAILWAY_PUBLIC_DOMAIN}}` (Railway reference variable) |
| `NODE_ENV` | `production` | Set by the image (`ENV NODE_ENV=production`); do not override |
| `PORT` | Listen port | Set by Railway; the start command binds `0.0.0.0:$PORT` |

## 2. Recommended for staging

| Name | Purpose | Staging value |
|---|---|---|
| `PUBLIC_BASE_URL` | https origin in QR codes, invitation and reset links | `https://${{RAILWAY_PUBLIC_DOMAIN}}` |
| `PRODUCTION_DATABASE_HOST` | Production DB host name (a label, not a secret). Staging refuses to start if its `DATABASE_URL` points there | The production database host, once one exists. Until then it can stay unset (there is no production database on Railway). |
| `INTEGRATION_SECRETS_KEY` | Encrypts per-tenant integration secrets independently of `AUTH_SECRET` | Fresh staging-only random value, ≥ 32 characters |
| `METRICS_TOKEN` | Enables `/api/health/metrics` (bearer) | Optional; ≥ 24 random characters. Unset = endpoint 404 |
| `TRUSTED_PROXY_HOPS` | X-Forwarded-For hops to trust | `1` (Railway's edge proxy) |
| `RATE_LIMIT_STORE` | `memory` (1 instance) or `database` | **production: `database` (required — startup refuses anything else, AUTH-03)**; staging: must be set explicitly (`database` recommended, `memory` only with `numReplicas: 1`). On Railway a store failure answers 503 (fail closed), never per-process counting |

## 3. External integrations (blocked or unverified; leave unset on staging)

| Name(s) | State |
|---|---|
| `PAYMENT_PROVIDER`, `SBI_UPI_*` | SBI UPI is **not implemented**; it waits for SBI's specification and UAT. Do not set `SBI_UPI_*`. Unset `PAYMENT_PROVIDER` falls back to `mock` (`src/integrations/payment/index.ts`), which production refuses at checkout (`assertMockAllowed`): fail-closed, but as an error. Recommended: `PAYMENT_PROVIDER=sbi_upi`, the documented *disabled* state. The adapter reports itself unhealthy, guest QR online payment shows "unavailable", nothing reaches a bank, and a boot warning names it. |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Not used for restaurants: each restaurant connects its own Razorpay account (`docs/per-restaurant-payments.md`). **Never set them on staging.** |
| `RESEND_API_KEY`, `RESEND_FROM` | Password-reset email, and the confirmation link of restaurant sign-up. Externally issued. Unset: a manager issues reset links, and `/signup` shows "temporarily unavailable". |
| `RESTORA_SIGNUP_ENABLED` | Opens `/signup`, where a new restaurant's owner creates a workspace (organization, first outlet, owner) after confirming their email. **Closed unless `true`.** Set it only after `RESEND_API_KEY`, `RESEND_FROM` and `PUBLIC_BASE_URL` work (send a password-reset email first). Never applies to RESTORA Desktop. See `docs/restaurant-signup.md`. |
| `RESTORA_SIGNUP_STARTER_DATA` | With `RESTORA_SIGNUP_STARTER_DATA_EMAILS`, offers "Start with the Coders' Cafe starter data" on the last sign-up step (unticked by default): the same Coders' Cafe dataset as RESTORA Desktop's first run (menu, recipes, ingredients, packaging, suppliers with GSTINs, contacts and purchase prices, 31 Oct 2026 opening stock, tables T01–T10). **Off unless `true`, and alone it offers it to nobody.** Needs `RESTORA_SIGNUP_ENABLED`. See `docs/restaurant-signup.md`. |
| `RESTORA_SIGNUP_STARTER_DATA_EMAILS` | The exact owner email addresses (comma-separated, no domains or wildcards) that may receive the starter data. Remove the address once that workspace is created. |
| `RESTORA_SIGNUP_DAILY_EMAIL_LIMIT` | Site-wide sign-up emails per 24 h (default 40, 1–1000), so sign-up cannot use up the host's email quota that password resets also need. |
| `RESEND_BASE_URL`, `EMAIL_FROM` | Set by a host with a Resend-compatible relay (Antideploy). With `RESEND_BASE_URL` set, `RESEND_API_KEY` is the relay's token (not `re_…`); `EMAIL_FROM` is the sender when `RESEND_FROM` is unset. Not needed on Railway with Resend directly. |
| `PETPOOJA_*`, `AGGREGATOR_WEBHOOK_SECRET`, `GOOGLE_SHEETS_*`, `WHATSAPP_PROVIDER`, `EMAIL_PROVIDER`, `POS_PROVIDER` | Mock or partner adapters only; not configured. Leave unset. |
| `EXPORT_STORAGE=s3`, `EXPORT_S3_ENDPOINT`, `EXPORT_S3_BUCKET`, `EXPORT_S3_REGION`, `EXPORT_S3_ACCESS_KEY_ID`, `EXPORT_S3_SECRET_ACCESS_KEY` | Durable exports. Needs a bucket (a Railway Bucket or any S3-compatible store), which is a cost decision for the owner. Unset: exports live on the ephemeral disk. |
| `ALERT_WEBHOOK_URL` | Alerts are logged only when unset |

## 4. Feature flags

| Name | Staging |
|---|---|
| `ALLOW_MOCK_PROVIDERS` | Unset (false). Setting `true` on a non-production Railway environment is allowed but makes mock adapters approve payments. Do not use it on a URL shared with anyone outside the team. Railway `production` refuses it. |
| `DEMO_DEPLOYMENT` | Unset |
| `EXPORT_RUNNER` | Unset (`background`) |
| `WORKER_DISABLED` | Unset (the in-process worker runs) |

## 5. Never on the running app

`ALLOW_DEMO_SEED`, `DEMO_STAFF_PASSWORD`, `DEMO_DATABASE_CONFIRMED`, `RATE_LIMIT_DISABLED=true`,
`UPI_EMULATOR_*` (test bank), `BOOTSTRAP_OWNER_PASSWORD`, `RESTORA_DOWNLOAD_BASE_URL` (unless a real release
folder is intended), and any `rzp_live_` key. The server refuses most of these; the rest are policy.

## 6. Local-only (never on Railway)

`TEST_DATABASE_URL`, `E2E_DATABASE_URL`, `AHAROS_DESKTOP`, `AHAROS_STANDALONE`, `AHAROS_DESKTOP_EXE`,
`PRINTER_ALLOW_LOOPBACK`, `DATABASE_URL="file:..."`.

## 7. Production-only (must never be copied into staging)

The production `AUTH_SECRET`, `INTEGRATION_SECRETS_KEY`, `DATABASE_URL`, `METRICS_TOKEN`, any live payment, e-mail or
partner credential, and the Antideploy application's variables (`restora-website`). Staging generates its own.

## Set by Railway (read-only)

`RAILWAY_ENVIRONMENT_NAME` (drives the isolation check), `RAILWAY_PUBLIC_DOMAIN`, `RAILWAY_PRIVATE_DOMAIN`,
`RAILWAY_GIT_COMMIT_SHA`, `RAILWAY_DEPLOYMENT_ID`, `RAILWAY_SERVICE_NAME`, `RAILWAY_PROJECT_NAME`.

## Status in this session

Not configured. Railway access was unavailable (see the handover), so no variable was created and no secret was
generated. Generating `AUTH_SECRET` and `INTEGRATION_SECRETS_KEY` on the machine that sets them, and pasting them
straight into Railway, is preferable to passing them through any other channel.
