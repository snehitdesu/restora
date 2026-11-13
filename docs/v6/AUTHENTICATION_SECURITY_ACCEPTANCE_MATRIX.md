# Authentication security acceptance matrix (work item 6b, Better Auth)

| | |
|---|---|
| Status | Defined 2026-11-14. **Every row is NOT STARTED**: no implementation exists. A row is VERIFIED only with evidence at the levels it lists. Installing the package verifies nothing |
| Levels | L2 SQLite automated · L3 PostgreSQL automated · L4 browser (hosted build) · L5 desktop E2E |
| Recommendation under test | **Partially adopt Better Auth** (`BETTER_AUTH_ARCHITECTURE_ASSESSMENT.md`) |

## 1. Current architecture

The baseline that must not regress: RESTORA's existing auth suites. They keep running unchanged in every gate-C commit:
- `tests/auth`;
- `tests/api/security.test.ts`, `route-perimeter.test.ts`;
- the re-auth, PIN, recovery and multi-device tests;
- E2E `login`, `session`, `reauth`, `rbac`, `password-lifecycle`, `multi-device`.

## 2. Proposed architecture

As in `UNIFIED_IDENTITY_ARCHITECTURE.md`.

## 3. Matrix

| ID | Requirement | Attack / failure covered | Levels |
|---|---|---|---|
| A-01 | An existing user signs in with the existing password after migration; the hash is rehashed once; the old hash is never used again after the rehash | Lock-out by migration | L2 L3 L4 L5 |
| A-02 | A wrong password and an unknown e-mail give the same response, status and comparable timing | Account enumeration | L2 L3 L4 |
| A-03 | Per-email and per-IP limits on sign-in (10 per 15 min, 50 per min) apply exactly once per request; spoofed `X-Forwarded-For` does not reset them | Brute force, credential stuffing | L2 L3 |
| A-04 | A session cookie is httpOnly, sameSite lax, and Secure on https; Secure is never set on loopback desktop | Token theft through XSS; desktop cookie loss | L2 L4 L5 |
| A-05 | Session tokens are stored only as a hash (OQ-1); a copy of the session table cannot open a session | Database leak becomes session hijack | L2 L3 |
| A-06 | A new session id on every sign-in; a pre-set cookie is never adopted | Session fixation | L2 L4 |
| A-07 | Expired sessions are refused; the absolute TTL is 7 days (configurable) | Stale session reuse | L2 L3 |
| A-08 | Idle timeout (15 min default) still revokes shared-terminal sessions | Unattended POS | L2 L3 L4 |
| A-09 | Sign-out revokes the server session (the replayed cookie is refused) | Session replay | L2 L3 L4 |
| A-10 | "Sign out everywhere" and revoking one listed session work; the revoked session is refused at once | Lost device | L2 L3 L4 |
| A-11 | A password change or reset revokes every other session (`revokeSessionsOnPasswordReset: true`) | Attacker keeps access after reset | L2 L3 L4 |
| A-12 | Reset tokens: stored hashed, single use (a concurrent double use gives one success), expire in 1 h, bound to the user; an invalid or expired token gives a generic error | Reset abuse | L2 L3 L4 |
| A-13 | Reset requests for unknown e-mails look identical to known ones; only verified addresses receive links | Enumeration; mail to a wrong address | L2 L3 |
| A-14 | Cross-origin state-changing requests to Better Auth and RESTORA endpoints are refused; the desktop accepts exactly its own `127.0.0.1:<port>` | CSRF | L2 L4 L5 |
| A-15 | A Better Auth session never grants a role: a user without a membership in restaurant B gets 404 on B's resources | Cross-restaurant access | L2 L3 |
| A-16 | Manager → Owner-only actions refused; Cashier → finance refused (B-11 matrix); the role comes from the database per request | Privilege escalation | L2 L3 L4 |
| A-17 | A deactivated user or membership loses access on the next request, even with a live session | Stale authorization | L2 L3 |
| A-18 | Step-up: a sensitive action without a fresh grant is refused; a grant is scoped, expires (5 min), dies with the session and is not usable from another session | Unattended privileged session | L2 L3 L4 |
| A-19 | PIN sign-in only on an enrolled, unrevoked terminal; lockout after failures; revoking a terminal ends its PIN sessions | Shared-terminal abuse | L2 L3 L4 |
| A-20 | Recovery codes (offline): single use, bound to the owner, all sessions revoked after use; work with no internet on desktop | Owner lock-out; code reuse | L2 L3 L5 |
| A-21 | Support-authorized recovery is unchanged (signature check, nonce single use, expiry) | Forged recovery | L2 L5 |
| A-22 | Cloud Mode: the desktop signs in through the system browser and deep link; only a `CloudDevice` credential is kept, encrypted with `safeStorage`; no server secret in the app | Secret extraction from the app | L5 |
| A-23 | A revoked or expired device credential is refused by `/api/sync`; local trading continues | Stolen desktop | L2 L3 L5 |
| A-24 | Offline desktop: sign-in, PIN, step-up and recovery codes work with the network off; a role, deactivation or password change made in the cloud applies at the next sync | Offline availability; revocation after reconnect | L5 |
| A-25 | Audit: every sign-in, failure, sign-out, reset, revocation and recovery writes an audit row without secrets or tokens | Forensics; secret leakage in logs | L2 L3 |
| A-26 | No secret, token or password appears in logs, errors or API responses (log scan in tests) | Secret exposure | L2 L3 |
| A-27 | `AUTH_SECRET` rotation: sessions created before rotation are refused or re-validated per documented behaviour; rotation procedure tested | Secret rotation | L2 L3 |
| A-28 | Migration: user ids, memberships, roles and audit rows identical before and after; duplicate lower-cased e-mails block the backfill with a report | Data loss; duplicate accounts | L2 L3 |
| A-29 | SQLite and PostgreSQL: fresh migrate, upgrade from the previous release, schema diff "No difference" | Schema drift | L2 L3 |
| A-30 | The full existing regression suites stay green (SQLite full, PostgreSQL affected files, browser full, desktop E2E) | Regression | L2 L3 L4 L5 |
| A-31 (later, optional) | Two-factor (TOTP and backup codes) for Owner and Admin, behind a setting | Password-only compromise | L2 L3 L4 |
| A-32 (later, optional) | Passkeys on hosted (`rpID` = public domain) | Phishing | L4 |

## 4. Database implications

Rows A-05, A-28 and A-29.

## 5. Website integration

Rows marked L4.

## 6. Desktop integration

Rows marked L5. Installer upgrade tests run only in the protected test VM with Owner approval.

## 7. Offline security

Rows A-20, A-23 and A-24.

## 8. Migration steps

Each phase of `BETTER_AUTH_MIGRATION_PLAN.md` §8 names the rows it must turn green.

## 9. Risks

A row that cannot reach its level (for example L5 without the VM, or L4 reset without an e-mail double) is reported as **BLOCKED** with its reason, never as passed.

## 10. Test strategy

- Synthetic users only, on isolated SQLite and disposable PostgreSQL databases.
- No production data.
- Concurrency rows (A-03, A-12) run on PostgreSQL with real parallel requests.

## 11. Acceptance criteria

Rows A-01 to A-30 verified at their levels. Rows A-31 and A-32 are optional and follow Owner choice.

## 12. External dependencies

- Owner approval of the packages.
- An e-mail provider double for reset rows; Resend for the hosted check.
- Cloud Mode (16) for A-22 and A-23.
- The protected test VM (approval) for the installer rows.

## 13. Recommendation

**Partially adopt Better Auth**, gated by this matrix.
