# Better Auth migration plan

> **Not to be executed. Superseded 2026-11-16, kept as historical evidence.** Owner decision: keep existing RESTORA
> authentication; Better Auth rejected (`BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`). No migration in this plan runs.

| | |
|---|---|
| Work item | 6b (Better Auth), gate C plan. Runs only after Owner approval (gate B) |
| Status | Plan only, 2026-11-14. Nothing installed or migrated |
| Recommendation | **Partially adopt Better Auth** (`BETTER_AUTH_ARCHITECTURE_ASSESSMENT.md`) |
| Databases | SQLite (desktop, `prisma/migrations`) and PostgreSQL (hosted, `prisma/postgres/migrations`). Controlled migrations only; never `prisma db push`; no history rewritten |

## 1. Current architecture (data that must survive)

| Data | Today | Must be preserved as |
|---|---|---|
| User identity | `User.id` (cuid), `email` (globally unique), `name`, `organizationId`, `active`, `isSuperAdmin` | Same rows, same ids: Better Auth's `user` model maps onto `User` |
| Password | `User.passwordHash` (bcrypt, cost 10) | Credential `Account` row whose `password` holds the same bcrypt hash until the first successful sign-in rehashes it |
| Email verified | `User.emailVerifiedAt` | Kept; plus Better Auth's `emailVerified` boolean, backfilled `= emailVerifiedAt IS NOT NULL` |
| Memberships and roles | `Membership` | Untouched (RESTORA authorization) |
| Sessions | `Session` (SHA-256 `tokenHash`, step-up and terminal fields) | Not convertible: raw tokens are not stored. Ended at cutover; everyone signs in once |
| Reset, setup and verify links | `PasswordToken` (SHA-256, single use) | Outstanding links expire naturally (24 h); new links come from Better Auth once switched |
| Recovery codes, Owner recovery, terminals, PINs, device credentials | Own tables | Untouched |
| Audit trail | `AuditLog` (append-only, database-enforced) | Untouched; sign-in events keep being audited by RESTORA hooks |

## 2. Proposed architecture (data model)

- **`User`:** Better Auth `user` mapped onto it (`modelName: "User"`, fields mapped). New columns:
  - `emailVerified Boolean @default(false)`;
  - `image String?`.
- **`Account` (new):** `id`, `userId`, `accountId`, `providerId`, `password`, token fields for future OAuth, `createdAt`, `updatedAt`. Unique `(providerId, accountId)`.
- **`Verification` (new):** `id`, `identifier`, `value`, `expiresAt`, `createdAt`, `updatedAt`. `storeIdentifier: "hashed"`.
- **Sessions:** decided by OQ-1 and OQ-4.
  - **(a)** Better Auth's session mapped onto RESTORA's `Session`. This needs token hashing and the extra fields kept.
  - **(b)** A new `AuthSession` table, with RESTORA's `Session` kept for PIN and terminal sessions.
  - Under the fallback, RESTORA's `Session` stays the only session table.
- **IDs:** `advanced.database.generateId` returns a cuid for new rows; existing ids never change.

## 3. Compatibility findings

Covered in the assessment, §3. For the migration specifically:
- The CLI only generates schema. Migrations are written by hand, in both histories.
- The `verify` hook verifies bcrypt hashes.
- `revokeSessionsOnPasswordReset` must be set to `true`. RESTORA revokes every session on a password change today.

## 4. Database implications

| Step | Migration (both histories) | Kind | Rollback |
|---|---|---|---|
| M1 | `…_better_auth_tables`: `User.emailVerified`, `User.image`, `Account`, `Verification` (and `AuthSession` if option b) | Additive | The previous release ignores the new columns and tables |
| M2 | `…_better_auth_backfill` (SQL): one credential `Account` per `User` with `passwordHash`; `emailVerified` from `emailVerifiedAt` | Data, additive, idempotent (`ON CONFLICT DO NOTHING` / `INSERT OR IGNORE`) | Rows unused by the previous release |
| M3 (a later release) | Stop writing `User.passwordHash` | Code only | — |
| M4 (one release after M3, separate approval) | Drop `User.passwordHash` | Destructive; **not part of V6** | Needs its own approval |

