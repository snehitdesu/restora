# AUTH-06 rollback compatibility (password hashing scrypt / bcrypt)

| | |
|---|---|
| Date | 2026-11-16 |
| Branch / base | `engineering/mega` @ `0e847bc` + uncommitted working tree |
| Finding | D4 in `AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md` (reproduced by `tests/auth/password-rollback-compat.test.ts`) |
| Decision | **Forward-only password scheme + enforced downgrade refusal** (marker migration + readiness guard) |
| Status | Implemented and tested at L2 (SQLite). PostgreSQL run of the same guard: **NOT RUN** (no PostgreSQL here; runs in CI) |

## 1. The problem

`src/server/auth/password.ts` hashes every new password with scrypt (`$scrypt$v=1$ln=15,r=8,p=3$…`) and re-hashes a
legacy bcrypt hash to scrypt after the next successful sign-in. Builds released before AUTH-06 (rc.6 and older) verify
bcrypt only. Their `bcryptjs.compare` answers `false` for a scrypt hash (no exception, no write), so an older build
running on a database the current build has used:

- answers the generic 401 to every account that signed in once on the new build, or whose password was set or changed
  there (bootstrap, staff creation, reset, recovery);
- keeps working for accounts that never signed in on the new build.

There is no corruption. It is an account lockout. Recovery on the older build (reset link, recovery code,
support-signed recovery) still works, because those credentials are SHA-256 at rest and their modules are
byte-identical in both builds (`password-rollback-compat.test.ts`, "recovery credentials…").

## 2. Options evaluated

| # | Option | Verdict | Reason |
|---|---|---|---|
| 1 | Compatibility release that verifies both schemes but keeps writing bcrypt, then switches to scrypt one release later | **Rejected** | Weakens hashing for every password set during the compatibility window (bcrypt cost 10, 72-byte truncation). The brief forbids weakening hashing. It also does not help: the rollback target (rc.6) is already shipped and cannot be changed. |
| 1b | Same, but only defer the *re-hash* of existing bcrypt hashes (new passwords still scrypt) | Not adopted | Shrinks the blast radius but leaves every new or changed password unreadable by rc.6, so rollback is still unsafe. It adds a flag to remove later, and still needs option 3. |
| 2 | Forward-fix only (never roll back across AUTH-06) | **Adopted (policy)** | The only policy that never weakens or rewrites hashes. On its own it relies on operators remembering it. |
| 3 | Downgrade protection: make older builds refuse the database | **Adopted (enforcement)** | Turns a silent lockout into a refusal at start-up. Details in §3. |
| 4 | Database / application version compatibility rule | **Adopted** | Readiness now refuses a database migrated by a newer build (§3.2). |
| 5 | Convert scrypt back to bcrypt for a rollback | **Forbidden** | Impossible without the plaintext. It would also mean a silent rewrite of password records. |

## 3. What was implemented

### 3.1 Marker migration (desktop: older builds refuse the database)

`prisma/migrations/20261116100000_auth06_password_scheme_marker/migration.sql` and the identical PostgreSQL copy
contain only comments. There is no schema change, and `splitSqlStatements` yields no statement. The migration exists to
be recorded in `_prisma_migrations`.

Every desktop build since `ad547ae` (2026-10-04) runs `desktop/runtime/migrator.ts` at start-up. That migrator refuses a
database holding a migration it does not know: "the database was written by a newer version". It refuses before taking
a backup or touching the file. `migrator.ts` and `sqlSplit.ts` are byte-identical between rc.6 (`0b776af`) and HEAD
(`git diff 0b776af HEAD -- desktop/runtime/migrator.ts desktop/runtime/sqlSplit.ts` is empty). So:

- this release applies the marker at its first start, **before** the server can write any scrypt hash (the migrator
  runs before the server starts);
- rc.1 to rc.6, the installer or portable build, started on that database afterwards, refuse to open it, and no
  account is locked out.

`EXPECTED_MIGRATION` (`src/server/ops/readiness.ts`) is now the marker, so the hosted readiness probe also requires it.

### 3.2 Readiness refuses a database newer than the build (hosted, this build onward)

`checkMigrations` now reports `failed` (log event `database_newer_than_build`) when an applied migration's name sorts
after `EXPECTED_MIGRATION`. Prisma names begin with a UTC timestamp, so a later name means a newer build wrote it. A
rolled-back attempt does not count.

