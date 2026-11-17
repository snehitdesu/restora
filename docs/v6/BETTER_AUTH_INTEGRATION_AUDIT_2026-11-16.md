# RESTORA: Better Auth integration audit

> **Historical architecture evidence.** Owner decision 2026-11-16: **KEEP EXISTING RESTORA AUTHENTICATION**. Better Auth
> is not installed or integrated. V6 item 6b was redefined accordingly (`RESTORA_V6_IMPLEMENTATION_PLAN.md`). This
> document is kept unchanged as the record of why. Qualification of the existing architecture:
> `docs/security/AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md`.

| | |
|---|---|
| Date | 2026-11-16 |
| Type | Read-only architecture audit. Nothing installed; no source, schema, migration, dependency or behaviour change |
| Code inspected | Branch `engineering/mega` at `0e847bc` **plus the uncommitted working tree** (AUTH-03 to AUTH-08 are implemented there but not committed) |
| Better Auth inspected | `better-auth@1.7.25` (npm `latest`), `@better-auth/core@1.7.25`, `@better-auth/prisma-adapter@1.7.25`, `@better-auth/telemetry@1.7.25`. The published tarballs were downloaded to a scratch folder and **read as source code only**: not installed, no scripts run, not added to the project |
| Prior work | `docs/v6/BETTER_AUTH_ARCHITECTURE_ASSESSMENT.md` (gate A, 2026-11-14, at `955eff3`, **before** AUTH-01 to AUTH-08) recommended "partially adopt", conditional on open questions OQ-1 to OQ-4. This audit answers those questions from source |

## Recommendation: **KEEP EXISTING AUTH**

Do not migrate to Better Auth, in full or as a hybrid, for the current scope. Revisit only if a concrete requirement appears that RESTORA cannot meet cheaply: social/OAuth sign-in, or a multi-tenant SaaS sign-up. Even then, prefer narrow single-purpose libraries for 2FA and passkeys over the framework (section 3.4).

Why:

1. **The earlier "partial adoption" was conditional on OQ-1, and OQ-1 fails.** Better Auth 1.7.25 stores the session token raw. It creates `token: generateId(32)` and looks sessions up with `where token = <cookie value>` (`dist/db/internal-adapter.mjs:304`, `:375-381`). No option or hook stores only a hash. RESTORA stores only `SHA-256(token)` (`src/server/auth/session.ts:34,53,88`). Adopting Better Auth sessions turns a database leak into live sessions. The earlier assessment's own fallback applies: "Better Auth for credential verification, password reset and two-factor only."
2. **That fallback now has almost nothing left to replace.** Since the earlier assessment, AUTH-06 replaced bcrypt with scrypt plus rehash-on-sign-in, and AUTH-08 made sign-in non-enumerating with constant-work decoys. Reset and verification tokens were already hashed and single-use (`passwordTokens.ts`). Better Auth's sign-in would be *weaker* than the current one on three tested properties (section 2.3).
3. **Session validation cannot be vetoed (OQ-4 fails).** `getSession` checks only that the row exists and `expiresAt` (`dist/api/routes/session.mjs:155-166`). It has no idle timeout, no `revokedAt` (revoking deletes the row) and no user-active check. Its refresh slides the absolute expiry. RESTORA would have to re-validate every request in its own wrapper anyway, which means two lookups and two sources of truth.
4. **Most of RESTORA's auth surface is out of Better Auth's reach.** This covers terminals, staff PIN, PIN approvals, step-up grants, recovery codes, support-signed recovery, cloud device credentials, the desktop Host allowlist and per-email rate limits. All of them stay whatever is chosen. Better Auth would sit beside them, not under them.
5. **Real costs, no current benefit.** It adds about 15 runtime packages to the Electron build, including a second zod (v4) and a second jose (v6). Every user is signed out at cutover. The tested, audited auth layer would be rewritten, putting about 630 auth/API/sync test cases at regression risk. The features it would add (2FA, passkeys, OAuth) are not in the desktop café scope.

