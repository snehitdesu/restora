# Authentication qualification plan: Q1-Q5

| | |
|---|---|
| Purpose | Close the items left open by `AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md` |
| Status | Plan only (2026-11-16). Nothing below has been run. Each item needs the Owner's go-ahead and the resource named |
| Code under test | The commit that will contain AUTH-03..08 (not yet made). Every item runs on that exact commit, recorded by hash |
| Never used | The live Antideploy database (`restora-website`), the Railway / Neon staging database (`restora-staging`), the old Neon demo database, and the real install in `%APPDATA%\Aharos` on the development PC |

## Order and dependencies

1. **Q5** (type check) and **Q4** (regression re-run on the committed tree) first: cheap, and they show the commit is the
   tested tree.
2. **Q1** (PostgreSQL) and **Q2** (packaged desktop) are independent; they can run on the same larger machine.
3. **Q3** (Antideploy proxies) last: it involves the hosted service and must finish before the next Antideploy deploy
   relies on per-IP limits.

## Shared machine profile ("qualification machine")

- Windows 10/11 x64, **≥ 8 GB RAM with ≥ 4 GB free** during the run; Node 24 (as on the development PC); Git.
- Not the café's PC, and no real RESTORA data on it. The development PC qualifies only if ≥ 4 GB can be freed: the
  desktop E2E uses temporary profiles (`desktop/e2e/*.spec.ts` asserts `userData` is a temp dir), but the RAM
  currently available (~0.6-0.8 GB) does not suffice.
- A clean checkout of the commit, then `npm ci` from the committed lockfile. Installing packages on that machine needs
  the Owner's approval; no package is added or upgraded.

## Q1: PostgreSQL rate-limit qualification (AUTH-03)

**Needs:** the qualification machine (or any machine with ≥ 2 GB free) and **one isolated, empty, disposable
PostgreSQL 16 database** that the Owner creates and deletes afterwards. Either:
- a local PostgreSQL 16 on the qualification machine, database `restora_q1`; or
- a **new** Neon project or branch created empty for this purpose (not a branch of `restora-staging` or
  `restora-website`).

The connection string is handed over through an environment variable, never pasted into a file or chat.

**Steps**
1. `set TEST_DATABASE_URL=postgresql://…/restora_q1` (the empty database; the global setup runs `prisma migrate deploy`).
2. `npm run test:pg -- tests/api/rate-limit-store.test.ts tests/api/rate-limit-store-unavailable.test.ts tests/config/env-validation.test.ts tests/api/security.test.ts`
3. Authentication rows at L3: `npm run test:pg -- tests/auth tests/security tests/api/device-credential-scope.test.ts tests/api/origin-policy.test.ts tests/api/same-origin.test.ts`
4. Schema check: `npx prisma migrate status --schema prisma/postgres/schema.prisma` and `npx prisma migrate diff
   --from-migrations prisma/postgres/migrations --to-schema-datamodel prisma/postgres/schema.prisma --shadow-database-url
   <second disposable database> --exit-code`.
5. `npm test -- tests/config` to restore the SQLite Prisma client. Then the Owner deletes the database.

**Acceptance criteria (all required)**
- Steps 2 and 3: 0 failed. Skips only the SQLite-only cases the suites already declare.
- The concurrency case ("two instances sharing one database share one count") returns exactly 40 for 40 parallel
  hits on PostgreSQL, and window roll-over resets to 1 at `resetAt`.
- Unreachable database with `NODE_ENV=production` and a `postgresql://` URL: `RateLimitStoreUnavailableError`, HTTP
  503 with `Retry-After`, no per-process count, nothing secret logged.
- `RateLimitWindow.key` values are all `policy:<64 hex>`: no email address or IP in the table (check with one `SELECT`).
- `migrate status` is up to date; `migrate diff` exits 0.

## Q2: packaged desktop Host / DNS-rebinding E2E (AUTH-05)

**Needs:** the qualification machine. No network access to the hosted service is required.

**Steps**
1. `npm run desktop:pack` (unpacked app in `dist-desktop/win-unpacked`, no installer, `--publish never`).
2. `set AHAROS_DESKTOP_EXE=dist-desktop\win-unpacked\Aharos.exe` and `npm run desktop:e2e` (existing desktop
   specs: start, sign-in, printing paths, recovery).
3. Rebinding probe against the running packaged app (port from its log):
   - `curl -i -H "Host: attacker.example:<port>" http://127.0.0.1:<port>/login` → **421**
   - `curl -i -H "Host: attacker.example:<port>" http://127.0.0.1:<port>/api/auth/me` → **421**
   - `curl -i -X POST -H "Host: attacker.example:<port>" -H "Origin: http://attacker.example:<port>" -H "Content-Type: application/json" -d "{}" http://127.0.0.1:<port>/api/auth/login` → **421** (middleware) or **403** (router)
   - The same three with `Host: localhost:<port>` and `Host: 127.0.0.1:<port>` → normal answers (200 / 401 / 401-or-422), never 421
4. Optional, needs approval as a code change: turn step 3 into a Playwright desktop spec so it runs every release.