**Limitation:** this protects rollbacks *to this build or later*. Hosted builds already shipped (Antideploy deployment
`264e7bfe`, Railway staging at `dce09db`) do not have the check. Their `prisma migrate deploy` only warns about unknown
applied migrations, and their readiness only checks for their own expected migration. Rolling the hosted app back to one
of them is therefore **not** blocked automatically. It is forbidden by the runbook (§4).

### 3.3 Tests

| Test | What it proves | Result (2026-11-16, SQLite) |
|---|---|---|
| `tests/desktop/auth06-downgrade-guard.test.ts` (new, 4) | Marker is `EXPECTED_MIGRATION`; identical in both trees; no SQL; upgrade from pre-AUTH-06 applies it cleanly; a pre-AUTH-06 migration set **refuses** the upgraded DB with `MigrationRefusedError` and writes nothing; current build still opens it | 4/4 PASS |
| `tests/ops/infrastructure.test.ts` (+1) | Readiness = `failed` + `database_newer_than_build` for a newer migration; rolled-back newer row ignored; `EXPECTED_MIGRATION` newest in both trees | 28/28 PASS |
| `tests/auth/password-rollback-compat.test.ts` (existing, 7) | D4 reproduced against the verbatim rc.6 password module; roll-forward safe; recovery scheme-independent | 7/7 PASS |
| `tests/desktop/` group | No regression in migrator / upgrade / restore / backup suites | 15 files, 147 passed, 1 skipped |
| `tests/db/`, `tests/ops/` groups | No regression | db 195 passed / 11 skipped; ops 102 passed |

Not run: the same on PostgreSQL (CI `postgres` job runs `migrate deploy`, drift and the full suite on PostgreSQL 16),
and the packaged-desktop downgrade (install current → install rc.6 over it → expect the refusal screen). That needs the
Windows qualification machine (`DESKTOP_RELEASE_QUALIFICATION.md`).

## 4. Release policy (binding for this and later releases)

1. **Password hashing is forward-only.** No build may remove `verifyPassword`'s scrypt branch or its bcrypt branch.
   No build may write bcrypt for an account password or rewrite a hash except after verifying the plaintext.
2. **Database ↔ application compatibility:** a build serves only a database whose newest applied migration is ≤ its own
   `EXPECTED_MIGRATION`. Desktop: enforced by the migrator (all builds). Hosted: enforced by readiness from this build on.
3. **Hosted rollback** may only target a build that contains AUTH-06 (this release or later). Rolling back to
   `264e7bfe` or `dce09db` after this release has served sign-ins is **forbidden**. Use roll-forward instead.
4. **Desktop downgrade:** not supported. An older installer over a newer database refuses to start. The fix is to
   reinstall the current version; data is untouched.

## 5. Recovery if a downgrade is unavoidable

| Situation | Procedure | Data impact |
|---|---|---|
| Desktop: older installer refuses to start | Reinstall the current (or newer) installer. Nothing to repair | None |
| Desktop: must run the older version (e.g. a blocking defect in the new one) | Restore the automatic **pre-migration backup** that the upgrade took (`<backups>/*-pre-migration.db`, verified by `dbtool verify`) with the older version. That database predates AUTH-06, so all hashes are bcrypt | Loses everything entered since the upgrade. Owner decision |
| Hosted: a pre-AUTH-06 build was deployed anyway | Affected users get 401. Recover with reset links / recovery codes / support-signed recovery on that build (scheme-independent). Then roll forward; the AUTH-06 build accepts the bcrypt hashes those flows wrote and upgrades them | No data loss; users must recover |
| Hosted: a database restore from before the release | Restoring a pre-release backup with the AUTH-06 build is safe (roll-forward reads bcrypt) | Loses data after the backup point |

Never edit `_prisma_migrations` or `User.passwordHash` by hand to "fix" a downgrade.

## 6. Remaining qualification

| Item | Status | Needs |
|---|---|---|
| Guard on PostgreSQL (`migrate deploy` of the empty marker; readiness) | NOT RUN | CI `postgres` job (push + PR, Owner approval) |
| Packaged desktop: rc.6 installer over a current database shows the refusal and leaves the DB intact | NOT RUN | Windows qualification machine + a fresh package |
| Release notes state "no downgrade below this version" | Drafted in `docs/release/RESTORA_PRODUCTION_DEPLOYMENT_RUNBOOK.md` | Owner review |
