# Authentication final sign-off report (2026-11-16)

| | |
|---|---|
| Scope | RESTORA's existing authentication (V6 item 6b as redefined 2026-11-16), AUTH-01..AUTH-08 |
| Code | Branch `engineering/mega`, HEAD `0e847bc` (AUTH-01/02 in `a0188ec`) **plus the uncommitted working tree** (AUTH-03..08, 32 modified + 5 new files; nothing committed, pushed or deployed) |
| Architecture decision | **KEEP EXISTING RESTORA AUTHENTICATION**: Better Auth evaluated and rejected (`docs/v6/BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`) |
| Machine | Development PC, Windows 11, ~0.8 GB free RAM of 7.9 GB, no PostgreSQL server, no Docker. Real RESTORA install in `%APPDATA%\Aharos` (not touched) |
| Rules observed | No deployment, migration, package installation, commit, push or destructive operation. Uncommitted changes preserved |

Classification: **PASS** (run here, evidence below) · **FAIL** (run, did not meet the bar) · **BLOCKED** (cannot be run
without something outside this session: a resource, an approval or an Owner action) · **NOT RUN** (could be run, but
was not, with the reason).

## Verdict

**Not yet signed off. No FAIL.** Code review passes and the full SQLite regression passes: 3,790 tests, 0 failed.
Sign-off still needs:
- Q1 PostgreSQL rate limit (BLOCKED: no disposable PostgreSQL);
- Q2 packaged-desktop Host E2E (NOT RUN: stale package, RAM);
- Q3 Antideploy proxy hop count (BLOCKED: needs Antideploy information or an approved diagnostic deploy);
- Q5 full `tsc` (NOT RUN: RAM).

Before the next Antideploy deploy, the Owner must also set `RATE_LIMIT_STORE=database` there (finding D1).

## 1. Qualification items

| # | Item | Result | Evidence / reason |
|---|---|---|---|
| Q1 | PostgreSQL rate-limit qualification (AUTH-03) | **BLOCKED** | No PostgreSQL server on this PC (`psql`, `pg_ctl`, Docker absent) and installing one is not allowed. The only reachable PostgreSQL databases are the live Antideploy DB, the Railway / Neon staging DB and the old Neon demo DB. Running a test suite against any of them could change shared data, so none was used. See §2.1 for the analysis and the exact command |
| Q2 | Packaged desktop Host / DNS-rebinding E2E (AUTH-05) | **NOT RUN** | The existing package (`build/desktop`, `dist-desktop`) dates from 2026-11-01 and predates AUTH-05 (2026-11-16), so running it would test old code. Rebuilding needs `next build` + electron-builder, which the ~0.8 GB of free RAM cannot support (standing low-RAM rule). Route- and unit-level coverage passes (Q4). See §2.2 |
| Q3 | Antideploy trusted-proxy verification (`TRUSTED_PROXY_HOPS`) | **BLOCKED** | The hop count was not guessed. No deployed endpoint reflects `X-Forwarded-For` / `X-Forwarded-Host`, so measuring it needs a deployment (not allowed) or Antideploy's documented proxy chain (not in the repo). The repo only says "`1` (default) … may be the proxy's address" (`deploy/antideploy/README.md`). See §2.3 |
| Q4 | Clean full regression (SQLite) | **PASS** | 321 files: **3,790 passed, 0 failed, 13 skipped** (PostgreSQL-only or conditional). Every `tests/` directory run, one group at a time, on the working tree (§3) |
| Q5 | TypeScript verification (`tsc --noEmit`) | **NOT RUN** | 571 MB free RAM after the regression; a full type check of this project (Prisma client types) needs well over that, and the standing low-RAM rule says to report it NOT RUN rather than thrash the PC. Vitest transpiles with esbuild and does **not** type-check, so Q4 is not type evidence. The last recorded full `tsc` exit 0 predates AUTH-03..08. Needed: `npx tsc --noEmit -p .` on a machine with ≥ 3 GB free |
| Q6 | Final authentication security review | **PASS** (no defect found; 3 deployment findings) | §4 |

## 2. Blocked and not-run items: what is needed

### 2.1 Q1: PostgreSQL rate limit (AUTH-03)

- **What it must show:** on PostgreSQL, the `RateLimitWindow` upsert counts concurrent hits from two store instances
  without loss, window roll-over is correct, and an unreachable database answers 503 (fail closed) under
  `NODE_ENV=production` with a `postgresql://` URL.
