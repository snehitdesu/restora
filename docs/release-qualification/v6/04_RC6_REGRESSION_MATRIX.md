# 04 — RC.6 regression matrix

Statuses: PASS / FAIL / PARTIAL / BLOCKED / NOT TESTED.

The "RC.6 evidence" column cites the RC.6 report (`restora-v6-render/docs/release-qualification/rc6/`). Grades:

- **A**: automated.
- **M-L**: manual, corroborated by logs.
- **M-R**: manual, tester-reported only.

| ID | Area | Test | RC.6 status | RC.6 evidence | Required for RC.7 |
|---|---|---|---|---|---|
| R-01 | Packaged | Portable first launch, all back-office routes load | **FAIL** (DEF-01) | `server.log` S1 | Repro + fix (02); 3 clean first runs plus double-launch |
| R-02 | Packaged | Installed build, all back-office routes in first session | NOT TESTED | — | Control run on clean VM |
| R-03 | Packaged | Mode choice: Local | PASS (M-L) | `main.log` | Repeat |
| R-04 | Packaged | Mode choice: Cloud / close / kill on mode page | PARTIAL | OI-09 | Run on clean VM against staging |
| R-05 | Packaged | Owner setup, menu import, tables | PASS (M-L) | `main.log` | Repeat |
| R-06 | Packaged | POS order, KOT, bill | PASS (M-R) | Tester only | Re-run with log capture |
| R-07 | Packaged | KDS | PASS (M-R) | Tester only | Re-run |
| R-08 | Packaged | Session persists over restart | PASS (M-L) | `server.log` | Repeat |
| R-09 | Packaged | Graceful shutdown / restart ×5 | PASS (M-L) | `main.log` | Repeat |
| R-10 | Packaged | Forced termination, relaunch | PASS (M-L, idle only) | S5/S6 | Add kill during write and during migration (R-6) |
| R-11 | Backup | Automatic backup verified | PASS (M-L) | Manifests | Repeat |
| R-12 | Restore | Restore of setup-only data | PASS (M-L) | `main.log` | **Restore with transactions (OI-13)** |
| R-13 | Upgrade | RC.5 → RC.6 with data | NOT TESTED | OI-03 | Clean VM, hash-verified RC.5 |
| R-14 | Downgrade | Older build refuses RC.6 data | NOT TESTED | OI-05 | Clean VM |
| R-15 | Install | Installer install / first launch / restart / uninstall | PASS (M-R) | OI-04 | Captured evidence |
| R-16 | Uninstall | Data kept, reinstall reopens it | PARTIAL | OI-06 | Clean VM |
| R-17 | Security | Fuses and asar integrity in the shipped exe | NOT TESTED | OI-08 | `desktop:verify` in CI on the same bytes |
| R-18 | Security | Host header 421, loopback only, cookie flags | NOT TESTED | OI-08 | As above |
| R-19 | Signing | Authenticode valid | **FAIL** | DEF-02 | Certificate |
| R-20 | Printing | KOT and receipt on paper | NOT TESTED | OI-10 | Hardware session |
| R-21 | Automated | Unit + desktop E2E on the build commit | NOT TESTED for `4e181ea` | OI-02 | CI run on the RC.7 commit |
| R-22 | Cloud | 8 pending PostgreSQL migrations on a restored production copy | NOT TESTED | Deploy log §6 | 09 §3 |
| R-23 | Cloud | Synthetic PostgreSQL 16/17 upgrade rehearsal + backup drill | NOT TESTED (CI job exists, `72d3d57`, never run on GitHub for this commit) | CI file | Green CI |
| R-24 | Cloud | Staging smoke on the RC.7 commit | NOT TESTED (staging runs `561f2f6`) | Railway record | 11 |

Rule: a row moves to PASS only with an artifact hash, a commit, and stored evidence. A tester statement alone is not
enough.
