# 14 — Production deployment execution report

**Status: NOT EXECUTED. No V6 production deployment has happened.** Production still runs the last recorded
deployment `264e7bfe` (`872fefe`, 2026-11-12; not re-read today).

## Planned sequence (only after 13 is all GO and approval A-14)

| # | Step | Stop condition |
|---|---|---|
| 1 | Verify the tag → commit, and the CI run green on that commit | Any mismatch |
| 2 | Verify the artifact SHA-256 values against SHA256SUMS | Mismatch |
| 3 | Take a fresh production backup and verify it | Backup fails |
| 4 | Confirm E-1..E-4 present (names) | Missing |
| 5 | `build-upload.mjs --ref <tag>` → archive SHA-256 recorded → upload (WARP connected) | Analysis or build failure: the old version keeps serving |
| 6 | Platform migrate step: 33 → 41 (expected duration from D-4) | Failure: stop, keep the old version, follow 16 |
| 7 | Container start: `hosted-migrate` reports none pending, guard passes | Start failure means nothing is serving: **roll back immediately** (16 §1) |
| 8 | Smoke: `/`, `/login`, `/api/health/ready`, `/download/windows`, anonymous API 401 | Any failure |
| 9 | Sign-in with a synthetic owner on production? **No**: production holds no test accounts. Sign-in is verified by the real first Owner (B-01) | — |
| 10 | Monitoring on | — |
| 11 | Desktop RC.7 to a pilot group of 1–2 restaurants (installer only); manifest commit (A-13) | — |
| 12 | Expand after the pilot acceptance window (`RESTAURANT_ACCEPTANCE_TEST_PACKAGE.md`) | Any P0 incident |

## Execution log

Empty.