- **Risk by analysis (not a substitute for the run):** the store is one `INSERT … ON CONFLICT ("key") DO UPDATE …
  RETURNING` statement, which PostgreSQL executes atomically per row. AUTH-03 changed only the failure path and the
  startup gate (`sharedRateLimitDeployment`), not the SQL. Low risk, unverified.
- **Needed:** a disposable, empty PostgreSQL 16 database (local install or a throw-away Neon branch), approved by the
  Owner. Then:
  ```
  TEST_DATABASE_URL=postgresql://…/restora_ratelimit_test npm run test:pg -- tests/api/rate-limit-store.test.ts tests/api/rate-limit-store-unavailable.test.ts tests/config/env-validation.test.ts
  ```
  (`npm run test:pg` regenerates the PostgreSQL Prisma client; `npm test` restores the SQLite client afterwards.)

### 2.2 Q2: packaged desktop Host / DNS rebinding (AUTH-05)

- **What it must show:** in the packaged app (`AHAROS_DESKTOP=1`), a request whose `Host` is not
  `localhost` / `127.0.0.1` gets 421 from the middleware on pages and APIs, and 403 on state-changing APIs. The window,
  sign-in, PIN, printing and backup still work on `localhost:<port>`.
- **Specific open question:** the middleware reads `AHAROS_DESKTOP` at run time in the edge runtime. Unit tests
  cannot show whether the packaged server exposes it there. If it does not, the 421 layer is inert. The Node-runtime
  `assertSameOrigin` check still refuses state-changing calls, but rebinding *reads* of public pages would not be
  refused.
- **Needed:** a machine (or the protected test VM) with enough free memory for `npm run desktop:build` and
  `npm run desktop:e2e`, plus a rebinding probe (`curl -H "Host: attacker.example:<port>" http://127.0.0.1:<port>/login`
  → expect 421). It must not run against the real install in `%APPDATA%\Aharos`.

### 2.3 Q3: Antideploy trusted proxies

- **Why it matters:** `clientIp()` reads `X-Forwarded-For` `TRUSTED_PROXY_HOPS` entries from the right, and since
  AUTH-07 only the last `TRUSTED_PROXY_HOPS` `X-Forwarded-Host` entries are trusted.
  - **Too low:** every visitor may share the proxy's address. The per-IP sign-in limit (50/min) then becomes one
    budget for everyone, so a single attacker can lock out all sign-ins by IP. Per-email limits are unaffected.
  - **Too high:** a client-written entry is trusted, and per-IP limits can be bypassed.
- **Needed (Owner):** the proxy chain from Antideploy's documentation or support, or the Owner's approval for a
  temporary diagnostic that logs the raw `X-Forwarded-For` / `X-Forwarded-Host` chain for one known request (a
  deployment, so not done here). Until then, also set `PUBLIC_BASE_URL` to the https origin so sign-in does not depend
  on forwarded hosts.

## 3. Regression and type check

Run 2026-11-16 14:47 onward on the working tree. Client: `node scripts/ensure-sqlite-client.mjs`, then
`npx vitest run tests/<group>/` per group, sequentially, against a fresh per-process SQLite test database. Exit 0 for
every group.

| Group | Files | Tests passed | Skipped | Failed | Time |
|---|---|---|---|---|---|
| auth | 22 | 601 | 0 | 0 | 375 s |
| api | 45 | 440 | 0 | 0 | 395 s |
| sync | 4 | 75 | 0 | 0 | 75 s |
| config | 9 | 62 | 0 | 0 | 57 s |
| security | 2 | 5 | 0 | 0 | 24 s |
| ops | 12 | 101 | 0 | 0 | 123 s |
| db | 24 (1 file skipped: PostgreSQL-only backfill) | 195 | 11 | 0 | 118 s |
| desktop | 14 | 143 | 1 | 0 | 159 s |
| domain | 111 | 1,327 | 1 | 0 | 585 s |
| integrations | 15 | 166 | 0 | 0 | 35 s |
| integration | 2 | 20 | 0 | 0 | 26 s |
| ui | 54 | 605 | 0 | 0 | 379 s |
| acceptance, docs, e2e, perf, qa, site | 7 | 50 | 0 | 0 | 138 s |
| **Total** | **321** | **3,790** | **13** | **0** | ≈ 38 min |

