# Final production release checklist

| | |
|---|---|
| Date prepared | 2026-11-16 |
| Procedure | `RESTORA_PRODUCTION_DEPLOYMENT_RUNBOOK.md` (deploy / rollback steps; not repeated) |
| **Status** | **NOT READY: do not deploy.** Every item below that needs CI, staging or the Owner is open. Production deployment and production migrations require the Owner's explicit approval at the time |

Tick an item only with the evidence named in its row.

## A. Release identity

| # | Item | Evidence required | State |
|---|---|---|---|
| A1 | Final version (`1.0.0-rc.6` today; a release version must be chosen) | `package.json` + tag (Owner) | OPEN |
| A2 | Commit SHA of the release | `git rev-parse` of the approved commit (the work is **uncommitted** today) | OPEN |
| A3 | Release notes | AUTH-01..08, AUTH-06 forward-only hashing, T1, cyclic tokens, migrations list, known limitations (unsigned installer, Zod advisory acceptance) | OPEN |
| A4 | CI green on that SHA: `sqlite`, `postgres (16)`, `postgres (17)`, `web-e2e`, `web-e2e-postgres`, `desktop` (+ `restora-windows-x64` artifact + SHA256SUMS), `desktop-macos` if macOS is in scope | Run URL + job conclusions | OPEN |

## B. Database

| # | Item | Evidence | State |
|---|---|---|---|
| B1 | Migration plan: live has 33; release has 41 → 8 forward migrations (list in `FINAL_DATABASE_QUALIFICATION.md` §1) | Preflight output | OPEN |
| B2 | **Backup before release**: `pg-backup` (encrypted) of production, manifest verified, restored into a scratch DB and fingerprint-compared | Manifest + `db-verify` output | OPEN (needs runner + key, Phase 5) |
| B3 | 8 migrations rehearsed on that restored copy; app starts; readiness `ready` | Log + readiness JSON | OPEN |
| B4 | Production migrations run only by `hosted-migrate` at deploy, with approval | Approval record | OPEN |

## C. Configuration (Antideploy)

| # | Item | State |
|---|---|---|
| C1 | `RATE_LIMIT_STORE=database` (else the build refuses to start) | OPEN (Owner) |
| C2 | `TRUSTED_PROXY_HOPS` from the measured / documented proxy chain | OPEN (Owner) |
| C3 | `PUBLIC_BASE_URL=https://…` | OPEN (Owner) |
| C4 | `AUTH_SECRET` ≥ 32 chars, production-only; `INTEGRATION_SECRETS_KEY` set and different | OPEN (Owner confirms names present) |
| C5 | `METRICS_TOKEN`, `ALERT_WEBHOOK_URL` | OPEN (Phase 6) |
| C6 | Staging and production secrets differ | OPEN |

## D. Rollback and recovery

| # | Item | Policy / evidence | State |
|---|---|---|---|
| D1 | Application rollback | **Forward-only past the AUTH-06 marker.** An older build against the migrated DB reports readiness `failed` (`database_newer_than_build`) and must not be put back. Roll back = redeploy the newest compatible build, or restore B2's backup (data after it is lost) | Policy PASS (L2 tests); not rehearsed |
| D2 | Password hashing | scrypt hashes are **never** converted back to bcrypt; no rollback path weakens hashing (`AUTH06_ROLLBACK_COMPATIBILITY.md`) | PASS (policy + `password-rollback-compat` tests) |
| D3 | Database recovery | Restore B2 into a new DB → repoint `DATABASE_URL` → readiness → smoke. Rehearsed? | OPEN (Phase 5) |
| D4 | Desktop upgrade compatibility | Pre-migration backup automatic; older desktop refuses newer DB; AUTH-06 marker present in both trees | L2 PASS; L5 W4/W5 OPEN |

## E. Operations

| # | Item | State |
|---|---|---|
| E1 | Uptime probe on `/api/health/ready` | OPEN |
| E2 | Alert delivery tested to the operator | OPEN |
| E3 | Incident contacts filled in `docs/incident-response.md` | OPEN (Owner) |
| E4 | Scheduled hosted backup running, first status file fresh | OPEN |

## F. Go / no-go

| # | Item | State |
|---|---|---|
| F1 | Staging S1–S24 all PASS on the same SHA (`STAGING_RELEASE_ACCEPTANCE.md`) | OPEN (0/24) |
| F2 | Authentication signed off (`AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md`) | OPEN (not signed off) |
| F3 | No open P0 in `RESTORA_TECHNICAL_PRODUCTION_ACCEPTANCE_MATRIX.md` | OPEN |
| F4 | Owner's written go-ahead for the production deploy | OPEN |

## G. Post-deployment smoke (production, synthetic Owner actions only; no load or failed-login probing)

Startup log "migrations are up to date (41)"; readiness `ready`; Owner sign-in; one test order in a test table voided
per the runbook, or skipped if the Owner prefers; security headers and cookie attributes in devtools; metrics endpoint
answers with the token; one test alert reaches the operator; first scheduled backup completes.
