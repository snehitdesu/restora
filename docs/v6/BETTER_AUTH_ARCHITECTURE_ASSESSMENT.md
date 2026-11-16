# Better Auth architecture assessment

> **Superseded 2026-11-16, kept as historical architecture evidence.** Its "partially adopt" recommendation was
> conditional on OQ-1..OQ-4. The follow-up audit read `better-auth@1.7.25` source: OQ-1 failed (session tokens stored
> raw) and OQ-4 failed (no session-validation veto). Owner decision: **keep existing RESTORA authentication; Better
> Auth not installed**. See `BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md` and the redefined 6b in
> `RESTORA_V6_IMPLEMENTATION_PLAN.md`. Note this document predates AUTH-01..08 (e.g. passwords are now scrypt, AUTH-06).

| | |
|---|---|
| Work item | 6b: Better Auth unified authentication (mandatory V6 requirement). Gate A of 3 |
| Status | Assessment complete, read-only, 2026-11-14 |
| What was done | No package installed; no authentication code changed |
| Next gate | **B: Owner approval** of the recommendation and the exact package versions |
| Companion documents | `BETTER_AUTH_MIGRATION_PLAN.md`, `UNIFIED_IDENTITY_ARCHITECTURE.md`, `AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md` |
| Evidence | Code at `955eff3` (`src/server/auth/*`, `src/middleware.ts`, `src/server/api/router.ts`, `src/server/api/rateLimit*.ts`, `src/server/sync/device.ts`, `desktop/main/main.ts`, `prisma/schema.prisma`, `package.json`); Better Auth documentation read 2026-11-14 |

## Recommendation: **Partially adopt Better Auth**

**Adopt Better Auth** as the credential-authentication and session-issuing layer, on the hosted website and on the desktop's local server. It covers:
- email and password sign-in;
- password reset;
- session creation, expiry, listing and revocation;
- trusted-origin and CSRF checks for its own endpoints;
- rate limiting for its own endpoints;
- a ready path to two-factor authentication and passkeys.

Adopt the official Electron plugin **only** for signing a desktop installation into Cloud Mode (increment 16).

**Keep in RESTORA:**
- all business authorization (roles, grants, restaurant and outlet isolation);
- staff PIN sessions at enrolled terminals;
- step-up re-authentication;
- the 15-minute idle timeout for shared terminals;
- Owner recovery codes and support-authorized Owner recovery;
- Cloud Mode device credentials;
- offline sign-in on the desktop.

Better Auth does not provide these in the form RESTORA needs, or the documentation does not say that it does. Replacing them would weaken working, tested controls.

**Conditions.** The recommendation holds only if gate B confirms OQ-1 to OQ-4 (section "Open questions"). If OQ-1 shows that Better Auth stores raw session tokens and offers no supported way to store a hash, the fallback is narrower:
- use Better Auth for credential verification, password reset and two-factor only;
- RESTORA's own hashed sessions stay.

This fallback is still a partial adoption. Security must not regress for the sake of the package.

**Why not full adoption.** RESTORA's own layer already exceeds Better Auth's defaults in places that matter for a restaurant: hashed session tokens, the idle timeout, PIN switching on shared terminals, step-up grants bound to a session, offline Owner recovery, and device credentials for sync. Full adoption would mean re-building all of these as plugins before reaching parity.

**Why not rejection.** The requirement is mandatory, and Better Auth adds real value:
- a maintained implementation of standard flows;
- two-factor authentication and passkeys, which RESTORA lacks;
- OAuth, if wanted later;
- an official Electron sign-in flow for the cloud link.

## 1. Current architecture

