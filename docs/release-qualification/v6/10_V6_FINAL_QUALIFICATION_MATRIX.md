# 10 — V6 final qualification matrix

Status as of 2026-11-18. This matrix states what evidence exists; it does not re-run anything. Sources:

- the V6 handover (`docs/v6/RESTORA_V6_FINAL_ENGINEERING_HANDOVER.md`);
- the RC.6 report;
- this audit.

"Commit" is where the evidence was produced. Evidence on an older commit is not evidence for RC.7.

| Area | Item | Status | Commit / evidence |
|---|---|---|---|
| Application | Startup / shutdown / restart (packaged) | PASS | RC.6 S1–S6 (M-L) |
| Application | Crash recovery | PARTIAL | Idle kill only |
| Application | Authentication, sessions, step-up, recovery | PASS (automated) | V6 line SQLite 3,656 / 0, `d276c0d`. AUTH-01..08 on the phase line (CI results not recorded for `4e181ea`) |
| Application | Dashboard, POS, KDS, inventory, procurement, reservations, reports, admin | PASS (automated, browser) | Browser 191/1 (spec-order fix re-run 9/9) on the V6 line; **not on `4e181ea`** |
| Application | Packaged back-office routes, first session | **FAIL** | DEF-01 |
| Financial | Duplicate payment, overpayment, refunds, split bills, audit trail | PASS (automated L2/L3, both databases) | V6 handover §5 |
| Financial | Online payment gateway | NOT APPLICABLE | Razorpay retired; increment 15 excluded |
| Cloud | Authentication, API authorization | PASS (automated) | Route sweep, foreign-id 404 |
| Cloud | Hybrid order mirror: outbox idempotency, retry, conflict | PASS (automated) | `tests/desktop`, sync suites (V6 line) |
| Cloud | Two-way sync (Sync V2) | BLOCKED | Numbering decision |
| Cloud | Cloud mode on the packaged build | PARTIAL | OI-09 |
| Cloud | Staging on the release commit | NOT TESTED | Staging is `561f2f6` |
| Desktop | Portable startup | PASS, with DEF-01 | RC.6 |
| Desktop | Installer, first-run, uninstall | PASS (M-R only) | OI-04, OI-06 |
| Desktop | Upgrade RC.5 → RC.6 | NOT TESTED | OI-03 |
| Desktop | Backup | PASS | RC.6 (M-L) |
| Desktop | Restore with transactions | NOT TESTED | OI-13 |
| Desktop | Printing | NOT TESTED | OI-10 |
| Desktop | Windows restart persistence | PASS (M-R) | OI-04 |
| Desktop | Code signing | **FAIL** | DEF-02 |
| Database | Migrations clean on SQLite + PG 16/17 | PASS on the V6 line; CI job for `4e181ea` not run | — |
| Database | Production 33 → 41 on a restored copy | NOT TESTED | 09 D-4 |
| Security | Independent penetration test | BLOCKED | External |
| Security | Database RLS | FAIL (not implemented) | SEC-V6-01 |
| Hardware | Printers, drawer | BLOCKED | Devices |
| Operations | Monitoring and alerting | NOT TESTED (absent) | 15 |

**Verdict: NOT READY for production.** The internal-testing qualification of RC.6 stands.
