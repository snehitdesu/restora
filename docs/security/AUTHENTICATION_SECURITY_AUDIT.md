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