The new AUTH suites are included: `tests/auth/password-hashing.test.ts`, `tests/auth/sign-in-hardening.test.ts`,
`tests/api/origin-policy.test.ts`, `tests/api/rate-limit-store-unavailable.test.ts`, plus the extended
`rate-limit-store`, `same-origin`, `env-validation` and `password-lifecycle` suites. No existing security test was
removed. Not run: browser E2E (needs a production build: RAM) and PostgreSQL (Q1).

## 4. Final authentication security review (Q6)

**Reviewed:** the full uncommitted diff of `src/` (login, password, router, originPolicy, middleware, rate-limit
store, env validation, respond, account / reauth / PIN / device / link input bounds), against AUTH-01..08 and the
acceptance matrix.

**No defect found in the code.** Confirmed properties:
- **Sessions:** hashed tokens only; rotation at sign-in, and the previous browser session is revoked; idle and
  absolute expiry enforced server-side.
- **Sign-in:** one generic 401 for every failure reason, with constant hashing work; `LOGIN_FAILED` audited without
  secrets.
- **Device enrolment** (`/api/sync/enroll`) goes through the same `loginWithPassword`, and shares the per-IP and
  per-email sign-in budgets (`login-email` key, same normalization), so it is not a limit bypass.
- **Passwords:** scrypt for new hashes; legacy bcrypt verified and upgraded with compare-and-set; input bounded at 256
  characters before any hashing; stored-parameter caps prevent memory blow-up from a hostile hash row.
- **Origin:** a missing Origin is refused for browsers; `null` / malformed Origin refused; Referer never used;
  forwarded hosts limited to trusted hops; desktop Host allowlist in both middleware and router.
- **Device credentials:** only on `device: true` routes, never for step-up, revoked on reset / recovery.
- **Rate-limit store:** fails closed on hosted / PostgreSQL production with a fixed client-safe 503; the database
  error is logged scrubbed and throttled, and the key (a hash) is never logged.

**Deployment findings (configuration, not code):**

| # | Finding | Severity | Action |
|---|---|---|---|
| D1 | The Antideploy runbook said rate limits are counted in memory. With AUTH-03, a PostgreSQL production server without `RATE_LIMIT_STORE=database` **refuses to start**, so the next Antideploy deploy of this tree would fail at boot unless the variable is set | High (availability at deploy time) | README corrected in this change. **Owner:** set `RATE_LIMIT_STORE=database` in the Antideploy environment before the next deploy |
| D2 | `TRUSTED_PROXY_HOPS` on Antideploy unverified (Q3) | Medium | Q3 |
| D3 | Desktop 421 layer depends on edge-runtime env access in the packaged build (Q2) | Low (Node-side check remains for state changes) | Q2 |
| D4 | **Rollback hazard (AUTH-06):** a successful sign-in on the new build rewrites the user's bcrypt hash as scrypt, and every new or changed password is scrypt. A build from before AUTH-06 verifies only bcrypt, so after a downgrade (hosted rollback or an older desktop installer over a newer database) those users **cannot sign in** until a reset or recovery code | High (on rollback only) | **Resolved (§8):** forward-only policy + marker migration (older desktop builds refuse the DB) + readiness refuses newer DBs. Rollback plan = roll forward, or re-deploy a build that keeps `verifyPassword`'s scrypt branch. State it in the release notes |

Accepted residual risks (unchanged, documented in `AUTHENTICATION_SECURITY_AUDIT.md` §10): the AUTH-04 audit-insert
timing difference; old browsers without `Origin` / `Sec-Fetch-Site` rely on `SameSite=Lax`; staff PINs remain bcrypt
(lockout is their control); ASCII-only "letter" rule in the password policy.

## 5. Acceptance matrix (re-scoped, `docs/v6/AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md` §0)

The L2 column is from this run (§3). No L3 (PostgreSQL), L4 (browser) or L5 (desktop) run was possible in this
session, so those levels are BLOCKED or NOT RUN as in §1.

