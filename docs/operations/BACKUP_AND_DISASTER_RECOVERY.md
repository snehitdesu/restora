# Backup and disaster recovery

| | |
|---|---|
| Date | 2026-11-16 |
| Operator procedures (not repeated) | Desktop: `docs/handover/backup-and-recovery-procedure.md`, `docs/v6/DESKTOP_OPERATIONS_RUNBOOK.md`. Hosted: `docs/production-migration-preflight.md`, `docs/production-isolation-and-backup-evidence.md`, `docs/database-recovery-and-migrations.md` |
| Verdict | **Desktop: implemented and rehearsed on disposable files (L2). Hosted: tooling implemented and drilled locally in October; NO durable scheduled hosted backup is configured or verified, and NO production-provider restore has been rehearsed → not qualified** |

## 1. Desktop (SQLite)

| Capability | Implementation | Evidence |
|---|---|---|
| Automatic backup | `BackupScheduler` (`desktop/main/backupSchedule.ts`): due 4 h after the last success (1–24 h configurable), retry after 15 min on failure, one catch-up after sleep / overnight | `desktop/e2e/desktop.spec.ts:489` (packaged E2E, CI) |
| Backup method | `VACUUM INTO` → integrity check → manifest with SHA-256 + known migrations (`createVerifiedBackup`) | `tests/desktop/backup.test.ts`, `durable.test.ts` |
| Retention | Newest 12 automatic, then the newest of each of the last 30 days; manual and pre-migration backups never rotated | `backup.test.ts:75-110` |
| Second copy (USB / another drive) | Optional; verified copy; failure never fails the local backup | `backup.test.ts:140-170` |
| Pre-migration backup | Taken and verified automatically before any upgrade migration | `upgrade-restore.test.ts` |
| Manual export | Settings → backup (Owner / Manager) | desktop E2E |
| Restore | `swapInDatabase`: verify file + manifest + "no unknown (newer) migrations", swap, roll back the swap on failure (`RestoreRolledBackError`) | `upgrade-restore.test.ts` |
| Corrupt / tampered file | Refused, target untouched | `upgrade-restore.test.ts`, rehearsal below |
| Interrupted write | SQLite WAL + one transaction per migration; unfinished migration row → refusal + "restore a backup" | `migrator.test.ts`, `upgrade-restore.test.ts` |
| Disk full during backup | Fails cleanly, no unlisted partial file | `backup.test.ts` "disk faults" |
| Version compatibility | A backup from a newer version is refused (unknown migrations); AUTH-06 marker makes pre-AUTH-06 builds refuse post-AUTH-06 backups | `dbtool.ts:98`, `auth06-downgrade-guard.test.ts` |
| Encryption at rest | **None** (file in the user profile). Accepted: Windows account is the boundary. A USB second copy is plain SQLite: physical custody is the owner's responsibility |

### Rehearsal on disposable files (this session)

`npx tsx scripts/ops/desktop-backup-rehearsal.ts <empty scratch folder>`: see §5 for the result.

## 2. Hosted (PostgreSQL)

| Capability | Implementation | Status |
|---|---|---|
| Logical backup | `scripts/ops/pg-backup.mjs`: `pg_dump` custom format, AES-256-GCM encrypted **only when `BACKUP_ENCRYPTION_KEY` is set** (unencrypted otherwise: production must set it, kept outside the backup location), manifest (SHA-256, row counts, `latestMigration`), optional `--verify-restore <scratch>` | Implemented; drilled on local disposable PostgreSQL (Oct 2026) |
| Retention | `BACKUP_RETENTION_DAILY/WEEKLY/MONTHLY` (14 / 8 / 12) | Implemented |
| Restore | `pg-restore.mjs`: refuses a mismatched backup before touching the target; `--confirm-overwrite <dbname>` required for a non-empty target | Implemented; `tests/ops/expected-migration.test.ts` |
| Integrity after restore | `db-verify.mjs --fingerprint` (integrity, constraints, counts) | Implemented |
| PITR drill | `pitr-drill.mjs` (provider branch / PITR) | Implemented; never run against the production provider |
| Monitoring | `BACKUP_STATUS_FILE` + `BACKUP_MAX_AGE_HOURS` → stale-backup alert in the app | Implemented; needs a runner writing the file |
| **Scheduling** | `pg-backup.mjs` is run by cron / a timer, **not by the app** | **NOT CONFIGURED** for Antideploy. No runner, no off-host storage, no key custody defined |
| Provider backups | Antideploy-provisioned PostgreSQL 17 (live). Provider retention / PITR **unknown** (not documented in the repo, not read) | **BLOCKED: Owner to confirm with Antideploy** |
| Access control | Backups encrypted; storage ACL depends on the chosen bucket | Not defined |
| Failure alerts | Stale status file → alert (`ALERT_WEBHOOK_URL`) | Needs the runner |

**Do not claim durable hosted backups exist.** Today only the tooling exists.

## 3. Proposed objectives (need Owner approval; not commitments)

| Edition | Proposed RPO | Proposed RTO | Basis |
|---|---|---|---|
| Desktop | ≤ 4 h (automatic interval), ≤ 0 for a planned upgrade (pre-migration backup) | ≤ 30 min on the same PC; ≤ 2 h on a replacement PC with the USB copy | Measured mechanism; not a measured restore time on hardware |
| Hosted | ≤ 24 h with daily `pg-backup`; ≤ minutes **only if** the provider confirms PITR | ≤ 4 h (restore to a new DB + repoint + verify) | Needs a timed rehearsal |

## 4. Required to qualify hosted DR (blocks production)

1. Owner confirms Antideploy provider backup / PITR facts (retention, restore procedure, who can restore).
2. Choose a backup runner (scheduled job with `pg_dump` 17 client) and off-host encrypted storage; decide key custody.
3. Rehearsal on **disposable** targets, timed, per `docs/production-isolation-and-backup-evidence.md` §2 P1–P9:
   backup → integrity → restore into a scratch DB → `db-verify` → app start + readiness `ok` on the restored DB →
   sign-in + one order on it → a deliberately failed restore (wrong key / truncated file) is refused with the target
   untouched.
4. Record the measured RPO / RTO here.

## 5. Results recorded in this session

`tests/desktop` (incl. `backup`, `durable`, `upgrade-restore`, `migrator`, `auth06-downgrade-guard`) was re-run on the final
tree: 15 files, 147 passed, 1 skipped, 0 failed. These suites restore real SQLite files, which is an L2 restore rehearsal.
The standalone `desktop-backup-rehearsal.ts` script was **not** run in the first pass (memory guard).

**Update (later the same day):** `npx tsx scripts/ops/desktop-backup-rehearsal.ts <new scratch folder>` → exit 0,
"REHEARSAL PASSED" (51 migrations, verified backup, tampered copy refused, corrupt restore refused with the target
byte-identical, counts equal, integrity ok, 0 FK problems, Owner password verifies, paid order intact). Details:
`FINAL_BACKUP_AND_RESTORE_QUALIFICATION.md` §2. Hosted: nothing run.
