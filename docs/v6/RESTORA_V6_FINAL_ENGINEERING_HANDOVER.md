# RESTORA V6 final engineering handover

2026-11-14. Autonomous execution session; every claim below has a row in `RESTORA_V6_EXECUTION_TRACKER.md` (command,
exit code, counts). Status per requirement: `RESTORA_V6_PRODUCTION_READINESS_MATRIX.md`.

## 1. Executive summary

**Final status: ENGINEERING COMPLETE is not yet defensible; the honest status is NOT READY (for release) with most of
the V6 engineering scope implemented and automatically tested.** Reasons: the last production build, the full
browser run (which carries the browser specs of increments 8, 10, 11 and 12) and the ACC-D4 reproduction did not run
(stopped by low memory); increments 15 and 16 are blocked or designed only; and the external gates (independent
penetration test, hardware, clean-VM desktop, compliance reviews, pilot, release authorization) are open.

What *is* established: 3b, 3c, 4, 5, 6, 7 verified on SQLite, PostgreSQL and the browser; 8, 10, 12, 13, 14 and the
OBS-V6-01 fix tested on SQLite and PostgreSQL (OBS-V6-01: unit only). No financial, tenant or permission regression
was found in any run.

## 2. Repository

| | |
|---|---|
| Worktree | `C:\Users\cheta\Documents\restora-worktrees\mega-engineering` (protected checkout and RestoraTestVM untouched; VM binaries used read-only for disposable PostgreSQL instances, deleted after) |
| Branch | `feat/password-recovery` (local commits only; **nothing pushed, merged or deployed**) |
| Session commits | `8bb7e91` 3b · `9d2fe33` 3c · `6bd7b96` 4 · `6934bbf` 5 · `60388e9` 6 · `c8e0d6b` 7 · `6ccdda7` docs · `e0321f3` 8 · `07c6ede` 10 · `e164ed5` 12 · `0793879` 13 · `5c542b1` 14 · `5bfd7c8` OBS-V6-01 · `6ebfe62` 11 · (this docs commit) |
| Migrations added | `20261114100000_kot_round`, `20261114140000_printer_profile`, `20261114160000_receipt_templates`, `20261114180000_forecasting` (SQLite and PostgreSQL; additive; `migrate diff` clean on PostgreSQL) |

## 3. Increments

| # | Status | Evidence |
|---|---|---|
| 1–3 | Verified earlier (`1a682d4`, `90eec0f`, `42b810b`) | Tracker |
| 3b | VERIFIED L2–L4 (paper pending) | SQLite 3,570; PostgreSQL 2,473 / 0 failed; browser 159/159 |
| 3c | TESTED L2–L4 (paper pending) | SQLite full suite; PostgreSQL 2,543 / 0 failed; browser 159 passed |
| 4 | TESTED L2, L3 | Cross-tenant: 20 HTTP attempts all 404, foreign rows unchanged; static ratchet. **No RLS** |
| 5 | VERIFIED L2–L4 | Cashier 403 on 16 finance reads; till day completes |
| 6 | TESTED L2, L4 | One Owner under 4-way concurrent first run; OWNREC-001/002 7/7 |
| 6b | BLOCKED: gate B (Owner approval + package versions) | Assessment documents |
| 7 | TESTED L2, L3 | 8-till race, split-share race, remainder race; 4,500 seeded split cases |
| 8 | TESTED L2, L3; browser pending | Golden receipts unchanged; invoice reprints with its issue-time template |
| 9 | IN PROGRESS | Static review; reproduction loop ready (`accd4.sh`), not run |
| 10 | TESTED L2, L3; browser pending | Model 8, service 5 |
| 11 | IMPLEMENTED (2 specs, not run); ~20 Unverified inventory rows remain | — |
| 12 | TESTED (component); browser sweep pending | — |
| 13 | TESTED L2, L3 | Decision D-4 recorded |
| 14 | TESTED; activation BLOCKED (bucket, scheduler) | AWS SigV4 example reproduced |
| 15 | EXPLICITLY EXCLUDED (Owner, 2026-11-14) | Not implemented; Razorpay checkout stays retired |
| 16 | DESIGNED only | `DESKTOP_CLOUD_ACCEPTANCE.md` |
| 17 | Checklist DONE; physical run BLOCKED | `HARDWARE_QUALIFICATION_CHECKLIST.md` |
| 18 | IN PROGRESS | This document, the matrix |

## 4. Tests run in this session (counts from the logs)