| Row | L2 (SQLite, this run) | Evidence | Other levels |
|---|---|---|---|
| A-01 legacy hash → rehash | PASS | `auth/password-hashing`, `auth/sign-in-hardening` | L3 BLOCKED · L4/L5 NOT RUN |
| A-02 enumeration | PASS | `auth/sign-in-hardening`, `auth/auth` | L3 BLOCKED · L4 NOT RUN |
| A-03 sign-in limits, spoofed XFF | PASS | `api/security`, `api/rate-limit-store*` | L3 BLOCKED (Q1); hosted hop count BLOCKED (Q3) |
| A-04 cookie flags | **PASS at L2 (route level)**, superseded by §8: `auth/session-credential-security` 7B (HttpOnly, SameSite=Lax, Path=/, host-only, Secure in production, plain-http refused, sign-out clears, cross-origin sets/clears nothing) | `auth/session-credential-security`, `auth/staff-pin` | L4 browser / L5 packaged NOT RUN (route tests are not browser qualification) |
| A-05 hashed session tokens | **PASS at L2**, superseded by §8: `auth/session-credential-security` 7C (only SHA-256 stored, 32 random bytes, no raw copy in the row, no raw token in any log line) | `auth/session-credential-security`, `auth/session-security` | L3 BLOCKED |
| A-06 fixation | PASS | `auth/auth-matrix` (session replaced at sign-in) | L4 NOT RUN |
| A-07 absolute expiry | PASS | `auth/clock-skew`, `auth/session-security` | L3 BLOCKED |
| A-08 idle timeout | PASS | `auth/session-security`, `auth/session-activity-writes` | L3 BLOCKED · L4 NOT RUN |
| A-09 sign-out revokes | PASS | `auth/auth`, `auth/session-security` | L3 BLOCKED · L4 NOT RUN |
| A-10 revoke everywhere / one | PASS | `auth/session-security`, `auth/multi-device` | L3 BLOCKED · L4 NOT RUN |
| A-11 change / reset revokes sessions and devices | PASS | `auth/password-lifecycle`, `auth/device-revocation` | L3 BLOCKED · L4 NOT RUN |
| A-12 reset tokens | PASS | `auth/password-recovery-flows`, `auth/password-lifecycle` | Concurrency on PostgreSQL BLOCKED |
| A-13 reset enumeration / verified only | PASS | `auth/password-reset-email` | L3 BLOCKED |
| A-14 CSRF / desktop Host | PASS (unit / route) | `api/origin-policy`, `api/same-origin` | L4 NOT RUN · L5 NOT RUN (Q2) |
| A-15 tenant isolation | PASS | `security/cross-tenant`, `security/tenant-scope-static`, `api/route-authz-sweep` | L3 BLOCKED (passed at `6bd7b96`, before AUTH-03..08) |
| A-16 escalation | PASS | `auth/auth-matrix`, `api/cashier-least-privilege`, `auth/stage-a-rbac` | L3 BLOCKED · L4 NOT RUN |
| A-17 deactivation on next request | PASS | `auth/session-security`, `auth/staff-pin` | L3 BLOCKED |
| A-18 step-up | PASS | `auth/session-security`, `auth/reauth-client` | L3 BLOCKED · L4 NOT RUN |
| A-19 PIN terminals | PASS | `auth/staff-pin`, `auth/pin-accept-target` | L3 BLOCKED · L4 NOT RUN |
| A-20 recovery codes | PASS | `auth/owner-recovery`, `auth/backup-owner` | L3 BLOCKED · L5 NOT RUN |
| A-21 support-signed recovery | PASS | `auth/assisted-recovery` | L5 NOT RUN |
| A-22 Cloud Mode browser sign-in | NOT APPLICABLE (re-scope §0; Cloud Sync deferred on desktop) | — | — |
| A-23 revoked device credential | PASS | `api/device-credential-scope`, `sync/cloud-sync-api`, `auth/device-revocation` | L3 BLOCKED · L5 NOT RUN |
| A-24 offline desktop | Not an L2 row | — | L5 NOT RUN (Q2 machine) |
| A-25 audit rows | PASS | `auth/sign-in-hardening` (LOGIN / LOGIN_FAILED), `auth/session-security` (SESSION_EXPIRED / LOGOUT), recovery suites | L3 BLOCKED |
| A-26 no secrets in logs / responses | PASS (targeted) | `api/rate-limit-store*`, `auth/sign-in-hardening`, `ops/cron-worker` | No global log scan exists |
| A-27 `AUTH_SECRET` rotation | **PASS at L2**, superseded by §8: `auth/auth-secret-rotation` (sessions and reset links survive rotation; revoked stays revoked; log refs / unsubscribe links / fallback-encrypted integration secrets change, fail closed) | `auth/auth-secret-rotation` | L3 BLOCKED |
| A-28 identity migration | NOT APPLICABLE (no migration) | — | — |
| A-29 schema | PASS (SQLite; no schema change in AUTH-03..08) | `ops/expected-migration`, `db/*` | PostgreSQL `migrate diff` BLOCKED |
| A-30 full regression | PASS at L2 (§3) | — | L3 BLOCKED · L4 / L5 NOT RUN |
| A-31 / A-32 2FA, passkeys | Optional; not implemented | — | — |

