# RESTORA on Railway — staging smoke tests

## Automated: `deploy/railway/smoke.mjs`

```
node deploy/railway/smoke.mjs https://<restora-app staging domain>          # PASS/FAIL per check, exit 1 on any failure
node deploy/railway/smoke.mjs https://<restora-app staging domain> --json   # evidence record
```

The script is read-only and anonymous. It never signs in successfully, creates data, pays or sends messages. Its two
sign-in attempts must fail, and they use a reserved `.invalid` address. It scans response bodies for leaks but
never prints them. Its logic is tested against a stub server in `tests/ops/railway-smoke.test.ts`: a healthy server
passes, and a leaked connection string, an open protected API, an accepted cross-origin sign-in or pending migrations
each fail.

| Area | Check | Expected |
|---|---|---|
| Infrastructure | HTTPS origin; HTTP → HTTPS redirect | https; 30x to https |
| Infrastructure | `/api/health/live` | 200 |
| Infrastructure | `/api/health` | 200, `db: "up"`, no version or error fields |
| Database | `/api/health/ready` | 200, `database: up`, `migrations: ok` |
| Security | `/api/health/metrics` | 404 (no `METRICS_TOKEN`) or 401 |
| Application | `/`, `/login` | 200, no leaked connection string, private host, key, stack trace or Prisma error |
| Security | headers on `/login` | HSTS, CSP, `nosniff`, no `x-powered-by` |
| Application | a `/_next/static` asset referenced by the page | 200 |
| Auth | `/api/auth/me`, `/api/orders` anonymous | 401 |
| Auth | `/dashboard` anonymous | redirect to `/login` |
| Auth | wrong credentials, same origin | 401 JSON envelope, no session cookie |
| CSRF/CORS | sign-in with `Origin: https://attacker.example` | 403, no `Access-Control-Allow-Origin` |
| Validation | malformed JSON | 4xx, never 5xx |
| Routing | unknown API route | 404 (or 401 from the auth middleware) |

## Manual checks (after the first Owner exists; synthetic data only)

| Check | Expected |
|---|---|
| Sign in as the synthetic Owner | dashboard loads; session cookie `Secure`, `HttpOnly`, `SameSite=Lax` |
| Create a menu item, reload | persists (database read/write) |
| Sign out, press back | protected page redirects to `/login` |
| Guest QR online payment (`PAYMENT_PROVIDER=sbi_upi`) | "online payment unavailable"; nothing reaches a bank |
| Railway → `restora-staging-db` → Networking | no public TCP proxy |
| Railway → `restora-app` → Variables (staging) | no `RAZORPAY_*`, `SBI_UPI_*`, `RESEND_*`, `ALLOW_DEMO_SEED`, `ALLOW_MOCK_PROVIDERS` |
| Deploy logs over 15 min | no restart loop; boot warnings only (exports on disk, no Resend, sbi_upi unavailable) |

## Results

| Date | Deployment | Commit | Result |
|---|---|---|---|
| 2026-11-14 | none | n/a | **Not run.** No Railway deployment exists, because Railway access was unavailable in this session (see the handover). The script's logic was verified only against a stub (2/2 tests). |
| 2026-11-14 06:2x UTC | `205d86da-1b9b-4512-ba98-ba1278aa513c` (https://restora-app-staging.up.railway.app) | `561f2f6` | **17/17 passed, live.** Checks: HTTPS, http→https 301, live, health (db up, 2 ms), ready (migrations), metrics 404, `/`, `/login`, security headers, static asset, `/api/auth/me` and `/api/orders` need a session, `/dashboard` redirects, wrong credentials 401, cross-origin sign-in 403, malformed 4xx, unknown route. Extra: a foreign-origin preflight and GET get no `Access-Control-Allow-*` headers. |
