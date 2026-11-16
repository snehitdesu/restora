# RESTORA production deployment runbook

| | |
|---|---|
| Date | 2026-11-16 |
| Applies to | The release built from the AUTH-03..08 + AUTH-06-guard commit (version to be set at release; see §1) |
| Execution | **Only with the Owner's explicit written approval for each step marked [APPROVAL].** Nothing in this runbook has been executed |
| Related | `docs/production-migration-preflight.md`, `docs/production-hardening/rollback-runbook.md`, `docs/deployment/RESTORA_RAILWAY_DEPLOYMENT_RUNBOOK.md`, `deploy/antideploy/README.md` |

## 0. Compatibility policy (binding)

- **Application ↔ database:** a build serves only a database whose newest applied migration is ≤ its
  `EXPECTED_MIGRATION`. This release's is `20261116100000_auth06_password_scheme_marker`.
- **No rollback below this release** once it has served a sign-in (AUTH-06: scrypt hashes are unreadable by older
  builds). Hosted rollback targets must be this release or later. Desktop older installers refuse the database.
- Fix forward. A database restore to the pre-release backup is the only "back" path, and it loses data written after
  the backup.

## 1. Release artifacts

| Artifact | Source | Status |
|---|---|---|
| Version | `package.json` (currently `1.0.0-rc.6`; bump to the release version in the release commit) | [APPROVAL] Owner chooses the number |
| Hosted image | `Dockerfile` from the release commit (upload builder: SHA-256-verified migration copy) | Build after CI green |
| Desktop | `RESTORA-Setup-<v>.exe`, `RESTORA-Portable-<v>.exe` + SHA-256 file; **unsigned** unless a certificate is supplied | Build on the Windows qualification machine or CI |
| Release notes | Must state: "No downgrade below this version", "Installer is unsigned" (if so), Cloud Sync not available, QR ordering / online payment not available | Draft at release |

## 2. Preconditions (all must be PASS; see `RESTORA_PRODUCTION_READINESS_MATRIX.md`)

1. CI green on the release commit (SQLite, PostgreSQL 16, web E2E ×2, desktop Windows).
2. Staging deployed and S1–S24 passed (`STAGING_RELEASE_ACCEPTANCE.md`).
3. Antideploy env: `RATE_LIMIT_STORE=database`, `TRUSTED_PROXY_HOPS` (measured), `PUBLIC_BASE_URL`, secrets set
   (`PRODUCTION_ENVIRONMENT_AUDIT.md`).
4. Hosted backup runner + a successful restore rehearsal (`BACKUP_AND_DISASTER_RECOVERY.md` §4).
5. Monitoring: readiness probe and alert webhook active.

## 3. Hosted deployment (Antideploy)

| # | Step | Command / action | Check |
|---|---|---|---|
| H1 | [APPROVAL] Change window agreed | — | Owner written go-ahead |
| H2 | Read-only state | `npx prisma migrate status --schema prisma/postgres/schema.prisma` (read-only role) | Expect 33 applied (as of 2026-11-14), 8 pending, no failed rows, **no names unknown to the release** |
| H3 | Backup before release | Provider snapshot **and** `node scripts/ops/pg-backup.mjs --expect-migration <newest applied> --verify-restore <scratch>` | Manifest saved; verify-restore OK |
| H4 | Rehearsal | Restore H3 into a scratch DB → `npm run db:pg:deploy` against it → `db-verify --fingerprint` | Exit 0 |
| H5 | [APPROVAL] Deploy | Upload the release image; the container runs `hosted-migrate.mjs` then `next start` | Log: "migrations are up to date" |
| H6 | Readiness | `/api/health/ready` | 200, `migrations: ok` |
| H7 | Smoke | S2, S4, S6, S10, S16, S20, S21, S23 from the staging list (synthetic org or Owner's test account) | All pass |
| H8 | Observe 24 h | Error rate, auth failures, readiness | No new alert class |

### Hosted rollback decision table

| Symptom | Action |
|---|---|
| `hosted-migrate` failed (server not started) | The old deployment keeps serving if the platform keeps it. Fix forward. If the DB was partially migrated: restore H3's backup into a new DB, repoint, redeploy the **old** build. Safe **only** because no sign-in happened on the new build |
| New build serving, functional defect | Fix forward (hotfix release). **Do not** redeploy `264e7bfe` or any pre-AUTH-06 build |
| Data corruption | Stop writes (maintenance), restore the last good backup into a new DB, `db-verify`, repoint, redeploy the newest build. Owner decides the accepted data loss window |

## 4. Desktop rollout

| # | Step |
|---|---|
| D1 | Qualify the package (`DESKTOP_RELEASE_QUALIFICATION.md` W1–W14) |
| D2 | Before upgrading a restaurant PC: Settings → manual backup + copy to USB |
| D3 | Run the new installer; first start takes the pre-migration backup and applies migrations |
| D4 | Owner signs in (password upgraded to scrypt), runs one test bill, checks yesterday's report |
| D5 | Keep the previous installer **only** for reading old backups. It refuses the upgraded database by design |
| D6 | If the new version is unusable: reinstall it (data untouched). Only with the Owner's decision: restore the pre-migration backup with the old version and accept losing data entered since the upgrade |

## 5. Incident escalation

Owner → engineering contact → Antideploy support. Names and channels: to be filled in by the Owner in
`docs/incident-response.md`. Playbooks: `docs/operations/OBSERVABILITY_AND_INCIDENT_RESPONSE.md` §4.

## 6. Release acceptance criteria

Release accepted when H6–H8 pass, there are no `database_newer_than_build` / `migrations_not_ready` /
`rate_limit_store_error` events, the backup schedule has produced at least one verified backup after the release,
and the Owner signs off.
