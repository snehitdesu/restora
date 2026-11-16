# Final backup and restore qualification

| | |
|---|---|
| Date | 2026-11-16 |
| Mechanisms and procedures | `BACKUP_AND_DISASTER_RECOVERY.md` (not repeated) |
| **Verdict** | **Desktop: PASS at L2** (rehearsal on disposable files, this tree). **Hosted: NOT QUALIFIED** — tooling exists, but no scheduled job, no off-host storage, no key custody and no PostgreSQL restore rehearsal on this tree. Production-blocking |

## 1. Hosted (PostgreSQL) — §8.1

| Requirement | Implementation | Status |
|---|---|---|
| Durable backup storage | None configured | **BLOCKED (Owner decision: provider / bucket)** |
| Scheduled execution | `pg-backup.mjs` is run by an external scheduler, not the app; none exists | **BLOCKED** |
| Retention | `BACKUP_RETENTION_DAILY/WEEKLY/MONTHLY` 14/8/12 | Implemented; not running |
| Encryption | AES-256-GCM **only when `BACKUP_ENCRYPTION_KEY` is set** | Implemented; key not created |
| Key ownership | **Undecided.** Proposal: the Owner holds `BACKUP_ENCRYPTION_KEY` in a password manager + one offline copy; the backup runner gets it as a secret; it is never stored beside the backups. Loss of the key = loss of every encrypted backup | **Owner decision required** |
| Access control | Depends on the bucket (write-only credential for the runner, read for restore operators) | Not defined |
| Integrity validation | Manifest SHA-256 + row counts + `latestMigration`; `--verify-restore <scratch>`; `db-verify.mjs --fingerprint` | Implemented; not run on this tree |
| Failure alerts | `BACKUP_STATUS_FILE` + `BACKUP_MAX_AGE_HOURS` → `ALERT_WEBHOOK_URL` | Implemented; no runner, no webhook |
| Provider backups / PITR (Antideploy-managed PG 17) | Unknown | **BLOCKED: Owner asks Antideploy** (retention, PITR window, who can restore, how) |

Readiness is **not** claimed from scripts alone.

## 2. Restore rehearsal

### Hosted (§8.2) — NOT RUN

Needs a disposable PostgreSQL (none on this PC; CI has no backup step). Procedure when available (never against
production): `pg-backup.mjs --verify-restore <scratch db>` → `db-verify.mjs --fingerprint` on source and restore
(schema, counts, constraints) → `hosted-migrate` + `next start` on the restored DB → readiness `ready` → sign-in + one
order → `pg-restore.mjs` with a wrong key and a truncated file, both refused with the target untouched → record times.

### Desktop (§8.3) — PASS (L2, this tree)

Command: `npx tsx scripts/ops/desktop-backup-rehearsal.ts <new scratch folder in the session scratchpad>`
Environment: dev PC, SQLite, synthetic data (Coders' Cafe starter menu + one cash order), never `%APPDATA%\Aharos`.
Exit code 0, "REHEARSAL PASSED".

| Assertion | Result |
|---|---|
| First run (149 items, setup completed), order total 231 paid in cash | ✓ |
| Verified backup: 4,009,984 bytes, `integrity: ok`, 51 migrations in the manifest | ✓ |
| `verifyBackupFile` on the backup | true |
| Tampered copy (512 bytes flipped) refused | true |
| Corrupt restore refused; target byte-identical afterwards | true / true |
| Restore into a separate migrated DB: row counts equal across 18 tables (org 1, user 1, menuItem 149, recipeLine 1,790, order 1, payment 1, auditLog 611 …) | true |
| `PRAGMA integrity_check` / `foreign_key_check` | ok / 0 problems |
| Owner password verifies on the restored DB; order PAID, payment `CASH:SUCCESS`; setup completed; ledger rows 11 opening + 12 sale | ✓ |

Also passed this session in `tests/desktop` (147 passed / 1 skipped): scheduled backup retention, second copy, disk
faults, pre-migration backup, interrupted migration refusal, newer-version backup refusal, AUTH-06 downgrade guard.

Not covered at L2: restart recovery and corrupt-file-at-start on real hardware (W7, W12 — packaged/clean machine).

## 3. RPO / RTO (proposals; **Owner approval required**, not commitments)

| Edition | RPO | RTO | Basis |
|---|---|---|---|
| Desktop | ≤ 4 h (automatic interval); 0 for a planned upgrade (pre-migration backup) | ≤ 30 min same PC; ≤ 2 h replacement PC with the USB copy | Mechanism measured at L2; restore time on hardware not measured |
| Hosted | ≤ 24 h with a daily `pg-backup`; minutes only if Antideploy confirms PITR | ≤ 4 h (restore to a new DB, repoint, verify) | Needs the timed rehearsal |

## 4. To pass Phase 5

1. Owner: storage choice, key custody, Antideploy PITR facts.
2. Approved: backup runner (schedule, `pg_dump` 17 client, status file, alert webhook).
3. Timed hosted rehearsal on disposable databases; record measured RPO / RTO here.
4. Desktop W7 / W12 on the clean Windows machine.
