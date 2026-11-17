# Authentication and authorization security audit (RC.6)

| | |
|---|---|
| Scope | Identity, sessions, recovery, RBAC, tenant / outlet isolation, desktop and cloud authentication |
| Code audited | `feat/cyclic-customer-tokens` on top of RC.6 (`origin/feat/password-recovery` @ `dce09db`), 2026-11-15 |
| Method | Read-only source inspection; no code was changed for this audit. Findings are stated only with file evidence |
| Status | Phase A complete. **No P0 found.** Two P1, three P2, three P3. Fixes need approval (see §9) |

Companion: `AUTHENTICATION_THREAT_MODEL.md`. Earlier design notes: `docs/v6/AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md`
(Better Auth migration matrix, rows NOT STARTED), `docs/v6/RESTORA_V6_SECURITY_PLAN.md`, `docs/security.md`.

## 1. Authentication

| Control | Where | Behaviour (verified in code) |
|---|---|---|
| Password hashing | `src/server/auth/password.ts` | bcryptjs, cost 10. bcrypt reads the first 72 bytes only (see AUTH-06) |
| Sign-in | `src/server/auth/login.ts`, `src/app/api/auth/login/route.ts` | Same-origin check; body ≤ 10 KB; JSON bounds; per-IP 50/min and per-email 10/15 min; unknown e-mail runs a dummy bcrypt compare (no timing oracle); generic "Invalid email or password"; `LOGIN` audit row on success |
| Session fixation | `login.ts` `replacesToken` | A cookie present at sign-in is revoked; a new token is always issued |
| Sign-out | `login.ts logout`, `app/api/auth/logout` | Server-side revocation; `LOGOUT` audit row |
| Staff PIN | `src/server/auth/staffPin.ts`, `app/api/auth/pin` | Only on an enrolled, unrevoked terminal; rate limits per terminal / IP; revoking a terminal ends its PIN sessions |
| Step-up | `src/server/auth/reauth.ts`, router `reauth` | Scoped grant bound to the session, short-lived; refused for device credentials (`router.ts` ~330) |
| Reset / setup links | `src/server/auth/passwordTokens.ts`, `account.ts`, `passwordResetMail.ts` | 256-bit token, only SHA-256 stored, TTL, bound to one user, consumed atomically (`usedAt IS NULL`); sent only to a verified address |
| E-mail verification | `src/server/auth/emailVerification.ts` | Token as above, purpose `VERIFY_EMAIL` |
| Route perimeter | `src/server/api/router.ts assertDeclaredRoutes` | Every route declares exactly one of `permission`, `access: "signed-in"` (21 routes), `public` (5 routes); build fails otherwise |
| CSRF | `router.ts assertSameOrigin` + `SameSite=lax` | Every non-GET API request is origin-checked; requests without `Origin` pass (AUTH-07) |
| Body limits | router `MAX_BODY`, `jsonBounds.ts` | 413 over the limit; JSON depth / size bounds |

## 2. Sessions

| Property | Where | Behaviour |
|---|---|---|
| Token | `session.ts generateToken` | 32 random bytes (base64url), opaque |
| Storage | `Session.tokenHash` | SHA-256 only; a database copy cannot open a session |
| Absolute expiry | `SESSION_TTL_SECONDS` | 7 days default; expired → revoked server-side + `SESSION_EXPIRED` audit |
| Idle expiry | `SESSION_IDLE_TIMEOUT_SECONDS` | 15 min default (shared POS terminals); background polling does not slide it; kitchen-display accounts exempt by role |
| Cookie | `src/server/auth/cookies.ts` | httpOnly, SameSite=lax, Secure in production, path `/`; sign-in over plain http refused on hosted |
| Revocation | `revokeToken`, `revokeAllForUser` and direct updates | Logout (one); password reset (all), password change (all but current); recovery-code redemption (all); assisted recovery (all); user deactivation (all); terminal revoke (its PIN sessions) |
| Authorization freshness | `src/server/auth/context.ts buildAccessContext` | Rebuilt from the database on every request from **active** memberships and an **active** user: a role change or deactivation applies on the next request without session rotation |

## 3. Owner recovery