| Run | Result |
|---|---|
| SQLite full suite (3b) | 3,570 passed, 0 failed |
| SQLite full suite (3c–7) | 3,592 passed; 6 failures were assertions of the old behaviour, updated and green |
| SQLite full suite (8–14) | 302 files passed; 3 failures (nav order, 2 registry assertions) fixed and green |
| PostgreSQL 16 (3b / 3c–7 / 8–14) | 2,473 / 2,543 / 2,580 passed; 0 / 0 / 2 failed (the 2 fixed) |
| Browser (3b / 3c–7) | 159/159; 159 passed + Owner recovery 7/7 |
| Browser (8–14) | **Not run** |
| Skipped | 13 (SQLite) / 54–64 (PostgreSQL): provider-specific or desktop-only files, by design |

## 5. Financial, security, data

- Financial: no overpayment or double settlement under 2-, 3-, 5- and 8-way races on both databases; split shares exact
  to the paisa; refund caps and idempotency covered; templates cannot change amounts.
- Security: cashier least privilege fixed; tenant isolation tested with real foreign ids (application layer only, no
  RLS); every route authorization-swept; new permission `settings.receipts` (Owner, Admin). Independent penetration
  test: not done (must be independent).
- Data: four additive migrations; upgrade path from the previous release tested on PostgreSQL.

## 6. External dependencies and Owner actions

See `EXTERNAL_DEPENDENCY_REGISTER.md` (updated). In order of impact:

1. Release decisions: Better Auth gate B; D-4 (loyalty on partial refunds, default recorded). (D-2 / increment 15 is excluded from V6.)
2. Run the pending verification when ≥ 4 GB RAM is free: `bash /tmp/tmp.K7RTOGJFBA/chain-8.sh` stages build + browser
   + ACC-D4 (or the last three lines of it).
3. Hosting: export bucket + scheduler (`DURABLE_EXPORTS_AND_SCHEDULER.md`); hosted Owner bootstrap (B-01).
4. Hardware session (`HARDWARE_QUALIFICATION_CHECKLIST.md`); clean Windows VM; code-signing certificate.
5. Independent penetration test; tax and legal reviews (`COMPLIANCE_REVIEW_PACKAGE.md`).
6. Staging acceptance with a cooperating restaurant (`RESTAURANT_ACCEPTANCE_TEST_PACKAGE.md`).

## 7. Runbooks (prompt §16) → existing documents

| Scenario | Document |
|---|---|
| Payment failure, wrong money | `docs/incident-response.md` §4 |
| Cloud outage / database down | `docs/incident-response.md`, `docs/production-runbook.md` §4 |
| Database corruption, failed migration | `docs/database-recovery-and-migrations.md`, `docs/production-runbook.md` §3–4 |
| Failed deployment / rollback | `docs/production-hardening/rollback-runbook.md`, `docs/production-runbook.md` §3 |
| Printer failure | `docs/handover/epson-usb-printer-setup.md`, `HARDWARE_QUALIFICATION_CHECKLIST.md` |
| Backup / restore failure | `docs/handover/backup-and-recovery-procedure.md` |
| Security incident, leaked secret, breach | `docs/incident-response.md` §4–5 |
| Owner recovery failure | `docs/password-recovery.md`, `/recover/support` (B-05 key custody) |
| Sync failure | Not applicable until Sync V2 exists |
| Desktop crash, disk exhaustion, Cloud Mode offline | `docs/v6/DESKTOP_OPERATIONS_RUNBOOK.md` (not yet rehearsed on a clean machine) |

## 8. Release gates

| Gate | Status |
|---|---|
| 1 Functional | NOT TESTED (browser run of the last batch pending) |
| 2 Financial integrity | PASS for automated scope (L2, L3); reconciliation with a real day pending pilot |
| 3 Security | BLOCKED (independent penetration test) |
| 4 Database | PASS (both databases, migrations clean) |
| 5 Offline and sync | NOT TESTED (Sync V2 not built; product statement: online = hosted, offline = desktop) |
| 6 Desktop | BLOCKED (clean VM, signed installer) |
| 7 Hardware | BLOCKED (devices) |
| 8 Backup / DR | BLOCKED (provider-level restore rehearsal) |
| 9 Performance | NOT TESTED |
| 10 Infrastructure | NOT TESTED (no deployment in scope) |
| 11 Monitoring | NOT TESTED (OBS-V6-01 fixed in code) |
| 12 Compliance | BLOCKED (qualified reviews) |
| 13 Pilot | BLOCKED |
| 14 Release authorization | BLOCKED (Owner) |

**Recommendation:** do not release. Next engineering step: run the pending build, browser and ACC-D4 stages, fix what
they find, then continue with the remaining Unverified rows (increment 11).
