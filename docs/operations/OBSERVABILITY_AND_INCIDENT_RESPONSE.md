# Observability and incident response

| | |
|---|---|
| Date | 2026-11-16 |
| Existing references | `docs/production-infrastructure.md` (logging, metrics, alerts), `docs/incident-response.md` (playbooks), `docs/production-runbook.md` |
| Verdict | **Instrumentation implemented and tested at L2. Nothing is wired to a monitoring service on Antideploy** (no metrics scraper, no alert webhook, no uptime probe verified). Production monitoring is NOT operational |

## 1. What the application provides

| Capability | Implementation | Test evidence |
|---|---|---|
| Structured logs | JSON in production (`LOG_FORMAT`), levels, `server/observability/log.ts` | `ops/*` |
| Request / correlation IDs | Every routed request logged under a UUID (`[<id>]` prefix; `slow_request`, `api_error`, `auth_failure` carry it) | `ops/infrastructure` |
| Centralized API errors | `respond.ts`: client gets a generic code; detail logged (`api_error`) | `api/*` |
| Auth audit events | `LOGIN`, `LOGIN_FAILED`, `SESSION_EXPIRED`, `LOGOUT`, recovery events (DB `AuditLog`, append-only) + `auth_failure` log with a pseudonymous `subjectRef` | `auth/sign-in-hardening`, `auth/session-security` |
| Rate-limit events | `auth_failure reason=rate_limited` + metric; store failures `rate_limit_store_error` (throttled, scrubbed) | `api/rate-limit-store*` |
| Database errors | `db_error` warnings (scrubbed), readiness `db_unavailable` + `database_unavailable` critical alert | `ops/infrastructure` |
| Migrations | `migrations_not_ready`, `append_only_guards_missing`, **`database_newer_than_build`** (new, AUTH-06) | `ops/infrastructure` |
| Background tasks | Outbox / cron worker: `cron_worker_failed`, stuck-work recovery | `ops/cron-worker`, `ops/infrastructure` |
| Backups | Hosted: stale `BACKUP_STATUS_FILE` → alert. Desktop: status file + in-app backup status | `ops/*`, desktop E2E |
| Metrics | `GET /api/health/metrics` (Prometheus text, bearer `METRICS_TOKEN`; 404 when unset) | `ops/*` |
| Alerts | `raiseAlert` → log always; `ALERT_WEBHOOK_URL` (https) optional; thresholds for 5xx, auth failures, webhook failures; throttled | `ops/*` |
| Health | `/api/health/live` (no I/O), `/api/health/ready` (DB ping with timeout + migrations + append-only guards; 503 when not ready or draining) | `ops/infrastructure` |
| Graceful shutdown | Drain, 503 for new requests, ordered shutdown tasks, deadline | `ops/infrastructure` |
| Desktop crash logs | Main-process log + server crash handler (`onServerCrash`) in the app data folder | desktop E2E |

### Readiness accuracy

Readiness is `ready` only when the DB answers, this build's migration is applied, no migration is half-applied, the DB
is **not** newer than the build, and the audit / ledger append-only triggers exist. It does not report healthy when
the app cannot safely serve. Liveness deliberately does no I/O.

## 2. Secret hygiene in logs

Verified by tests that assert absence in captured output: passwords, session tokens, rate-limit keys, SQL, database
URLs / passwords (`ops/infrastructure:275-287`, `api/rate-limit-store:149`, `auth/sign-in-hardening`,
`auth/session-credential-security`, `ops/cron-worker`). Recovery codes and reset tokens are stored as SHA-256 and never
logged (`auth/owner-recovery`, `auth/password-recovery-flows`). **Gap:** there is no repository-wide automated log scan;
coverage is per-path.

## 3. Monitoring to set up before production (Owner / operator)

| Signal | Source | Status |
|---|---|---|
| Uptime + readiness | External probe on `/api/health/ready` (expect 200) every 1 min | NOT CONFIGURED |
| Error rate, latency | Scrape `/api/health/metrics` or ship JSON logs to a log service | NOT CONFIGURED |
| CPU / memory | Antideploy platform metrics | NOT VERIFIED (platform capability unknown) |
| Alerts | `ALERT_WEBHOOK_URL` → Slack / email bridge | NOT CONFIGURED |
| Backup freshness | Backup runner writes `BACKUP_STATUS_FILE` | Blocked on the backup runner (`BACKUP_AND_DISASTER_RECOVERY.md`) |
| Auth failure spikes | `ALERT_AUTH_FAILURE_THRESHOLD` (default 50 / 5 min) | Active once alerts are delivered |

## 4. Incident response (summary; playbooks in `docs/incident-response.md`)

| Incident | First action | Do not |
|---|---|---|
| Readiness `failed` with `database_newer_than_build` | Someone deployed an older build: redeploy the newest release | Edit `_prisma_migrations`; roll back below AUTH-06 |
| `migrations_not_ready` after deploy | Check `hosted-migrate` output; fix forward or restore the pre-release backup | Run `db push` / `migrate reset` |
| Sign-in outage, all users 429 | Check `TRUSTED_PROXY_HOPS` (shared IP identity) | Disable rate limiting in production |
| 503 on sign-in, `rate_limit_store_error` in the log | Database health; the app fails closed by design | Switch to `RATE_LIMIT_STORE=memory` on multi-instance hosting |
| Suspected credential compromise | Revoke-everywhere for the account; reset; review `AuditLog` | Rotate `AUTH_SECRET` expecting it to end sessions (it does not) |
| Desktop will not start: "written by a newer version" | Reinstall the current installer | Restore an old backup without the owner's decision (data loss) |

Escalation: Owner (decision maker) → engineering contact → hosting provider support. Names and contact methods must
be filled in by the Owner in `docs/incident-response.md`. None are recorded in the repository.