| Path | Where | Controls |
|---|---|---|
| E-mail reset link | `account.ts`, `passwordResetMail.ts` | Verified address only; generic response; per-email 5/h and per-IP 20/15 min; sessions revoked on completion |
| Offline recovery codes | `recoveryCodes.ts`, `app/api/auth/recovery*` | 80-bit codes, salted SHA-256 (`restora-recovery-v1:<userId>:<code>`), single use, bound to the owner; redeem limits 10/15 min per IP, 5/h per e-mail; all sessions revoked |
| Support-assisted recovery | `assistedRecovery.ts`, `ownerRecoveryKey.ts` | Signed authorization, nonce single use, expiry, rate limits, sessions revoked |
| Notifications | `securityMail.ts` | Security notices by e-mail. **External dependency:** delivery requires a configured provider (Resend) |

## 4. Authorization (RBAC, tenant and outlet isolation)

- Permission registry and role map: `src/server/auth/rbac.ts`; role grants: `src/server/auth/grants.ts`
  (`assertCanGrant`: never above the actor's own rank; SUPER_ADMIN only by a super admin; organization-wide roles need
  `role.manage`; outlet roles need `staff.manage` at that outlet).
- Router: declared permission checked per request; every outlet named in query / body (`OUTLET_FIELDS`) must belong to
  the caller's organization (404 otherwise); services additionally call `assertOutletAccess` / `assertCan`.
- Organization isolation is application-layer (no PostgreSQL RLS; see `docs/v6/RESTORA_V6_SECURITY_PLAN.md`).

## 5. Desktop and cloud

| | RESTORA Desktop | Hosted |
|---|---|---|
| Server binding | `127.0.0.1` only (`desktop/main/processes.ts`) | public behind a proxy; client IP read `TRUSTED_PROXY_HOPS` from the right |
| Rate-limit store | memory (`desktop/main/main.ts` env) | `RATE_LIMIT_STORE`: memory (default) or database |
| Renderer ↔ main | `contextBridge` preloads expose a fixed API; handlers verify `e.sender` and the sender frame URL (`main.ts` ~196, ~284, ~785) | n/a |
| Print agent | per-launch token, constant-time compare; endpoint disabled outside the desktop (`app/api/desktop/print-agent`) | disabled |
| Cloud link (Cloud Sync) | device credential (90 days, SHA-256 stored at the cloud, encrypted locally with the OS keystore) | accepts `Authorization: Bearer <device credential>` (`src/server/sync/device.ts`) |
| Deferred features | cloudSync, guestQr, mobileApps answer 404 (`src/lib/edition.ts`) | all served |
| Offline | password, PIN, step-up and recovery codes work locally; no path skips authentication when offline | n/a |

## 6. Findings

| ID | Sev | Component | Finding |
|---|---|---|---|
| AUTH-01 | P1 | Cloud API / device credential | A device credential is accepted on every hosted API route, not only sync |
| AUTH-02 | P1 | Recovery / device credential | Password reset and recovery do not revoke the user's device credentials |
| AUTH-03 | P2 | Hosted rate limiting | In-memory store by default; nothing prevents scaling out with it |
| AUTH-04 | P2 | Audit | Failed sign-ins are not written to the audit log |
| AUTH-05 | P2 | Desktop local server | No Host allowlist: DNS rebinding can reach public endpoints |
| AUTH-06 | P3 | Passwords | bcrypt cost 10; passwords longer than 72 bytes are silently truncated |
| AUTH-07 | P3 | CSRF | Requests without an `Origin` header pass the same-origin check |
| AUTH-08 | P3 | Sign-in | "Account is inactive" confirms valid credentials of a disabled account |

### AUTH-01 (P1): device credential accepted as a full session on every hosted route
- **Evidence.** `src/server/api/router.ts` (~272–276): for any non-public route without a session cookie, when Cloud
  Sync is served, the router calls `resolveFromDeviceToken`. `src/server/sync/device.ts:273–306` builds the enrolling
  user's full access context, narrowed only to the device's outlet (`isOrgWide: false`). The only route class refused
  is step-up (`router.ts` ~330). TTL 90 days (`DEVICE_TTL_MS`). The module's own comment says the credential is for
  `/api/sync` and forwarded payments.
- **Attack.** Malware on the desktop, or a stolen machine, extracts the credential (it is decryptable by the logged-in
  Windows user) and calls hosted APIs with a manager's permissions for that outlet: customer data, exports, staff
  screens, finance reads, voids, without the password, the idle timeout or the session list.
- **Impact.** Account-level access for up to 90 days from one stolen device.
- **Remediation.** Route flag `device?: true`; the router accepts a device credential only on flagged routes
  (`/api/sync/*`, the forwarded-payment route used by `mirrorGuard`); otherwise 401.
- **Regression tests.** Device token on a sync route → 200; on staff / exports / finance / orders routes → 401;
  `tests/sync/*` unchanged and green.

