# 13 — Production go / no-go checklist

Every line must be **GO with evidence** before approval A-14 (production deploy) can be requested.

| # | Check | Status 2026-11-18 | Evidence needed |
|---|---|---|---|
| G-1 | Repository owned by `restorsmain`; old URL redirects | **NO-GO**: the account does not exist (ACC-01) | 05 §8 |
| G-2 | CI runs under the intended owner; release tag built by CI | NO-GO | Run id |
| G-3 | Production environment protection (required reviewers) | NO-GO: none | Settings screenshot |
| G-4 | Production variables E-1..E-3 set (INF-01) | **NO-GO** | Key list (names only) |
| G-5 | Fresh verified production backup; restore path known | NO-GO (INF-05) | Backup id plus restore test |
| G-6 | 8-migration rehearsal on a restored copy passed (09 D-4) | NO-GO | Rehearsal record |
| G-7 | Staging on the same commit: smoke plus cloud-mode interop green | NO-GO | 11 |
| G-8 | Desktop RC.7: CI green, DEF-01 closed, OI-03 upgrade passed | NO-GO | 04 |
| G-9 | Artifact hashes recorded and match the distributed files | NO-GO | SHA256SUMS |
| G-10 | Health checks: `/api/health/ready` monitored externally | NO-GO | Monitor link |
| G-11 | Rollback written and accepted, including **forward-fix-only after first sign-in (AUTH-06)** | Drafted (16) | Owner sign-off |
| G-12 | Operational contacts and support process (owner lockout) | NO-GO (OI-12) | Named people |
| G-13 | Code signing, or an explicit owner acceptance of an unsigned pilot | NO-GO | Signature or written acceptance |
| G-14 | Independent penetration test, or an explicit owner risk acceptance | NO-GO | Report |

**Current decision: NO-GO.**
