# Final Antideploy qualification

| | |
|---|---|
| Date | 2026-11-16 |
| Target | Antideploy app `restora-website` (live, PostgreSQL 17.12, 33 migrations on 2026-11-14) |
| Access in this session | **None.** No Antideploy console, API, environment variable or endpoint was read or changed; no requests were sent to production. Every "live" value below is therefore unverified |
| Variable reference | `PRODUCTION_ENVIRONMENT_AUDIT.md` §1 (name, purpose, required, validation, secret class, rotation, failure). Not duplicated; one addition in §4 |
| **Verdict** | **NOT VERIFIED.** The application side is implemented and tested; the infrastructure side needs the Owner (D1, D2, `PUBLIC_BASE_URL`) |

## 1. Rate-limit configuration (§7.1)

| Check | Evidence | Status |
|---|---|---|
| Hosted production cannot start with `RATE_LIMIT_STORE` ≠ `database` (unset, `memory`, other) | `validateProductionEnv` + `tests/config/env-validation.test.ts`, `tests/api/rate-limit-store.test.ts` (both **PASS** this session) | App: **PASS** (L2) |
| Database store fails closed (503-class), never falls back to memory | `rate-limit-store-unavailable.test.ts` (**PASS**) | App: **PASS** (L2) |
| `RATE_LIMIT_STORE=database` set on Antideploy | Not read | **BLOCKED (Owner, E1)**. Consequence if missing: the new build refuses to start (safe failure, but an outage) |

## 2. Trusted proxy (§7.2)

| Check | Evidence | Status |
|---|---|---|
| Client IP = `TRUSTED_PROXY_HOPS`-th entry from the right of `X-Forwarded-For`; spoofed left entries ignored | `clientIp` (`rateLimit.ts`), `tests/api/security.test.ts` | App: **PASS** (L2) |
| Forwarded host trusted only from the same hops (shared definition) | `originPolicy.ts` `trustedForwardedHosts`, `tests/api/origin-policy.test.ts` | App: **PASS** (L2) |
| Actual Antideploy proxy chain | Not documented in the repo; not measured | **BLOCKED (D2)**. **Not guessed.** Method: `PRODUCTION_ENVIRONMENT_AUDIT.md` §2 (provider documentation, or an approved staging-only header diagnostic; never repeated failed sign-ins against production) |
| Distinct clients → distinct rate-limit identities; spoofed XFF does not change identity | Depends on D2 | BLOCKED; staging S22 |
| HTTPS + `Secure` cookie at the edge | Code sets `Secure` when `NODE_ENV=production`; `insecureOriginProblem` explains plain-http sign-in failure; browser assertion added (`login.spec`) | App PASS (L2); edge NOT VERIFIED (S20) |

## 3. Public URL (§7.3)

| Check | Evidence | Status |
|---|---|---|
| `PUBLIC_BASE_URL` must be `https://` in production; refused otherwise; warning when unset | `env.ts`, `env-validation.test.ts` | App: **PASS** (L2) |
| Value on Antideploy = the public https origin, no development URL | Not read | **NOT VERIFIED (Owner, E3)** |

## 4. Addition to the variable audit (this session)

| Name | Change |
|---|---|
| `AUTH_SECRET` | Also keys the rate-limit store keys (T1). Rotation therefore **also resets rate-limit counters once** (in addition to sign-in log references and, without `INTEGRATION_SECRETS_KEY`, integration secrets). Sessions still survive rotation |

## 5. Owner actions (exact)

| # | Action | Blocks |
|---|---|---|
| E1 / D1 | Set `RATE_LIMIT_STORE=database` on Antideploy **before** deploying this build | Production deploy |
| E2 / D2 | Obtain Antideploy's proxy chain (number of proxies appending to `X-Forwarded-For`), or approve the staging diagnostic; then set `TRUSTED_PROXY_HOPS` | Production |
| E3 | Set `PUBLIC_BASE_URL=https://<public host>` | Production |
| E4 | Set `INTEGRATION_SECRETS_KEY` (≠ `AUTH_SECRET`) | Recommended |
| — | Provide a read-only screenshot / export of variable **names** (not values) so this document can be marked verified | Verification |