Further rules:
- `readiness.EXPECTED_MIGRATION` moves with M1 and M2.
- An upgrade-path test (the previous-release database plus synthetic users), as done for increments 2 and 3.
- SQLite and PostgreSQL both, with schema diff "No difference".

## 5. Website integration

| Phase | Behaviour |
|---|---|
| P1 dual-read | Better Auth is mounted at its own path. RESTORA's login route still works. Both verify the same bcrypt hash |
| P2 switch sign-in | The login page calls Better Auth. On success a hook creates the RESTORA-side session data (step-up fields, `authMethod`), or the mapped session (option a). An audit row is written |
| P3 switch sessions | The router builds the `AccessContext` from `auth.api.getSession`. RESTORA's idle timeout, deactivation and terminal revocation are enforced in the session hook (OQ-4) |
| P4 reset | Forgot-password goes through Better Auth (`sendResetPassword` → Resend), with hashed verification tokens and revoke-on-reset. Old reset links stay valid until they expire |
| P5 retire | RESTORA's password login code is removed one release after P3. Recovery codes, assisted recovery, PIN and step-up remain |

## 6. Desktop integration

- **Local sign-in:** the same phases inside the desktop's local server (SQLite). The upgrade migration runs at install time through the existing upgrade path (backup first, as today).
- **Cloud Mode (increment 16):**
  - The Electron plugin signs in on the hosted site through the system browser and a deep link.
  - The desktop then requests a `CloudDevice` credential, through the existing `enroll` path, with the Better Auth session.
  - The plugin's local storage is encrypted with Electron `safeStorage`.
  - Device revocation is unchanged.

## 7. Offline security

- Local credentials only change on the desktop that holds them, or through sync after reconnection (Cloud Mode).
- **Password changed in the cloud while the desktop is offline:**
  - the old local password keeps working offline until the next sync;
  - sync then replaces the credential;
  - local sessions are revoked at that point.
- Recovery codes and assisted recovery work offline, unchanged.

## 8. Migration steps (gate C)

1. Gate B: the Owner approves the recommendation and exact versions; OQ-1 to OQ-4 are answered from the pinned source.
2. Install the pinned packages (lockfile reviewed). Unit spikes on a scratch SQLite and PostgreSQL database: bcrypt verify, rehash, session hook, token storage.
3. M1 and M2 migrations; upgrade-path and fresh-database tests on both providers.
4. P1 dual-read. Acceptance rows A-01 to A-08 are green.
5. P2 and P3. Rows A-09 to A-24 are green, plus the full regression suites (SQLite, PostgreSQL, browser).
6. P4. Reset rows are green, with the e-mail provider double.
7. Desktop: local sign-in offline; upgrade from the previous installer on the protected test VM only, with approval.
8. Commit locally per phase. No push, merge or deploy.

**Duplicate accounts.** Before M2, a read-only query lists users whose lower-cased e-mail collides. They are reported to the Owner and never merged automatically. M2 refuses to run while collisions exist.

**Existing sessions and tokens.**
- Sessions end at P3 (one sign-in per user).
- Outstanding reset and setup links keep working until expiry through the old path during P1 to P4.

## 9. Risks

As in the assessment (R1 to R10). Specific to migration:
- **M2 on a large hosted database:** the backfill is one INSERT … SELECT, run inside the migration transaction. It was measured on a synthetic 100k-user database before approval.
- **A partially applied migration:** readiness reports `failed` and the deploy stops (existing behaviour).

## 10. Test strategy

- Migration tests: an upgrade from the previous release with synthetic users (bcrypt hashes, verified and unverified, inactive, super admin) → every user signs in with the old password, and the hash is rehashed.
- The acceptance matrix rows at their levels.
- The existing auth suites unchanged.

## 11. Acceptance criteria

- Every existing user signs in with their existing password after the migration.
- No user, membership or audit row is changed or lost; ids are identical.
- `AUTHENTICATION_SECURITY_ACCEPTANCE_MATRIX.md` rows are verified.

## 12. External dependencies

- Owner approval of the packages.
- Resend for reset e-mails on hosted.
- Cloud Mode (16) for the desktop link.
- The protected test VM, with approval, for the installer upgrade.

## 13. Recommendation

**Partially adopt Better Auth**, migrated in the phases above. If OQ-1 fails, use the fallback (Better Auth for credentials, reset and two-factor; RESTORA sessions stay).