| Concern | Today | Where |
|---|---|---|
| Users | `User` (one organization; `email` globally unique; `passwordHash`; `emailVerifiedAt`; `isSuperAdmin`; `recoveryKeyHash`) | `prisma/schema.prisma` |
| Memberships and roles | `Membership` (user, organization, optional outlet, role, active). Roles: OWNER, AREA_MANAGER, ADMIN, MANAGER, STORE, KITCHEN, CAPTAIN, CASHIER, ACCOUNTANT, CUSTOMER, SUPER_ADMIN | `rbac.ts`, `grants.ts`, `context.ts` |
| Passwords | bcryptjs, 10 rounds | `password.ts` |
| Sessions | Opaque 32-byte token in the httpOnly cookie `aharos_session` (sameSite lax, secure in production). **Only the SHA-256 is stored** (`Session.tokenHash`). 7-day TTL. 15-minute idle timeout (configurable). `revokedAt`, `authMethod` (PASSWORD / PIN), `terminalId`, step-up grant fields | `session.ts`, `cookies.ts` |
| Middleware | Cookie presence only on protected pages. Full validation (database) in server components and the API router | `src/middleware.ts`, `src/server/api/router.ts` |
| Authorization | One path: an `AccessContext` built from the database on every request, never from client input. Services enforce permissions per outlet | `current-user.ts`, `rbac.ts`, `db/scope.ts` |
| CSRF | Origin check on state-changing requests (same host or the configured public origin) | `router.ts` `assertSameOrigin` |
| Rate limits | Per email (10 per 15 min) and per IP (50 per min) for login; re-auth, PIN, recovery and export limits. Memory or database store | `rateLimit*.ts` |
| Password reset, staff setup, email verification | One-time tokens, SHA-256 stored, single use (compare-and-set), expiring; a new token retires older ones | `passwordTokens.ts`, `emailVerification.ts` |
| Step-up | Re-enter the password; a 5-minute grant for one scope on the current session row | `reauth.ts` |
| Shared terminals | Enrolled terminals (hashed cookie token); staff PIN (bcrypt of user id + PIN; lockout); a PIN opens a new session and ends the previous one | `staffPin.ts` |
| Owner recovery | Offline recovery codes (80-bit, hashed, single use); support-authorized recovery with an Ed25519 key held offline by support | `recoveryCodes.ts`, `assistedRecovery.ts`, `ownerRecoveryKey.ts` |
| Desktop | Electron 44.5.1 starts the bundled Next.js 15.5 server on 127.0.0.1 with a local SQLite file and a per-install `AUTH_SECRET`. The window loads that origin. Sign-in is local, so it works offline | `desktop/main/main.ts` |
| Cloud Mode | Desktop ↔ hosted: a per-device credential (pairing code, or one password sign-in); SHA-256 stored; 90-day expiry; revocable; `Authorization: Bearer` on `/api/sync` | `src/server/sync/device.ts`, `CloudDevice`, `DevicePairing` |
| Tests | Auth, RBAC, re-auth, PIN, recovery, session and multi-device suites (SQLite + PostgreSQL); browser: `login`, `session`, `reauth`, `rbac`, `password-lifecycle`, `multi-device` | `tests/auth`, `tests/api`, `e2e` |

**Weaknesses found** (independent of Better Auth):
- No two-factor authentication.
- No passkeys.
- No OAuth.
- Password hashing is bcrypt at cost 10: acceptable, but below current guidance for new systems.
- The sessions list is not shown to users as "devices".
- Finding SEC-V6-01: the documentation claimed row-level security that does not exist (tracked under increment 4).

## 2. Proposed architecture

See `UNIFIED_IDENTITY_ARCHITECTURE.md`. In short:
- **One identity record per person**, keyed by today's `User.id`.
- **Better Auth handles** credentials, sessions and resets in each deployment: hosted PostgreSQL, and the desktop's local SQLite.
- **RESTORA builds the `AccessContext`** from Better Auth's session user plus `Membership`, exactly as today.
- **Desktop to hosted** links through the Electron plugin, then the existing device credential.

## 3. Compatibility findings (Better Auth documentation, read 2026-11-14)

