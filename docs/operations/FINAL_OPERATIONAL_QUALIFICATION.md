# Final operational qualification

| | |
|---|---|
| Date | 2026-11-16 |
| Capabilities and playbooks | `OBSERVABILITY_AND_INCIDENT_RESPONSE.md`, `docs/incident-response.md` (not repeated) |
| **Verdict** | **Instrumentation: PASS at L2 on this tree. Running monitoring and alert delivery: NOT OPERATIONAL** — nothing is wired to a probe, scraper or alert channel on Antideploy, and no non-production alert delivery test was possible. Production-blocking |

## 1. Monitoring (§9.1)

| Signal | App provides | Running? |
|---|---|---|
| Availability | `/api/health/live`, `/api/health/ready` | No probe configured |
| Error rate, latency | `/api/health/metrics` (Prometheus, bearer `METRICS_TOKEN`), `slow_request` / `api_error` logs | No scraper; `METRICS_TOKEN` on Antideploy unknown |
| Database availability | Readiness `down` + `database_unavailable` critical alert | Needs probe / alert channel |
| CPU / memory | Platform | Antideploy capability unknown |
| Rate-limit events | `auth_failure reason=rate_limited`, `rate_limit_store_error` | Logs only |
| Authentication failures | `restora_sign_in_failures_total{reason}`, threshold alert (`ALERT_AUTH_FAILURE_THRESHOLD`, default 50 / 5 min) | Needs alert channel |
| Backup execution / restore failures | Stale `BACKUP_STATUS_FILE` alert | Needs backup runner |
| Desktop crashes | Main-process log, `onServerCrash` | Local files only (no telemetry by design) |

## 2. Alerts (§9.2)

`raiseAlert` always logs; delivers to `ALERT_WEBHOOK_URL` (https only, throttled) when set. Unit-tested
(`tests/ops/*`, **PASS**). **Delivery to a real operator: NOT TESTED** — needs an Owner-chosen receiver (Slack / email
bridge) on staging, then: force readiness `down` (stop the staging DB connection), exceed the auth-failure threshold
with synthetic accounts, make the backup status stale → each must reach the receiver. Record timestamps.

## 3. Health and readiness (§9.3) — PASS (L2, this tree)

`tests/ops/infrastructure.test.ts` (in the 102 `tests/ops` passes): readiness is `ready` only when the DB answers within
the timeout, this build's newest migration (AUTH-06 marker) is applied, no migration is unfinished, the DB is **not newer
than the build** (`database_newer_than_build`), and the append-only guards exist; 503 while draining. Liveness does no
I/O. No URL / credential in responses or logs.

## 4. Logging (§9.4) — PASS (L2, per-path)

| Requirement | Evidence (all in suites that passed this session) |
|---|---|
| Structured JSON logs, request ids | `tests/ops/infrastructure` |
| Error context without leaking detail to clients | `tests/api/*` (`respond.ts`) |
| Auth auditing (`LOGIN`, `LOGIN_FAILED`, `SESSION_EXPIRED`, `LOGOUT`, recovery) | `tests/auth/sign-in-hardening`, `session-security` |
| No passwords, raw session tokens, recovery codes, rate-limit keys, DB URLs in logs | `ops/infrastructure`, `api/rate-limit-store`, `auth/session-credential-security`, `auth/owner-recovery`, `ops/cron-worker` |

Gap (unchanged): no repository-wide automated log scan; coverage is per code path. Log shipping from Antideploy: not
configured.

## 5. Incident recovery (§9.5)

| Scenario | L2 evidence (this tree) | Isolated live test |
|---|---|---|
| Application restart / crash | Desktop: `desktop:verify` lifecycle (CI). Hosted: graceful shutdown tests | NOT RUN (staging S19) |
| Database interruption | Readiness `down`; rate limit fails closed (`rate-limit-store-unavailable`, 6 **PASS**) | NOT RUN |
| Backup failure | Desktop disk-fault tests **PASS**; hosted stale-status alert unit-tested | NOT RUN |
| Failed background task | `tests/ops/cron-worker` (stuck-work recovery) **PASS** | NOT RUN |
| Recovery after restoration | Readiness returns to `ready` (unit) | NOT RUN |

Incident contacts: **not recorded** in the repository; the Owner must fill `docs/incident-response.md`.

## 6. To pass Phase 6

1. Owner chooses the alert receiver and uptime probe; sets `ALERT_WEBHOOK_URL`, `METRICS_TOKEN` on staging first.
2. Run §2 delivery tests and §5 scenarios on staging; record evidence here.
3. Repeat the configuration on production; confirm one test alert reaches the operator.