**Decision needed from the Owner.** `docs/v6/RESTORA_V6_IMPLEMENTATION_PLAN.md` (row 6b) calls Better Auth a "mandatory V6 requirement". Accepting this recommendation means formally redefining 6b. One option is: "meet the 6b acceptance matrix with the existing layer; Better Auth not adopted (OQ-1 / OQ-4 failed)". Otherwise 6b stays open forever.

---

## 1. Compatibility assessment

| Question | Finding | Evidence | Verdict |
|---|---|---|---|
| Next.js | Project: `next 15.5.28`. Peer range: `^14 \|\| ^15 \|\| ^16` | `npm view better-auth@1.7.25 peerDependencies` | Compatible |
| React | Project 19.0.8; peer `^18 \|\| ^19` | same | Compatible |
| Prisma | Project resolves `prisma` / `@prisma/client` **6.19.3** (lockfile). Adapter peer `^5 \|\| ^6 \|\| ^7` | adapter `package.json` | Compatible (OQ-3 resolved) |
| SQLite + PostgreSQL | The Prisma adapter is provider-agnostic. RESTORA generates the PG schema from the SQLite one (`scripts/pg-schema.mjs`), and both migration trees must be hand-written (Better Auth's CLI generates a schema; it does not migrate) | `prisma/schema.prisma` (sqlite), `prisma/postgres/` | Compatible, at the cost of two migration trees per change |
| Node / Electron | Node 24 locally; Electron 44.5.1; Better Auth uses `node:crypto` scrypt with a pure-JS fallback | `dist/crypto/password.mjs` | Compatible |
| zod | Project `zod 3.25.76`; Better Auth depends on `zod ^4.5.4` | registry metadata | Second copy bundled; no conflict, more weight |
| jose | Project `jose 5.10.0`; Better Auth `jose ^6.2.3` | same | Second copy |
| Other runtime deps | `kysely`, `better-call`, `nanostores`, `defu`, `@noble/hashes`, `@noble/ciphers`, `@better-fetch/fetch`, `@better-auth/{core,utils,telemetry}` and **six adapters as hard dependencies** (prisma, kysely, drizzle, mongo, memory) | same | Supply-chain and desktop-bundle growth |
| Telemetry | `telemetry.enabled` defaults to `false` | `core/dist/types/init-options.d.mts:1552-1558` | Acceptable; pin it off explicitly |
| Session token storage | **Raw** in `session.token` | `internal-adapter.mjs:304,375` | **Fails RESTORA's bar (OQ-1)** |
| Session validation hook | None; existence + `expiresAt` only; sliding refresh | `routes/session.mjs:155-223` | **Fails (OQ-4)** |
| Password hash plug-in | `emailAndPassword.password.hash(password)` / `verify({hash, password})` → boolean | `init-options.d.mts:770-772`; `routes/sign-in.mjs:331` | Existing scrypt and bcrypt verify via a custom `verify`. Rehash needs an after-hook that re-reads the plaintext from the request body (OQ-2: possible, but awkward) |
| Existing user records | Better Auth keeps the password in `account` (`providerId="credential"`, `accountId=user.id`), not in `user`; `emailVerified` is a boolean (RESTORA has `emailVerifiedAt`); user has no `active` | `routes/sign-in.mjs:317-318` | Needs a new `Account` table + backfill + a boolean column |
| Cookies | Signed cookie (`token.HMAC`), httpOnly, SameSite=Lax, Secure on https; prefix configurable | `cookies/index.mjs:174` | Compatible, but the cookie name/value change breaks E2E storage state and the middleware presence check unless kept |
| CSRF / origin | `trustedOrigins` (static or function); Fetch-Metadata check; **falls back to `Referer` when Origin is absent** | `api/middlewares/origin-check.mjs:99-100,138` | Covers only Better Auth's own endpoints. RESTORA's `assertSameOrigin` (never reads Referer; AUTH-07) must still guard every other route |
| Desktop Host allowlist (AUTH-05) | Not provided | — | Stays in RESTORA |
| Rate limiting | Per IP + path; memory / database / secondary storage | `core/dist/db/get-tables.mjs:37-52` | RESTORA's per-email hashed keys, fail-closed hosted store (AUTH-03) and PIN/recovery policies have no equivalent; keep RESTORA's and disable Better Auth's on overlapping paths |
| Offline | Not a concept in Better Auth. The desktop works offline today because its server and SQLite are local | `desktop/main/main.ts:501-505` | Better Auth on the local server would also work offline, but adds nothing |
| Electron plugin | Only for signing in to a remote server (system browser + deep link). Cloud Sync is **deferred** in the desktop edition (`src/lib/edition.ts`) | — | No value in current scope |
| Organization / tenant model | Better Auth's organization plugin: owner/admin/member per organization. RESTORA: one org per user, outlet-scoped memberships, 11 roles, permission registry, catalogue vs outlet scope, `AccessContext` built from the DB per request | `context.ts`, `rbac.ts`, `grants.ts` | Not compatible; do not adopt |

## 2. Existing RESTORA authentication architecture

### 2.1 Components

| Concern | Implementation | Files |
|---|---|---|
| Identity | `User` (global unique email, one `organizationId`, `passwordHash`, `active`, `isSuperAdmin`, `emailVerifiedAt`) | `prisma/schema.prisma` |
| Passwords (AUTH-06) | scrypt N=2^15 r=8 p=3, 16-byte salt, NFKC, no truncation, self-describing `$scrypt$v=1$…`; legacy bcrypt verified and **rehashed on successful sign-in** with compare-and-set on the old hash | `server/auth/password.ts`, `login.ts:127,140-148` |
| Sign-in (AUTH-04, AUTH-08) | One 401 "Invalid email or password" for unknown / wrong / inactive; **one scrypt + one bcrypt per attempt whatever the stored scheme**; `LOGIN_FAILED` audit row for real accounts, keyed `subjectRef` log for unknown ones; replaces the browser's previous session | `login.ts`, `app/api/auth/login/route.ts` |
| Sessions | 32-byte opaque token, **only SHA-256 stored**; 7-day absolute expiry; 15-min idle timeout (activity written ≤ 1/min; background polls do not count; KDS exemption); `revokedAt` kept (audit `SESSION_EXPIRED`), clock-skew safe | `session.ts`, `cookies.ts` |
| Step-up | Password re-entry grants one scope for 5 min on the session row; PIN never satisfies it; device credentials refused | `reauth.ts`, `router.ts:347-350` |
| Shared terminals / staff PIN | Enrolled `Terminal` (hashed cookie token, revocation ends its PIN sessions); `StaffPin` bcrypt(userId:pin), weak-PIN list, lock → disable; PIN sessions carry `authMethod=PIN`, `terminalId`; one-shot `PinApproval` | `staffPin.ts` |
| Reset / setup / verify | `PasswordToken` (SHA-256 stored, single use, expiry, supersede/retire); email verification; security notices | `passwordTokens.ts`, `emailVerification.ts`, `securityMail.ts`, `passwordResetMail.ts` |
| Owner recovery | 10 offline recovery codes (80-bit, hashed and bound to the user); support-signed Ed25519 recovery (key held offline); both revoke sessions, tokens and **linked devices (AUTH-02)** | `recoveryCodes.ts`, `assistedRecovery.ts`, `ownerRecoveryKey.ts`, `devices.ts` |
| Device credentials (AUTH-01) | Cloud `CloudDevice` (SHA-256 token, 90 days, revocable, outlet-narrowed `AccessContext`); accepted **only** on routes flagged `device: true`; never for step-up | `server/sync/device.ts`, `router.ts:288-295` |
| Authorization / tenancy | `AccessContext` rebuilt from DB memberships on every request; route-level permission declaration required at module load (deny-by-default) + service `assertCan`; `assertNamedOutletsInOrg` cross-tenant guard | `context.ts`, `rbac.ts`, `router.ts`, `db/scope.ts` |
| CSRF / Origin (AUTH-05, AUTH-07) | Desktop Host allowlist (421 in middleware, 403 in router); Origin required for browsers (Sec-Fetch-Site rule), `null`/malformed refused, trusted `X-Forwarded-Host` hops only; Referer never used; SameSite=Lax | `originPolicy.ts`, `router.ts:151-173`, `middleware.ts` |
| Rate limiting (AUTH-03) | 30+ policies (login per email/IP, reset, reauth, PIN per terminal/IP, recovery, sync…); keys `policy:sha256(subject)`; memory or DB store; hosted production must use DB, fails closed (503) | `rateLimit*.ts`, `config/env.ts` |
| Middleware | Cookie/Bearer presence only + desktop Host check; authoritative checks server-side | `middleware.ts` |
| Desktop | Electron starts Next on 127.0.0.1 with local SQLite, per-install DPAPI-protected `AUTH_SECRET`, `RATE_LIMIT_STORE=memory`; sign-in fully local → works offline | `desktop/main/main.ts:501-505` |
| Tests | `tests/auth` 22 files / ~251 cases; `tests/api` 47 / ~303; `tests/sync` 5 / ~75; E2E: login, session, reauth, rbac, password-lifecycle, multi-device, owner-recovery | `tests/`, `e2e/` |

### 2.2 Known gaps in RESTORA (independent of Better Auth)

- No TOTP 2FA, no passkeys, no OAuth. Not required by the current desktop café scope.
- No "your active sessions / devices" screen for users. The data exists (`Session` has ip/UA/authMethod).
- AUTH-03 not run against a real PostgreSQL; AUTH-05 not run as a packaged-desktop E2E (both per `AUTHENTICATION_SECURITY_AUDIT.md` §10).
- AUTH-03 to AUTH-08 are **uncommitted** in the working tree.

### 2.3 Where Better Auth's default flow would be weaker (regressions to avoid)

| Property | RESTORA today | Better Auth 1.7.25 | Source |
|---|---|---|---|
| Session token at rest | SHA-256 only | Raw | `internal-adapter.mjs:304` |
| Idle timeout | 15 min, server-enforced | None | `routes/session.mjs` |
| Absolute expiry | Fixed 7 days | Slides on refresh (`updateAge`) unless disabled | `routes/session.mjs:180-216` |
| Revocation record | `revokedAt` + audit | Row deleted | `routes/session.mjs:163,482` |
| Inactive account | Same 401 as wrong password | Not checked; a hook veto surfaces as a different error ("Failed to create session") unless remapped | `routes/sign-in.mjs:352-356` |
| Timing for legacy-hash accounts | scrypt + bcrypt always | Unknown user: one `hash()`; known user: one `verify()`. With a dual-scheme `verify`, bcrypt and scrypt accounts differ in cost | `routes/sign-in.mjs:319-337` |
| Legacy rehash | Built in | No hook; after-hook re-reading body | — |
| Missing Origin | Referer never trusted | Falls back to Referer | `origin-check.mjs:100` |
| Rate-limit keys | Hashed; per email | Raw IP + path | `get-tables.mjs` |

## 3. Architecture options

### 3.1 Comparison

| Capability | A. Existing RESTORA | B. Full Better Auth | C. Hybrid (BA for credentials/sessions; RESTORA-specific security kept) |
|---|---|---|---|
| Email + password sign-in | ✅ hardened (AUTH-04/06/08) | ✅ but weaker defaults (2.3); needs custom hash/verify, active check, error remap | Same as B |
| Hashed sessions at rest | ✅ | ❌ (raw) | ❌ unless a custom adapter wrapper hashes `token` on every write and `where`: a de-facto fork of the storage contract |
| Idle timeout, `revokedAt`, clock-skew | ✅ | ❌ rebuild | RESTORA wrapper re-validates every request (double lookup) |
| Step-up grants | ✅ | Rebuild (`freshAge` is session age, not a scoped grant) | Keep RESTORA's; needs extra columns on BA's session |
| Staff PIN + terminals + approvals | ✅ | Rebuild as plugin | Keep; PIN sessions must be created through BA's internal adapter or kept separate (two session systems) |
| Owner recovery codes / support-signed | ✅ | Rebuild | Keep |
| Device credentials (AUTH-01/02) | ✅ | Rebuild | Keep |
| Reset / verification tokens | ✅ hashed | ✅ (`storeIdentifier: "hashed"`; `revokeSessionsOnPasswordReset` must be set; default false) | BA, but must also revoke linked devices (AUTH-02) and send RESTORA security notices via hooks |
| RBAC / tenancy | ✅ | Org plugin incompatible; keep RESTORA's | Keep |
| CSRF / Host allowlist | ✅ | Partial (own endpoints only) | Both run; two policies to keep consistent |
| Rate limiting | ✅ | Partial | Keep RESTORA's; disable BA's on overlapping paths |
| Offline desktop | ✅ | ✅ (local server) | ✅ |
| 2FA / passkeys / OAuth | ❌ | ✅ plugins | ✅, but the 2FA plugin manipulates BA sessions directly, so it only works if BA owns sessions |
| Existing sessions survive cutover | n/a | ❌ all users re-sign-in (hashes cannot become raw tokens) | ❌ same |
| New runtime dependencies | 0 | ~15 packages | ~15 packages |
| Code replaced | 0 | Most of `src/server/auth` (~3,000 lines) re-implemented as plugins | ~450 lines (`login.ts`, `session.ts`, login/logout routes, `passwordTokens.ts`), plus new glue of similar size |
| Risk to ~630 existing auth/API/sync test cases | None | Very high | High |

### 3.2 What Better Auth could replace vs what must remain

**Could replace (with configuration and glue):** email/password sign-in endpoint, logout, session issue/list/revoke, reset-password and email-verification token flows.

**Must remain in RESTORA under every option:** password hash format (custom `hash`/`verify`), inactive-account and enumeration handling, idle timeout and `revokedAt` semantics, step-up (`reauth.ts`), terminals / staff PIN / PIN approvals (`staffPin.ts`), recovery codes and support-signed recovery, linked-device revocation on recovery (AUTH-02), Cloud device credentials and their route scoping (AUTH-01), `AccessContext` / RBAC / tenant guard, desktop Host allowlist (AUTH-05), Origin policy for all non-BA routes (AUTH-07), rate-limit policies and fail-closed store (AUTH-03), failed-sign-in audit (AUTH-04), security notices.

### 3.3 Proposed target architecture (recommended: A)

No structural change. Same flow as today:

```
Browser / Electron window ──cookie aharos_session──▶ middleware (presence + desktop Host)
                                                        │
                                                        ▼
                         router / route handler: assertSameOrigin → rate limit
                                 → validateSession (hash lookup, revokedAt, absolute, idle)
                                 → buildAccessContext (DB memberships) → route permission gate
                                 → step-up grant (if declared) → service assertCan
Linked desktop ──Bearer device credential──▶ only routes with device:true (AUTH-01)
```

Follow-ups (each needs separate approval):
1. Commit AUTH-03 to AUTH-08 (currently uncommitted), after the narrow suites pass.
2. Close the two verification gaps: AUTH-03 on real PostgreSQL; AUTH-05 packaged-desktop E2E.
3. Re-scope V6 item 6b (see Recommendation).
4. Only if required later: TOTP 2FA via `node:crypto` HMAC (RFC 6238, no dependency) or a pinned small library; passkeys via `@simplewebauthn/server`. Both attach to RESTORA's existing sessions and step-up, with no framework swap.

### 3.4 If the Owner still requires Better Auth (option C, constrained)

The only shape that does not regress security:
- Better Auth owns **only** sign-in, reset and verification endpoints, with `session.storeSessionInDatabase` routed through a **custom adapter wrapper** that hashes `session.token` on create and on every lookup or delete. This is unsupported behaviour, so pin the exact version and test it.
- `disableSessionRefresh: true`; `expiresIn` = RESTORA TTL; RESTORA's `validateSession` stays authoritative (idle, `revokedAt`, active).
- Custom `password.hash`/`verify` delegating to `server/auth/password.ts`, plus an after-hook for rehash and a before-hook mapping inactive to the generic 401 with decoy work.
- `rateLimit.enabled: false` for BA paths (RESTORA's limiter in front); `trustedOrigins` function returning the exact desktop origin; RESTORA's `assertSameOrigin` and Host check in front of the BA handler.
- `telemetry.enabled: false`; `disableSignUp: true`; organization plugin not used.

Honest assessment: this keeps every RESTORA control *and* adds a framework whose core session contract has been bypassed. It is more code and more risk than option A for no capability gain.

## 4. Required dependencies (only for B or C)

`better-auth@1.7.25` (exact), which pulls `@better-auth/core`, `@better-auth/utils@0.5.1`, `@better-auth/telemetry`, all six `@better-auth/*-adapter` packages, `better-call@1.4.5`, `@better-fetch/fetch@1.3.3`, `kysely`, `nanostores`, `defu`, `jose@6`, `zod@4`, `@noble/hashes`, `@noble/ciphers`. Optional later: `@better-auth/electron`, `@better-auth/passkey`. Each needs Owner approval at an exact version (dependency register), a lockfile review and an `allowScripts` review for the Electron build. **Option A needs none.**

## 5. Database changes (only for B or C; none for A)

| Change | Detail |
|---|---|
| New `Account` | id, userId (FK), accountId (= user.id), providerId (`credential`), password, timestamps (+ OAuth columns if ever used). Backfill one row per `User` from `passwordHash` |
| `User` | Add `emailVerified Boolean` (backfill from `emailVerifiedAt IS NOT NULL`); map `name`/`email`; `image` optional. Keep `passwordHash` until rollback window closes |
| `Session` | Either map BA fields onto the existing table (`token`→`tokenHash` **only with the hashing wrapper**, `ipAddress`→`ip`, add `updatedAt`), or a new table. Keep `revokedAt`, `lastActivityAt`, `reauth*`, `authMethod`, `terminalId` |
| New `Verification` | identifier, value, expiresAt, timestamps; `storeIdentifier: "hashed"` |
| Rate limit table | Not needed if BA's limiter is disabled |
| Process | Hand-written migration in **both** `prisma/migrations` and `prisma/postgres/migrations`; update `scripts/pg-schema.mjs` DECIMAL_FIELDS if relevant and `EXPECTED_MIGRATION`; desktop upgrade path migrates installed SQLite files; never `db push` |

## 6. Security risks of migrating (B/C)

| # | Risk | Severity |
|---|---|---|
| S1 | Raw session tokens at rest: a DB or backup leak (desktop SQLite file, PG dump) yields live sessions | High |
| S2 | Idle timeout / terminal revocation / inactive-user checks bypassed by any code path that trusts `auth.api.getSession` directly | High |
| S3 | Enumeration regressions: different error for inactive accounts, timing difference between legacy-bcrypt and scrypt accounts | Medium |
| S4 | Reset without device revocation (AUTH-02 regression) or without session revocation (`revokeSessionsOnPasswordReset` default false) | High |
| S5 | Two CSRF/origin policies (Referer fallback in BA) diverging | Medium |
| S6 | Supply chain: ~15 new packages in the desktop bundle; framework release cadence (1.8 beta in flight) | Medium |
| S7 | Double or missing rate limiting on auth paths | Medium |
| S8 | Hash-wrapper adapter breaking silently on a Better Auth upgrade | High (C only) |

## 7. Migration risks (B/C)

- Every user signed out at cutover. Shared counter terminals need staff to sign in again mid-service, so the cutover must be timed for a closed restaurant. Each desktop changes only when it upgrades.
- Lockout if the custom `verify` mishandles bcrypt (`$2a$`/`$2b$`/`$2y$`) or the scrypt format.
- E2E storage state, middleware presence check and desktop all depend on the cookie name `aharos_session`.
- Two session systems during transition (BA password sessions and RESTORA PIN sessions) unless PIN sessions are also moved.
- Desktop installs on old schema versions must migrate offline; a failed migration leaves the café unable to sign in.
- Test rewrite volume: suites that construct sessions directly (`createSession`, `hashToken`) must change.

## 8. Test plan

**Option A (recommended):** run the existing suites. They are the acceptance evidence for 6b re-scoped.
- `npm test -- tests/auth tests/api tests/sync tests/config` on SQLite; `npm run test:pg` subset (auth, rate-limit-store) on PostgreSQL (AUTH-03 gap).
- E2E: `login`, `session`, `reauth`, `rbac`, `password-lifecycle`, `multi-device`, `owner-recovery`; desktop E2E for AUTH-05 Host refusal.
- Map each row of `docs/v6/AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md` to its existing test, and list uncovered rows.
- Run on the dev PC with the low-RAM discipline (narrow suites, one at a time).

**Options B/C (if chosen):** all of the above unchanged, plus:
- Session row contains no raw token (read DB after sign-in; compare to cookie).
- Idle expiry, absolute expiry without sliding, `revokedAt` honoured, inactive user → generic 401 with equal timing envelope.
- bcrypt fixtures (`$2a$`/`$2b$`/`$2y$`, >72-byte passwords) and scrypt fixtures sign in; rehash happens once; concurrent password change wins.
- Reset revokes sessions **and** linked devices; recovery paths unchanged.
- PIN, terminal revocation, step-up, device-credential scope regressions.
- Origin: missing Origin + Referer present → refused on BA endpoints too.
- One limiter per auth path; 429 counts verified.
- Upgrade test: a pre-migration SQLite desktop DB migrates and the Owner signs in offline.

## 9. Rollback strategy

- **A:** nothing to roll back.
- **B/C:** expand-only migrations (no column dropped; `User.passwordHash` stays and is written on every password change during the transition, i.e. dual-write). Put the BA handler behind a server-side switch (`AUTH_ENGINE=restora|better-auth`). Rollback = flip the switch and redeploy; users sign in again once. Desktop: the previous installer still reads the unchanged columns. Drop the new tables only after one full release without rollback.

## 10. Implementation phases and estimates

**Option A:** commit AUTH-03 to AUTH-08 (with authorization); close the PG and desktop E2E gaps; re-scope 6b. About 1-2 days.

**Options B/C**, as requested (estimates for one engineer, including tests; C is the lower bound, B the upper):

| Phase | Work | C (hybrid) | B (full) |
|---|---|---|---|
| 1. Configuration | Pin versions, dependency approval, `auth.ts` (custom hash/verify, telemetry off, sign-up off, rate limit off, trustedOrigins function, cookie name kept), Next handler mounted without path collisions | 2 d | 2 d |
| 2. Database | `Account`, `Verification`, `emailVerified`, session field mapping, hashing adapter wrapper; both migration trees; backfill script + dry-run report (case-duplicate emails) | 4 d | 4 d |
| 3. Owner authentication | Sign-in through BA with active check, enumeration parity, rehash hook, AUTH-04 audit | 3 d | 3 d |
| 4. Session migration | Forced re-sign-in plan; RESTORA `validateSession` over BA rows; idle/revokedAt; switch flag | 4 d | 8 d (rebuild idle, revoke, step-up as plugins) |
| 5. Reset + verification | BA flows with hashed identifiers, session + device revocation, security notices, Resend wiring | 3 d | 3 d |
| 6. RBAC + tenant | `AccessContext` from BA session user (unchanged logic); org deactivation | 1 d | 5 d (plus PIN/terminal/approvals as plugins) |
| 7. Desktop | Local BA on SQLite, exact-origin trust, offline sign-in, upgrade migration of installed DBs; Electron plugin deferred (Cloud Sync deferred) | 4 d | 6 d |
| 8. Regression + security | Full matrix (section 8) on SQLite, PG, browser, packaged desktop; external review | 5 d | 8 d |
| **Total** | | **≈ 26 days** | **≈ 39 days** |

Both totals buy **no new user-facing capability** unless 2FA/passkeys/OAuth are added afterwards, and those can be added to option A for a fraction of the cost.

## 11. Answers to the open questions from gate A

| | Question | Answer (better-auth 1.7.25 source) |
|---|---|---|
| OQ-1 | Session token hashed? | **No.** Raw `generateId(32)`, raw lookup (`internal-adapter.mjs:304,375-381`); secondary storage is also keyed by the raw token (`:331`). No option |
| OQ-2 | `password.verify` signature; rehash? | `verify({ hash, password }) → Promise<boolean>`; no user context; rehash only via an endpoint after-hook reading `ctx.body.password` |
| OQ-3 | Prisma 6 + SQLite/PG? | Yes: adapter peers `@prisma/client` / `prisma` `^5 \|\| ^6 \|\| ^7`; project resolves 6.19.3 |
| OQ-4 | Reject a session via hook? | **No** veto on `getSession`; only existence + `expiresAt`; endpoint after-hooks could rewrite the response but `auth.api.getSession` callers must still re-check |
