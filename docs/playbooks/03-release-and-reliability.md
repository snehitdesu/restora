# Release and reliability runbook (draft)

Status: DRAFT 2026-11-28.

## Release checklist (every release, in order)
- [ ] Branch is built from the live release line: `npm run release:lineage -- <live-commit>` says OK (it stops a build from an older branch)
- [ ] `npm run migration:check` passes (newest migration pinned in both histories)
- [ ] `npm run secrets:scan` passes
- [ ] Typecheck clean against the PostgreSQL client
- [ ] `npm run test:safe` passes (2 workers; use on a laptop with limited memory)
- [ ] PostgreSQL test suite run (in CI or on a machine with PostgreSQL)
- [ ] Browser tests for guest ordering, booking and the pause switch
- [ ] Paper print test: bill and kitchen ticket on the real printer model
- [ ] Phone check of the guest pages on one Android and one iPhone
- [ ] Fresh backup taken AND verified (see below)
- [ ] Migration rehearsal on a copy of production data
- [ ] Deploy; then smoke test: health endpoint, sign in, one order, one guest page
- [ ] Sign-off by: ______ date: ______

## Backup and restore drill (monthly; record the result)
Scripts exist: scripts/ops/pg-backup.mjs, pg-restore.mjs, backup-drill.mjs, pitr-drill.mjs.
1. Take a backup; confirm its checksum and size
2. Restore into a scratch database (never the live one); confirm the app starts and shows the latest order
3. Record: date, who, backup size, restore time, newest order found, problems
Recovery targets to agree (suggested start): lose at most 1 hour of data; back in service within 4 hours.

## Rollback
Keep the previous build and its migration state. If the health check or the smoke test fails: stop traffic to the new build, redeploy the previous build, check health, tell the restaurants. Migrations in this project are additive, so the previous build keeps working with the new columns. Time a rollback once and write it here: ______ minutes.

## Alert runbook skeleton (write one page per alert)
| Alert | First check | Fix | Who to call |
|---|---|---|---|
| Health endpoint down | Hosting dashboard, database up? | Restart; roll back if after a release | |
| Many failed prints | Printer power, paper, network | See hardware guide | |
| Failed message sends | Provider status, credits | Retry from Needs attention | |
| Payment webhooks failing | Gateway dashboard, secret | Re-enter webhook secret | |

## Secrets inventory (fill in; rotate on a schedule)
| Secret | Where it lives | Last rotated | Next |
|---|---|---|---|
| Database password | | | |
| Session secret | | | |
| Backup encryption key (keep apart from backups) | | | |
| Razorpay keys (per restaurant, encrypted in the app) | | | |
| E-mail provider key | | | |
| Messaging provider key | | | |

## Tools still to choose (not set up)
Error tracking, uptime monitor that alerts a phone, log search, public status page.