## 6. Documentation updated in this change (uncommitted)

- `docs/v6/RESTORA_V6_IMPLEMENTATION_PLAN.md`: 6b redefined; original definition kept as a historical row; status row.
- `docs/v6/BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md` (new): the audit, kept as historical architecture evidence.
- `docs/v6/BETTER_AUTH_ARCHITECTURE_ASSESSMENT.md`, `BETTER_AUTH_MIGRATION_PLAN.md`,
  `UNIFIED_IDENTITY_ARCHITECTURE.md`: "superseded" banners; content unchanged.
- `docs/v6/AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md`: re-scoped (§0); original rows unchanged.
- `docs/v6/EXTERNAL_DEPENDENCY_REGISTER.md`, `RESTORA_V6_EXECUTION_TRACKER.md`, `RESTORA_MASTER_FEATURE_INVENTORY.md`,
  `RESTORA_V6_FINAL_ENGINEERING_HANDOVER.md`, `RESTORA_V6_PRODUCTION_READINESS_MATRIX.md`: 6b status.
- `docs/security/AUTHENTICATION_SECURITY_AUDIT.md`: §11 decision, §12 qualification pointer.
- `deploy/antideploy/README.md`: rate-limit store requirement and unverified hop count (D1, D2).
- `docs/security/AUTHENTICATION_QUALIFICATION_PLAN_Q1-Q5.md` (new): execution plan for the open items.
- This report.

## 8. Addendum: production-readiness session (2026-11-16, later the same day)

**D4 (AUTH-06 rollback) resolved in code:** marker migration `20261116100000_auth06_password_scheme_marker` (both
trees, comments only) makes every older desktop build refuse the database; readiness now reports `failed`
(`database_newer_than_build`) for a database newer than the build; forward-only policy.
Full analysis: `AUTH06_ROLLBACK_COMPATIBILITY.md`. New tests: `tests/desktop/auth06-downgrade-guard.test.ts` (4) and
one readiness test in `tests/ops/infrastructure.test.ts`.

**Re-run on the final tree:** `tests/auth` 25 files / 629 passed / 0 failed. The other groups are in
`docs/qa/FINAL_REGRESSION_REPORT.md`.

**Updated status of the qualification items:**

| # | Item | Status now |
|---|---|---|
| Q1 | PostgreSQL rate limit | BLOCKED here; runs automatically in CI's `postgres` job once the tree is pushed (approval) |
| Q2 | Packaged desktop Host E2E | NOT RUN (no package of this tree; RAM) |
| Q3 | Antideploy proxy hops | BLOCKED (Owner information or approved staging diagnostic) |
| Q4 | SQLite regression | PARTIAL on the final tree: auth, desktop, db, ops green; other groups stopped by the memory guard (`docs/qa/FINAL_REGRESSION_REPORT.md`) |
| Q5 | Full `tsc` | NOT RUN (0.8 GB free); runs in CI |
| D4 | Rollback lockout | **Resolved** (code + L2 tests; packaged downgrade W5 NOT RUN) |

**Sign-off verdict: still NOT signed off.** L2 is complete for AUTH-01..08 and A-01..A-30. The mandatory items still
missing are L3 (PostgreSQL), D1/D2 configuration on Antideploy, the packaged-desktop Host check (D3), browser-level
cookie qualification and full `tsc`.

## 7. Awaiting approval

1. Commit (no push) of the AUTH-03..08 working tree together with these documents. The file list will be given with
   the request.
2. Owner actions: a disposable PostgreSQL database for Q1; a machine or VM for Q2; Antideploy proxy information for Q3;
   `RATE_LIMIT_STORE=database` on Antideploy before the next deploy (D1).
