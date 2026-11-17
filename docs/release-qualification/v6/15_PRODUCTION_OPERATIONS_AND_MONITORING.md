# 15 — Production operations and monitoring

**Current state:**

- Structured JSON logs (`server.log` on desktop; platform logs on hosted, where Antideploy's API returns only the
  last 100 lines).
- `/api/health`, `/live`, `/ready`, `/metrics`.
- Slow-request warnings.
- No external monitor, alerting or error tracker exists. Adding any provider is a new external dependency (owner
  approval).

## Signals and proposed thresholds

| Signal | Source | Alert when |
|---|---|---|
| Availability | External HTTP check on `/api/health/ready` every 1 min | 2 consecutive failures |
| API latency | `slow_request` log events; `/api/health/metrics` | p95 above 1 s for 10 min (local baseline: orders p95 127 ms) |
| 5xx / database errors | Logs (`db_error`; OBS-V6-01 separates serialization retries) | More than 1 % of requests in 5 min, or any migration error |
| Authentication failures | Rate-limit and login failure events | More than 50 failed sign-ins per 10 min per org, or any 503 from the rate-limit store |
| Hybrid sync | Link status OFFLINE or AUTH_REQUIRED (desktop) | Stale for more than 30 min during trading hours (pilot support check) |
| Backups | Desktop `backup-status.json`; provider backup status | Last success older than 6 h on desktop or 24 h on hosted |
| Restore failures | Desktop `main.log` | Any |
| Printing | Print agent warnings (WRN-01) | Outside planned restarts |
| Memory / resources | Platform metrics | Above 80 % of the container limit for 10 min |
| Desktop crashes | `main.log` with no "Shutting down" entry | Reported by pilot support |

## Incident response

Use `docs/incident-response.md`:

- §4 covers payments and data;
- §4–5 covers security.

Severity:

- **P0:** money, data loss, or outage during trading hours. Respond within 15 min.
- **P1:** a degraded feature. Respond the same day.
- **P2:** next release.
