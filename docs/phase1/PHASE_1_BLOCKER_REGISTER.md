# Phase 1 blocker register

Date: 2026-11-16. Every entry is a mandatory criterion that cannot be executed from the development PC.
"Unblocks" is the exact command / job that runs once the dependency is provided.

## P0

| ID | Blocked criteria | Missing dependency | Why required | Who | Action | Unblocks (exact) |
|---|---|---|---|---|---|---|
| B-01 | Full `tsc`; `next build`; PG16 + PG17 suites, migrate deploy, drift ×2, 40-way rate-limit; browser E2E (SQLite + PG16); packaged desktop verify (421 Host, cookie attrs, fuses, asar); NSIS + portable + SHA-256 | A commit on a pushed branch with an open PR (CI triggers on `pull_request`, pushes to `main`, or `workflow_dispatch`, not on branch pushes). Dev PC has 0.88 GB free RAM, no PostgreSQL and no `gh` CLI | CI runners have the memory, PG16/17 services and `windows-latest` | Owner | Approve commit + push of a **new** branch + PR opened by the Owner in the browser (or approve installing `gh`), Decision 1 | `.github/workflows/ci.yml` jobs `sqlite`, `postgres (16)`, `postgres (17)`, `web-e2e`, `web-e2e-postgres`, `desktop` |
| B-02 | Antideploy `RATE_LIMIT_STORE`, `PUBLIC_BASE_URL`; hosted env validation | Owner sets the values in the Antideploy console; real public URL | Server refuses to start without an explicit store; cookies/origin depend on the URL | Owner | Decision 2 | Read-back of env (names only) + `GET /api/health/ready` + S20 |
| B-03 | `TRUSTED_PROXY_HOPS`; spoofed-XFF test | Evidence of the real proxy chain (provider docs or an approved staging header diagnostic) | A wrong hop count lets clients spoof IPs (rate-limit bypass) or collapses all clients to one IP | Owner / provider | Decision 2 | Method in `docs/deployment/PRODUCTION_ENVIRONMENT_AUDIT.md` §2, then S22 |
| B-04 | Hosted scheduled backup; encryption key custody; alerting on backup failure; hosted restore rehearsal | Storage target, runner, key holder, retention, frequency | A document is not a backup; RPO/RTO unmeasurable without one | Owner | Decision 3 | `pg-backup --verify-restore <scratch>` (S17) + timed restore |
| B-05 | Clean-Windows W1–W14 (install, upgrade from previous packaged release, downgrade refusal, uninstall/reinstall, data kept, backup/restore, error recovery) | Isolated Windows VM or PC; previous packaged release artifact (P1-28) | The dev PC has a real RESTORA install in `%APPDATA%\Aharos` that must not be touched | Owner | Decision 7 | `docs/release/DESKTOP_RELEASE_QUALIFICATION.md` §3 on the CI `restora-windows-x64` artifact |
| B-06 | Staging deployment + S1–S24; hosted DB connectivity; staging security; rollback exercise | Approval to deploy the CI-green commit to Railway staging with `RATE_LIMIT_STORE=database` | Final Phase 1 gate requires staging acceptance | Owner | Decision 5 (after B-01) | `docs/release/STAGING_RELEASE_ACCEPTANCE.md` §3, one record per test (§4) |
| B-07 | Monitoring + alert delivery | Monitoring service, uptime probe, alert destination, incident contact | Logging alone is not monitoring; delivery must be tested | Owner | Decision 4 | Probe on `/api/health/ready`; forced-failure alert test on staging |
| B-08 | Rehearsal of the 8 pending PG migrations | Authorized restored copy of the production DB (or approved synthetic representative dataset) + disposable PG17 | Production must not be the first database to run them | Owner | Decision 8 (needs B-04 backup) | `docs/production-migration-preflight.md` on the restored copy |
| B-09 | No unaccepted high advisory | Owner decision on zod GHSA-mrhx-c7xc-m3w5 | Fix exists only in Zod 4 (breaking) | Owner | Decision 6 | `npm audit --omit=dev --audit-level=high` after the chosen path |

## P1

| ID | Item | Status | Action |
|---|---|---|---|
| P1-15 | POS / KDS / reservations / inventory / procurement / billing at PG + staging level | L2 PASS (domain 1,327; ui+integrations 791); higher levels BLOCKED (B-01, B-06) | Covered by CI + S10–S16 |
| P1-16 | Owner bootstrap + recovery at staging | L2 PASS; S3 BLOCKED (B-06) | — |
| P1-26 | Zod risk acceptance / Zod 4 migration scheduled | OPEN → B-09 | Decision 6 |
| P1-27 | Incident contacts | OPEN. The register structure is now in `docs/incident-response.md` §0 (7 roles, channel, alert destination, proposed escalation). All contact cells are `OWNER TO PROVIDE` | Owner fills §0 and approves the escalation sequence |
| P1-28 | Previous packaged release retained for W4 upgrade | OPEN. rc.5 Setup + Portable found in `dist-desktop/`; SHA-256 matches `docs/desktop-release-rc5.md` (master §7). The only copy is in a git-ignored build folder | Owner approves a retention location (Decision 9), for example a private GitHub release asset or an offline drive |

## Closed in this session

| Item | Evidence |
|---|---|
| `desktop/print-agent` was the only API route that parsed an unbounded body | Fixed: size cap + `assertJsonBounds`; red → green test; 26/26 related tests (master §4) |
| AUTH-06 marker byte-identity across trees | SHA-256 match (master §4) |