**Acceptance criteria**
- Desktop E2E suite: 0 failed.
- Every foreign-Host GET is **421**. This proves the edge middleware reads `AHAROS_DESKTOP` in the packaged build
  (finding D3). A 200 on a foreign-Host GET is a **FAIL**, even if the POST is refused.
- A foreign-Host POST never reaches the handler: 421 or 403, no `LOGIN_FAILED` audit row created.
- Loopback names keep working (window loads, sign-in succeeds, PIN switch works).

## Q3: Antideploy trusted-proxy verification (`TRUSTED_PROXY_HOPS`)

**Needs (Owner, one of):**
- **A. Information:** Antideploy's documentation or support answer to:
  1. How many proxies append to `X-Forwarded-For` between the internet client and the container?
  2. Does the edge overwrite or append a client-supplied `X-Forwarded-For`?
  3. Does it set `X-Forwarded-Host`, and to what?
- **B. Measurement:** approval for a temporary diagnostic on the hosted app. Example: one log line on `/api/health`
  that records the *number* of `X-Forwarded-For` entries and their positions relative to a known test client address.
  This is a code change plus a deploy, so it needs explicit approval of both. The Free plan's single slot means it runs
  on the live app, then is reverted by the next deploy.

**Procedure for B**
1. From a client with a known public IP `C`, request `/api/health` twice: once plain, once with a forged
   `X-Forwarded-For: 198.51.100.7`.
2. Read the logged chains. `TRUSTED_PROXY_HOPS` = the position of `C` counted from the right (1 = last entry).
3. Confirm the forged request's chain still has `C` at that same position from the right.

**Acceptance criteria**
- The value comes from A or B, never assumed; it is recorded with its source and date in `deploy/antideploy/README.md`.
- With the value set: `clientIp()` yields `C` for both the plain and the forged request.
- Two clients on different networks have independent per-IP counters: 51 sign-in attempts from one in a minute, each
  naming a different non-existent synthetic address (so the per-email limit of 10 is not what triggers), give 429 for
  that client only. Never use a real account's address: no real user is locked out.
- `PUBLIC_BASE_URL` is set to the https origin, so sign-in does not depend on `X-Forwarded-Host`.
- Before that deploy: `RATE_LIMIT_STORE=database` is set in the Antideploy environment (finding D1). Without it, the
  AUTH-03 build refuses to start.

## Q4: clean full regression

**Already PASS** on the working tree (3,790 passed, 0 failed, 13 skipped). Re-run after the commit to prove the
commit equals the tested tree.

**Needs:** this PC is enough (the run took about 38 minutes, one group at a time).

**Steps:** `node scripts/ensure-sqlite-client.mjs`, then `npx vitest run tests/<group>/` for each of the 18 groups,
sequentially. `git status` must show the committed AUTH files clean before starting.

**Acceptance criteria:** 0 failed, 321 files, same skip set (13, PostgreSQL-only or conditional). Any difference in
counts is explained before sign-off.

**Browser level (L4), optional for sign-off but listed in the matrix:** on the qualification machine, `npm run build`,
then `npx playwright test e2e/login.spec.ts e2e/session.spec.ts e2e/reauth.spec.ts e2e/rbac.spec.ts
e2e/password-lifecycle.spec.ts e2e/multi-device.spec.ts e2e/owner-recovery.spec.ts`. Acceptance: all pass. This also
covers the session-cookie flags (A-04).

## Q5: TypeScript verification

**Needs:** a machine with **≥ 3 GB free RAM**. That can be this PC with other applications closed, or the
qualification machine.

**Steps:** `npx tsc --noEmit -p .` (incremental build info present). Optionally `npm run lint`.

**Acceptance criteria:** exit code 0, zero errors. Any error in an AUTH-03..08 file blocks sign-off; an error
elsewhere is reported with its file and judged separately.

## Sign-off rule

6b is signed off when Q1, Q2, Q4 and Q5 are PASS and Q3 has a recorded, verified value. A row that cannot reach its
level stays **BLOCKED** with its reason; it is never reported as passed.

## Status and shortest path (updated 2026-11-16, production-readiness session)

| Item | Status | Fastest route |
|---|---|---|
| Q1 | BLOCKED here | CI `postgres` job (fresh PostgreSQL 16, full suite incl. `rate-limit-store*`) on a pushed branch / PR. Needs commit + push approval |
| Q2 | NOT RUN | CI `desktop` job (windows-latest: `desktop:build`, `desktop:e2e`, `desktop:verify`) covers the build + E2E. The manual rebinding probe above still needs a machine with the package |
| Q3 | BLOCKED | Owner: Antideploy proxy chain, or approve a staging diagnostic (`docs/deployment/PRODUCTION_ENVIRONMENT_AUDIT.md` §2) |
| Q4 | Re-run on the final tree | `docs/qa/FINAL_REGRESSION_REPORT.md` |
| Q5 | NOT RUN here | CI `sqlite` and `postgres` jobs run `npm run typecheck` |
| New: AUTH-06 downgrade guard | PASS at L2 | `docs/security/AUTH06_ROLLBACK_COMPATIBILITY.md` |
