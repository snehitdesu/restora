# Unified identity architecture (RESTORA website, desktop, Cloud Mode, future mobile)

> **Superseded 2026-11-16, kept as historical evidence.** The principle "authentication moves to Better Auth" was
> rejected by Owner decision (`BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`). Authentication AND authorization stay in
> RESTORA's existing architecture (`src/server/auth`, `docs/security/AUTHENTICATION_SECURITY_AUDIT.md`). The
> authorization and offline sections still describe current behaviour; the Better Auth sections do not apply.

| | |
|---|---|
| Work item | 6b (Better Auth), architecture. Gate A document |
| Status | Design, 2026-11-14. Nothing implemented |
| Principle | **Authentication** (who you are) moves to Better Auth. **Authorization** (what you may do, where) stays RESTORA's, built from the database on every request |
| Out of scope (V6) | Multi-restaurant and multi-outlet portfolio access, central identity across organizations, OAuth sign-in providers (possible later) |

## 1. Current architecture

| Client | Identity today |
|---|---|
| Website (hosted) | Password sign-in → RESTORA session cookie → `AccessContext` from `Membership` |
| Shared terminal (website or desktop) | Enrolled terminal plus staff PIN → a new session per person; step-up for sensitive actions |
| Desktop (Electron 44.5.1) | Local Next.js server and local SQLite: the same password and PIN sign-in, offline |
| Cloud Mode (desktop ↔ hosted) | `CloudDevice` bearer credential (pairing code or one password sign-in); `/api/sync` |
| Mobile (captain app) | Web app in the browser: the same session cookie |

## 2. Proposed architecture

```
            ┌─────────────────────── hosted (PostgreSQL) ───────────────────────┐
browser ──▶ │ Better Auth (credentials, sessions, reset, 2FA/passkeys later)    │
            │   └─ session hook: idle timeout, user active, terminal revoked    │
            │ RESTORA: AccessContext ← Membership (roles × outlets) per request │
            │ RESTORA: step-up grants, PIN terminals, recovery, audit           │
            └───────────────▲───────────────────────────────────────────────────┘
                            │ Cloud Mode: system browser + deep link (Electron plugin)
                            │ → CloudDevice credential (Bearer) for /api/sync
            ┌───────────────┴──────── desktop (SQLite, offline-capable) ────────┐
Electron ─▶ │ local server: the same Better Auth configuration (local accounts)  │
window      │ RESTORA authorization, PIN terminals, recovery codes — unchanged   │
            └────────────────────────────────────────────────────────────────────┘
```

- **One person = one `User` row per deployment**, with the same id where Cloud Mode syncs accounts (increment 16 decides account sync).
- **Roles are never taken from Better Auth.** The organization plugin is not used, because its owner / admin / member roles cannot express outlet-scoped roles. A Better Auth session only says "this is user X". X's permissions come from active memberships, per outlet, for this request.
- **Restaurant isolation is unchanged:** every service checks the `AccessContext` organization and outlets. An authenticated user with no membership in a restaurant sees nothing of it.
- **Super admin** remains a RESTORA flag, never a Better Auth role.

## 3. Compatibility findings

The assessment, §3. The points that shape this architecture:
- Better Auth has no offline mode.
- Its Electron plugin is a remote-server sign-in.
- Its sessions have no idle timeout.
- Its organization plugin's roles are too coarse.

## 4. Database implications

The migration plan, §2 and §4. Identity tables are added; authorization tables are untouched.

## 5. Website integration

- Sign-in, sign-out, reset, verification and session list go through Better Auth endpoints.
- RESTORA pages render the forms.
- The API router resolves the session through Better Auth, then builds the `AccessContext`.
- Step-up re-authentication re-verifies the password through Better Auth's credential check and writes the grant on RESTORA's session data (unchanged semantics).
- Rate limits: a single limiter per path, using RESTORA's policies (10 per email per 15 min; 50 per IP per min) in the database store on hosted.

## 6. Desktop integration

### Local sign-in
- The local server runs the same Better Auth configuration on SQLite.
- `baseURL` is the local origin.
- `trustedOrigins` is a function that returns exactly this launch's `http://127.0.0.1:<port>`.

### Cloud Mode link (increment 16)
1. The desktop opens the hosted sign-in in the system browser (Electron plugin).
2. It returns through the app's deep link.
3. It exchanges the resulting session for a `CloudDevice` credential (existing enrol path, permission-checked).
4. The browser session is discarded; only the device credential is kept.

### Secret storage
- Device credentials and plugin storage are encrypted with Electron `safeStorage` (OS-protected; DPAPI on Windows).
- No server secret (`AUTH_SECRET` of the hosted site, provider keys) is ever in the desktop app.
- The desktop's own `AUTH_SECRET` is per install, as today.

### Device management
The existing device controls remain:
- `CloudDevice` list, revoke and expiry (90 days);
- terminal enrolment and revocation.

Better Auth's `listSessions` / `revokeSession` add a per-user "signed-in devices" page on hosted.

## 7. Offline security

Offline authentication and authorization policy for the desktop:

| Situation | Rule |
|---|---|
| Internet down | Sign-in, PIN switching, step-up and recovery codes work against the local database. Authorization comes from local memberships |
| Role or membership changed in the cloud | Applied on the next sync. Until then the local role stands (the offline window). Sensitive local actions still need step-up |
| User deactivated in the cloud | On sync: local sessions revoked and sign-in refused. Until sync: allowed (offline window) |
| Device revoked in the cloud | Sync is refused (bearer rejected). Local operation continues, so the restaurant keeps trading; the desktop shows "link revoked". It re-pairs with a manager |
| Password changed in the cloud | The local credential is replaced on sync, and local sessions are revoked |
| Long offline | No forced lock-out: local trading must not depend on the internet. The Owner sees the last-sync age; a configurable warning appears after N days (default 7) |

## 8. Migration steps

The migration plan, §8. Website first, then the desktop with its next installer, then the Cloud Mode link with increment 16.

## 9. Risks

The assessment, R1 to R10. Architecture-specific:
- **Identity drift** between a desktop and the cloud while offline: bounded by the offline window and resolved at sync, with the cloud authoritative for cloud-created users.
- **A deep-link scheme hijack** by another app: mitigated by the plugin's code exchange and the device credential being bound to an install id.

## 10. Test strategy

The acceptance matrix. In particular:
- offline desktop sign-in with the network disabled;
- a role change applied at sync;
- revocation at reconnection;
- cross-restaurant isolation with a user authenticated in two deployments.

## 11. Acceptance criteria

The acceptance matrix rows A-01 to A-30 at their levels.

## 12. External dependencies

- Owner approval of the packages.
- Cloud Mode (16).
- The Resend e-mail provider (hosted reset).
- For future mobile apps, the Expo integration is not assessed here.

## 13. Recommendation

**Partially adopt Better Auth** under this architecture: Better Auth authenticates; RESTORA authorizes, isolates restaurants, and keeps its terminal, step-up, recovery, device and offline controls.