| Topic | Finding | Source | Impact |
|---|---|---|---|
| Version | Docs index says 1.7.x is current; 1.8 is beta. The npm page was not reachable (HTTP 403), so the **exact version is unverified** | better-auth.com/docs/llms.txt | Pin an exact version at gate B |
| Core schema | Tables `user`, `session`, `account`, `verification`. **Password in `account`** (`providerId = "credential"`), not in `user`. User core fields: name, email, emailVerified, image, createdAt, updatedAt | /docs/concepts/database, /docs/authentication/email-password | New `account` and `verification` tables; backfill credentials |
| Session token | `session.token` "is also used as the session cookie". **Whether it is stored hashed: not stated** | /docs/concepts/session-management | **OQ-1** (critical: RESTORA stores only hashes today) |
| Names and IDs | `modelName` / `fields` mapping for user, session and account; `advanced.database.generateId` (function, `uuid`, `serial`, `false`) | /docs/concepts/database | Existing ids kept; new ids cuid-compatible via a function |
| Prisma | Separate package `@better-auth/prisma-adapter`; providers include sqlite and postgresql. The CLI **generates** the Prisma schema; it does not apply migrations | /docs/adapters/prisma, /docs/concepts/cli | Hand-written migrations in both histories (fits RESTORA's rule); **OQ-3** compatibility with Prisma 6.2 |
| Passwords | Default scrypt; custom `password.hash` / `password.verify` supported. bcrypt verification is not documented but possible through `verify` | /docs/reference/security, /docs/reference/options | Existing bcrypt hashes verified; rehash on next sign-in (**OQ-2**) |
| Reset | `requestPasswordReset` → `sendResetPassword({ user, url, token })`; `resetPassword`; token expiry 1 h by default; `revokeSessionsOnPasswordReset` (**default false**) | /docs/authentication/email-password | Must set revoke = true (RESTORA revokes today) |
| Verification tokens | `verification.storeIdentifier`: plain, hashed or custom | /docs/reference/options | Set hashed |
| Sessions | `expiresIn` 7 days, `updateAge` 1 day, `freshAge` 1 day; optional cookie cache; `listSessions`, `revokeSession`, `revokeOtherSessions`, `revokeSessions`; optional secondary storage | /docs/concepts/session-management | No idle timeout of its own: RESTORA keeps it (section 4) |
| CSRF / origins | Origin validation; Fetch Metadata on first sign-in; `trustedOrigins` (static, function, wildcard, custom schemes) | /docs/reference/security, /docs/reference/options | The desktop's port changes per launch: needs a function |
| Cookies | httpOnly; sameSite lax; Secure on https | /docs/reference/security | Same as RESTORA |
| Rate limit | On in production; 100 per 10 s default; memory default; database, secondary storage or custom; per-path rules | /docs/concepts/rate-limit | Configure the database store and RESTORA's numbers; keep one limiter per path (no double counting) |
| Next.js | `toNextJsHandler(auth)`; `getSessionCookie` checks presence only; full check via `auth.api.getSession` (Node runtime); `nextCookies()` plugin | /docs/integrations/next | Same pattern as RESTORA's middleware today |
| Electron | Official `@better-auth/electron`: system browser plus deep link (custom scheme in `trustedOrigins`), with a pasted-code fallback. **No offline support stated** | /docs/integrations/electron | Cloud Mode sign-in only, not local offline sign-in |
| Offline | Not stated (stateless mode is server-side, not client offline) | /docs/concepts/session-management | RESTORA's offline policy stays (section 4) |
| Organization plugin | Exists; default roles owner / admin / member | /docs/plugins/organization | **Not adopted**: RESTORA's role and outlet model is richer |
| 2FA / passkeys | `twoFactor` (TOTP, OTP, backup codes, trusted devices); `@better-auth/passkey` | /docs/plugins/2fa, /docs/plugins/passkey | Optional later, behind settings |

### Open questions for gate B

Each is to be answered from the source of the pinned version. Reading the source does not require installing it.

- **OQ-1.** Is `session.token` stored hashed, or can a supported option or hook store only a hash? If not, see the fallback in "Recommendation".
- **OQ-2.** The exact signature of `password.verify` in the pinned version. Can `verify` trigger a rehash (scrypt) on success, or does that need a hook after sign-in?
- **OQ-3.** `@better-auth/prisma-adapter` compatibility with Prisma 6.2 and with the SQLite + PostgreSQL dual-schema build (`scripts/pg-schema.mjs`).
- **OQ-4.** Can session lookup reject a session through a hook (for RESTORA's idle timeout, terminal revocation and organization deactivation) without forking the package?

## 4. Database implications

See `BETTER_AUTH_MIGRATION_PLAN.md`. In summary:
- **New tables** `Account` (credentials) and `Verification`.
- **Better Auth's session fields:** either map them onto RESTORA's `Session` (field mapping) or use a new table. This depends on OQ-1 and OQ-4.
- **Email verified:** a boolean for Better Auth beside `emailVerifiedAt`, backfilled.
- **No column dropped and no table rewritten.** Two controlled migrations in each history. `prisma db push` is never used.

## 5. Website integration

- A Next.js route handler for Better Auth's endpoints (`/api/auth/*`). It coexists with RESTORA's own auth routes during the transition; the paths must not collide.
- The login, logout, reset and session pages call Better Auth.
- Middleware keeps its presence check.
- The router builds the `AccessContext` from `auth.api.getSession`.

## 6. Desktop integration

- **Local sign-in:** the desktop's local server runs the same Better Auth configuration on SQLite, with:
  - `baseURL` = the local origin;
  - `trustedOrigins` = a function accepting `http://127.0.0.1:<this launch's port>`.

  Sign-in therefore stays local and works offline, exactly as today.
- **Cloud Mode:** the Electron plugin opens the hosted sign-in in the system browser, returns by deep link, and the desktop then exchanges that session for the existing per-device credential (`CloudDevice`). No server secret is embedded in the app.
- **Credential storage:** the plugin's client storage is a file in `userData` by default. It must be protected with Electron `safeStorage` (OS-protected, DPAPI on Windows).

## 7. Offline security

Better Auth provides no offline mode, so RESTORA's policy is explicit (details in `UNIFIED_IDENTITY_ARCHITECTURE.md` §Offline):
- **Desktop.** The desktop authenticates against its own local database. It works with no internet, and authorization still comes from local memberships.
- **Cloud changes.** A password change or role change made in the cloud reaches the desktop only with sync. Until then the local credential stays valid; this is the accepted offline window. Revocation applies when the desktop reconnects.
- **Locked-out Owner offline.** Recovery codes keep working offline, unchanged.

## 8. Migration steps

The steps are in `BETTER_AUTH_MIGRATION_PLAN.md`:
1. Add tables.
2. Backfill credentials.
3. Dual-read.
4. Switch sign-in.
5. Switch sessions.
6. Retire the old code paths after a release.

## 9. Risks

| # | Risk | Severity | Mitigation |
|---|---|---|---|
| R1 | Session tokens stored raw (OQ-1): a database leak becomes live sessions | High | Resolve OQ-1 first; otherwise keep RESTORA sessions (fallback) |
| R2 | Losing controls Better Auth lacks (idle timeout, PIN terminals, step-up, recovery, device credentials) | High | Keep them in RESTORA; hook into session validation (OQ-4); acceptance matrix rows A-14 to A-22 |
| R3 | Every user signs in again at cutover (existing tokens are only hashes) | Low | Announce it; time it at a quiet period; the desktop changes only with its upgrade |
| R4 | bcrypt verification or rehash mistakes lock users out | High | `verify` falls back to bcrypt; rehash only after success; tests with real fixtures; old hash kept until the rehash |
| R5 | Two rate limiters on one path (double counting) or none | Medium | One limiter per path, chosen explicitly; tests |
| R6 | Desktop trusted origin with a per-launch port is too wide (`127.0.0.1:*`) | Medium | Function returning this launch's exact origin; tests |
| R7 | Dependency risk: new packages, version churn (1.8 beta), adapter / Prisma compatibility | Medium | Pin exact versions; OQ-3; lockfile reviewed; Owner approval |
| R8 | Duplicate accounts (email case, the CUSTOMER role) | Medium | Lower-case uniqueness check before backfill; report, never merge automatically |
| R9 | Organization deactivation and membership changes not reflected in Better Auth sessions | High | `AccessContext` stays database-built per request (unchanged); session hook rejects deactivated users |
| R10 | Cookie name change breaks middleware, E2E storage state and desktop | Low | Keep the cookie name via configuration, or migrate all three together |

## 10. Test strategy

See `AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md`. Each row runs at:
- domain / service level on SQLite and PostgreSQL;
- API level;
- browser (hosted build);
- desktop E2E (local sign-in offline; Cloud Mode link).

Plus the regression run of every existing auth suite, unchanged.

## 11. Acceptance criteria

All rows of `AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md` are verified at their stated levels. Installing the package counts for nothing.

## 12. External dependencies

- Owner approval (gate B) of the recommendation and of each package at an exact version: `better-auth`, `@better-auth/prisma-adapter`, and later `@better-auth/electron` and `@better-auth/passkey`.
- An email provider (Resend) for reset links on hosted (already in the dependency register).
- Cloud Mode (increment 16) for the desktop link.

## 13. Sequence

The plan order is unchanged (`RESTORA_V6_IMPLEMENTATION_PLAN.md`):
1. 3b and 3c.
2. Increments 4 (tenant-scope test), 5 (least privilege) and 6 (setup and recovery baseline).
3. **6b gate C (implementation)**, once gate B is approved.
4. The desktop Cloud Mode part with increment 16.
