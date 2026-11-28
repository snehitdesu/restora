# Deployment record: restora-app, 2026-11-28

| | |
|---|---|
| Application | `restora-app` (Antideploy account restoramain@gmail.com), https://restora-app.antideploy.app |
| Deployed commit | `09cb0e4` (branch `release/live-improvements`): the state the full test suite passed on (406 files, 4,675 tests, 0 failures) |
| Previous live deployment (rollback target) | `cc38c264` (2026-11-26, commit `7bd3063`) |
| New live deployment | `fd3559d8` (task `8d331f82-7ef7-48c8-b289-ae65f5b6c792`, 769 files, content hash `619f0c48...`) |
| Upload | 5,429,151 bytes, sha256 `6b340fdb...`, builder checks: 0 problems |
| Migration | `20261127100000_outlet_online_pause` (one added column with a default). Applied: 50 -> 51 |
| Pre-deploy backup | `restora-app-pre-09cb0e4-2026-11-28T12-42-11-728Z` (146 tables, 10,461 rows, recount verified, sha256 matches manifest). Kept on the owner's PC only |
| Post-deploy snapshot | `restora-app-post-09cb0e4-2026-11-28T12-59-42-662Z`: no data table lost rows. Only `RateLimitWindow` (expiring counters) went 4 -> 3 and `_prisma_migrations` 50 -> 51 |

## What went live
Razorpay go-live checklist; owner pause switch for guest ordering; guest table requests from the QR page (staff confirm; nothing is held);
"requests to confirm" card; setup checklist; support diagnostics (API); readable audit records; takeaway order-to-bill and failed-print cards;
Close the day button; notification Open links; release guards (migration pin, secret scan, lineage check).

## Held back (not deployed, targeted tests only)
Commits after `09cb0e4`: offline captain queue and "paid: guest is waiting" kitchen label; stale table-request clean-up, sold-out card, code-health ratchet;
Reports empty-state text; discount reasons, percentage entry and discount report; remove a sent item before cooking; headline = total collected;
tenant-scope fix; automatic day close and reminder; 3-minute paid-ticket flag; owner decisions log. Deploy them after the full suite passes on the final code.

## Verified from outside after the deploy
`/api/health/live`, `/api/health/ready` (database up, migrations ok), `/api/health`, `/`, `/login`, `/download`, `/privacy`, `/terms`: 200.
`/download/windows`: 302, no-store. New route `GET /api/qr/t/<invalid>/reservation-info`: clean 404. Security headers present. Antideploy security scan: no issues.

## Not verified
Screens behind sign-in (dashboard cards, pause switch, Reservations tag) and a real guest booking were not exercised on production: no sign-in was used and no test booking was made.
The migration step's log text could not be read through the API; the migration is confirmed by the migrations table (51 applied).

## Process notes
- The office router's DNS refuses the Neon hostname; use another network (phone hotspot) for the backup script.
- The two migration gate variables were set through Antideploy's request link, not a direct write, because the API does not say whether a write replaces all variables.
- To roll back: `POST /api/v1/rollback` with `{"applicationId":"14a0a7ac-230f-49dc-9857-c3636f7bc7db","deploymentId":"cc38c264..."}` (full id from the deployments list). The extra column is harmless to the old version.