### AUTH-02 (P1): reset and recovery leave device credentials alive
- **Evidence.** Reset `src/server/auth/account.ts:64`, password change `:228`, recovery codes
  `src/server/auth/recoveryCodes.ts:186`, assisted recovery `src/server/auth/assistedRecovery.ts:282` revoke `Session`
  rows only. `CloudDevice` is revoked only by an explicit device revoke (`device.ts:247, 259`). Deactivating the user
  does stop the device (it checks `user.active`, `device.ts:289`).
- **Attack.** After a compromise the owner resets the password or uses a recovery code; an attacker holding a device
  credential keeps access (amplified by AUTH-01).
- **Remediation.** `revokeUserDevicesTx(tx, userId, reason)` in the same transaction as the reset / recovery / "sign out
  everywhere"; audit row without the credential.
- **Regression tests.** After reset, recovery-code use and assisted recovery the device token is refused; audit row has
  no secret; local trading on the desktop is unaffected (it re-links).

### AUTH-03 (P2): hosted rate limiting in memory by default
- **Evidence.** `src/server/api/rateLimit.ts getRateLimitStore` (default `memory`); `.env.example:151`;
  `docs/deployment/RESTORA_RAILWAY_ENVIRONMENT_VARIABLES.md` (memory with `numReplicas: 1`); the production env checks
  in `src/server/config/env.ts` do not cover it.
- **Attack.** With N replicas, sign-in and recovery limits become N times higher; a serverless restart resets them.
- **Remediation.** Hosted production requires `RATE_LIMIT_STORE=database`, or an explicit single-instance
  acknowledgement variable; desktop unchanged.
- **Regression tests.** `tests/config/env-validation.test.ts` cases.

### AUTH-04 (P2): failed sign-ins not audited
- **Evidence.** `src/app/api/auth/login/route.ts` catch block writes an app-log line and increments an alert counter
  only; `login.ts` throws before any audit row.
- **Attack.** Credential stuffing against an owner leaves nothing the owner can see in the audit log.
- **Remediation.** `LOGIN_FAILED` audit row for an existing account (organization known): hashed e-mail, IP, user agent,
  reason class (password / inactive / throttled); never the password or the raw e-mail. Unknown accounts: app log only
  (no tenant to attribute). Same for PIN and recovery-code failures.
- **Regression tests.** One row per failure, no secret in `after`; unknown e-mail writes none; response and status unchanged.

### AUTH-05 (P2): DNS rebinding against the desktop loopback server
- **Evidence.** `assertSameOrigin` (`router.ts:141–157`) accepts an `Origin` equal to the request's `Host` /
  `X-Forwarded-Host`; `src/middleware.ts` has no Host allowlist.
- **Attack.** A web page whose host name re-resolves to 127.0.0.1 sends same-"origin" requests to the local server:
  public endpoints only (session cookies are scoped to 127.0.0.1 and are not sent), e.g. sign-in or recovery attempts.
