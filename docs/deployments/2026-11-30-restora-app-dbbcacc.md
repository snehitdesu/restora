# Deployment record: restora-app, 2026-11-30

| | |
|---|---|
| Deployed commit | `dbbcacc` (branch `release/live-improvements`), contains live `09cb0e4` |
| Tests | Full suite passed on 2026-11-30 (417 files). The first run failed 228 tests because the shared test client was stale; fixed in `dbbcacc` (the pre-test check now compares the whole schema) |
| Previous live (rollback target) | `fd3559d8` (2026-11-28, `09cb0e4`) |
| New live deployment | `ae6d6055` (task `f388c346`, 777 files), 12:36-12:42 IST |
| Upload | 5,443,207 bytes, builder checks 0 problems; Antideploy security scan: no issues |
| Database | No migration (51 before and after) |
| Pre-deploy backup | `restora-app-pre-dbbcacc-2026-11-30T07-05-32-977Z` (146 tables, 10,930 rows, recount and checksum verified), on the owner's PC only |
| Post-deploy snapshot | 11,034 rows (the cafe was trading); no data table lost rows (only expiring rate-limit counters 6 -> 5) |

## What went live
Discount reasons (required), percentage entry and Reports > Discounts; staff meal and complimentary reported apart; remove a sent item before cooking
(manager or manager PIN, kitchen VOID slip); owner headline = total collected; automatic day close and closing reminder; 3-minute paid-ticket flag on the
kitchen screen; offline captain order queue; stale table-request clean-up; sold-out card; Reports empty-state text. Staff were told about discount reasons.

## Verified from outside
`/api/health/ready` (database up, migrations ok), `/api/health`, `/`, `/login`, `/download`, `/privacy`: 200; `/download/windows`: 302; invalid table QR: clean 404.

## Not verified
Screens behind sign-in, a real discount with a reason, a kitchen VOID slip on paper, the morning auto-close on a real day, and the captain queue on a real tablet with Wi-Fi off.