- **Remediation.** On `AHAROS_DESKTOP=1`, refuse requests whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`;
  ignore `X-Forwarded-Host` on desktop.
- **Regression tests.** Foreign Host → refused; normal desktop host → served.

### AUTH-06 (P3): bcrypt cost and 72-byte truncation
- **Evidence.** `password.ts` `ROUNDS = 10`; `login.ts` accepts passwords up to 200 characters; bcrypt uses 72 bytes.
- **Remediation.** Reject passwords over 72 UTF-8 bytes when set or changed (clear message); raise cost to 12 with
  rehash on next successful sign-in after measuring desktop CPU cost.

### AUTH-07 (P3): requests without `Origin`
- **Evidence.** `router.ts:143` returns early when `Origin` is absent.
- **Assessment.** Low risk with `SameSite=lax` and modern browsers. Optional: also accept `Sec-Fetch-Site: same-origin`
  and refuse cookie-authenticated non-GET requests that carry neither.

### AUTH-08 (P3): inactive-account message
- **Evidence.** `login.ts` throws "Account is inactive" after a successful password check.
- **Remediation.** Generic 401; record the reason in the audit row (AUTH-04).

## 7. No P0

No evidence of: an authentication bypass, a route without an authorization declaration (enforced at build), cross-
organization or cross-outlet access (router outlet guard + services + `tests/security/cross-tenant.test.ts`), owner
escalation (`assertCanGrant`), session fixation (rotation at sign-in), plaintext or reversible credential storage, or
an offline path that skips authentication.

## 8. Existing security tests

`tests/auth/` (20 files: auth, auth-matrix, stage-a-rbac, effective-permissions, session-security, clock-skew,
session-activity-writes, multi-device, password-lifecycle, password-recovery-flows, password-reset-email,
owner-recovery, assisted-recovery, backup-owner, bootstrap, setup-guard-placement, staff-pin, pin-accept-target,
reauth-client), `tests/security/` (cross-tenant, tenant-scope-static), `tests/api/security.test.ts`,
`tests/api/same-origin.test.ts`, `tests/config/env-validation.test.ts`, `tests/desktop/shell-policy.test.ts`,
`tests/sync/*`. Gaps covered by this audit: device-credential scope (AUTH-01/02), failed-sign-in audit (AUTH-04),
desktop Host (AUTH-05).

## 9. Remediation order (needs approval)

1. AUTH-01, then AUTH-02 (P1), each with its regression tests and the narrow suites
   (`tests/auth tests/security tests/api/security.test.ts tests/sync`).
2. AUTH-03, AUTH-04, AUTH-05 (P2).
3. AUTH-06, AUTH-07, AUTH-08 (P3).

Production readiness additionally needs a review of deployment configuration, secret management (`AUTH_SECRET`,
provider keys), e-mail delivery for recovery, and operations procedures. Passing unit tests alone does not show it.

## 10. Remediation status (2026-11-16, branch `engineering/mega`, uncommitted working tree)

"Implemented + tested" means code and focused Vitest suites (SQLite test database) pass on the development PC. It
does NOT mean deployed, verified on PostgreSQL, verified in the packaged desktop app, or type-checked by a full
`tsc --noEmit` (see each row). Deployment verification is a separate status.

| ID | Status | Implementation | Tests |
|---|---|---|---|
| AUTH-01 | Done (commit a0188ec) | Route flag `device: true` | `tests/api/device-credential-scope.test.ts` |
| AUTH-02 | Done (commit a0188ec) | `revokeUserDevicesTx` on reset / recovery | `tests/auth/device-revocation.test.ts` |
| AUTH-03 | Implemented + tested | Hosted production requires `RATE_LIMIT_STORE=database` (startup refuses otherwise; staging must set it explicitly); hosted store failure fails closed: `RateLimitStoreUnavailableError` → 503 + Retry-After; desktop / local keep the per-process store | `tests/config/env-validation.test.ts`, `tests/api/rate-limit-store*.test.ts`. Not run against a real PostgreSQL |
| AUTH-04 | Implemented + tested | `server/auth/login.ts recordSignInFailure`: `LOGIN_FAILED` row (reason, request id, IP, UA) for a real account; unknown address → log only with a keyed `subjectRef`; throttled → log `rate_limited`, no row; best-effort awaited write, failure → error log + metric, still the generic 401. Covers the web sign-in and desktop device enrolment (both call `loginWithPassword`) | `tests/auth/sign-in-hardening.test.ts` |
| AUTH-05 | Implemented + tested (unit / route level) | `server/api/originPolicy.ts`: on `AHAROS_DESKTOP=1` only `localhost` / `127.0.0.1` Host names; middleware 421 on every path (matcher widened to all non-static paths) + `assertSameOrigin`; `X-Forwarded-Host` ignored on the desktop | `tests/api/origin-policy.test.ts`. Packaged-desktop E2E not run |
| AUTH-06 | Implemented + tested | `server/auth/password.ts`: scrypt (N=2^15, r=8, p=3) for new hashes, NFKC, no truncation, max 256 UTF-8 bytes; legacy bcrypt verified and upgraded on sign-in; no new dependency | `tests/auth/password-hashing.test.ts`, `sign-in-hardening.test.ts` |
| AUTH-07 | Implemented + tested | Missing Origin accepted only without `Sec-Fetch-Site` (non-browser) or with `same-origin`; `null` / malformed / non-http(s) Origin refused; `X-Forwarded-Host` limited to the last `TRUSTED_PROXY_HOPS` entries | `tests/api/origin-policy.test.ts`, `tests/api/same-origin.test.ts` |
| AUTH-08 | Implemented + tested | One `SignInFailedError` (401, "Invalid email or password") for unknown / wrong password / inactive; one scrypt + one bcrypt per attempt whatever the scheme | `tests/auth/sign-in-hardening.test.ts`, `tests/auth/auth.test.ts` |

Design decisions and residual risks:
- **AUTH-06 algorithm.** Argon2id needs a native package (not approved; awkward in the Electron build). Node's built-in
  scrypt is memory-hard, has no 72-byte limit and is available in Electron's Node (checked: Electron 44 / Node 24.21).
  bcrypt cost 12 in pure-JS bcryptjs took ~550 ms per check on the development PC, with no memory hardness. Measured
  scrypt ≈ 400 ms on the same PC (runs on the libuv thread pool, not the event loop). Staff PINs keep bcrypt (out of
  scope; lockout is their control).
- **AUTH-04 timing.** A refusal against a real account awaits one audit insert that an unknown address does not; the
  difference (a few ms) is small next to the ~400 ms hashing jitter and is sampled at most 10 times / 15 min per
  address by the sign-in limit. Accepted; documented.
- **AUTH-05 edge runtime.** The middleware reads `AHAROS_DESKTOP` at run time; `assertSameOrigin` (Node runtime)
  repeats the Host check for every state-changing API call, so protection does not depend on the edge reading the
  variable. Confirm in the packaged-desktop E2E (`desktop/e2e`) that the window, sign-in, printing and Cloud Mode work.
- **AUTH-07.** A browser too old to send `Origin` or `Sec-Fetch-Site` is treated as a non-browser client; the
  `SameSite=Lax` session cookie still protects it.
- **Password policy.** The existing rule "at least one letter" checks `[A-Za-z]`, so a password written only in a
  non-Latin script is refused. Pre-existing, unchanged here; consider a Unicode letter class.

## 11. Architecture decision (2026-11-16)

**KEEP EXISTING RESTORA AUTHENTICATION.** Better Auth is not installed or integrated (Owner decision, 2026-11-16).
Evidence: `docs/v6/BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`, which read `better-auth@1.7.25` source:
- session tokens are stored raw and looked up raw (`dist/db/internal-adapter.mjs`), whereas RESTORA stores only
  SHA-256 (§2): a database leak would become live sessions;
- `getSession` cannot be vetoed (existence + `expiresAt` only; sliding refresh; revocation deletes the row), so the
  idle timeout, `revokedAt`, terminal revocation and inactive-user checks could not be preserved directly;
- its sign-in would weaken AUTH-06 / AUTH-08 (no rehash hook, no inactive-account parity, single-scheme decoy);
- a hybrid would keep every RESTORA control and add a framework whose session contract is bypassed.

V6 item 6b is redefined as: meet the authentication security acceptance matrix using RESTORA's existing
authentication architecture (`docs/v6/RESTORA_V6_IMPLEMENTATION_PLAN.md`; matrix re-scoped in
`docs/v6/AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md` §0). Nothing in AUTH-01..08 is replaced: password hashing,
session management, device credentials and every security test stay as they are.

## 12. Final qualification (2026-11-16)

Results, classified PASS / FAIL / BLOCKED / NOT RUN, are in
`docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md`. No item failed.

| Item | Result |
|---|---|
| Q1 PostgreSQL rate-limit qualification | BLOCKED: no disposable PostgreSQL on this PC; shared databases deliberately not used |
| Q2 Packaged-desktop Host / DNS-rebinding E2E | NOT RUN: existing package predates AUTH-05; rebuild exceeds free RAM |
| Q3 Antideploy trusted-proxy hop count | BLOCKED: not guessed; needs Antideploy's proxy chain or an approved diagnostic deploy |
| Q4 Full SQLite regression | PASS: 321 files, 3,790 passed, 0 failed, 13 skipped |
| Q5 `tsc --noEmit` | NOT RUN: free RAM (vitest does not type-check) |
| Q6 Security review of the working tree | PASS: no code defect; deployment finding D1 (Antideploy must set `RATE_LIMIT_STORE=database` before the next deploy, or startup refuses) |

Test gaps found: no `AUTH_SECRET` rotation test (A-27); no L2 assertion of session-cookie flags (A-04) or of "no raw
session token stored" (A-05, proven indirectly).

**Update (later 2026-11-16):** the three gaps are closed at L2 (`tests/auth/auth-secret-rotation.test.ts`,
`tests/auth/session-credential-security.test.ts` 7B / 7C). The AUTH-06 rollback hazard (D4) is resolved by a marker
migration and a readiness guard (`docs/security/AUTH06_ROLLBACK_COMPATIBILITY.md`). `tests/auth` re-run on the final
tree: 25 files, 629 passed, 0 failed. Q1, Q2, Q3 and Q5 are unchanged (not signed off). Release-wide view:
`docs/security/RESTORA_SECURITY_RELEASE_AUDIT.md`, `docs/release/RESTORA_PRODUCTION_READINESS_MATRIX.md`.
