# RESTORA V6 production release — master tracker

Created 2026-11-18. Statuses: NOT STARTED · IN PROGRESS · BLOCKED · READY FOR REVIEW · APPROVAL REQUIRED · COMPLETE.
COMPLETE only with evidence. "Owner" is the person who must act. The release owner is the product Owner; Claude does
the engineering and documentation work.

## Phases

| Phase | Doc | Status | Evidence / blocker |
|---|---|---|---|
| Discovery | 00 | READY FOR REVIEW | API and git reads 2026-11-18. ACC-01: `restorsmain` does not exist |
| 0 Baseline | 01 | READY FOR REVIEW | Artifacts re-hashed (match). Build commit `4e181ea` unpushed |
| 1 Defects | 02, 03, 04 | READY FOR REVIEW | DEF-01 probable cause identified (portable launcher `RMDir /r` on a shared dir); not reproduced |
| 2 GitHub ownership | 05 | BLOCKED | ACC-01; approvals A-01, A-04, A-05 |
| 3 CI/CD | 06 | READY FOR REVIEW | Proposals C-1..C-8; nothing changed |
| 4 Architecture | 07 | READY FOR REVIEW | — |
| 5 Infrastructure | 08 | READY FOR REVIEW | INF-01, INF-02 are P0 |
| 6 Database | 09 | APPROVAL REQUIRED | D-4 needs A-09 |
| 7 Qualification | 10 | IN PROGRESS | Verdict NOT READY |
| 8 Staging | 11 | NOT STARTED | Needs RC.7 and A-12 |
| 9 Desktop release | 12 | BLOCKED | Signing (A-10), DEF-01 |
| 10 Go / no-go | 13 | NOT STARTED | All NO-GO |
| 11 Production | 14 | NOT STARTED | — |
| 12 Monitoring | 15 | NOT STARTED | Provider choice (owner) |
| 13 Rollback / DR | 16 | READY FOR REVIEW | Needs owner sign-off on forward-fix-only |

## Tasks

| ID | Task | Pri | Depends | Owner | Status | Completion criterion |
|---|---|---|---|---|---|---|
| T-01 | Create or confirm the `restorsmain` GitHub account, as an organization with two owners and 2FA | P0 | — | Owner | BLOCKED (ACC-01) | `GET /orgs/restorsmain` 200 |
| T-02 | Push `4e181ea` to `release/v6-rc6`, tag `v1.0.0-rc.6` | P0 | — | Owner approves, Claude runs | APPROVAL REQUIRED (A-02) | `ls-remote` |
| T-03 | Clean the RC.6 worktree (OBS-02 files; commit the rc6 report) | P1 | — | Owner of that worktree | APPROVAL REQUIRED (A-03) | Clean status |
| T-04 | DEF-01 reproduction | P1 | — | Claude | APPROVAL REQUIRED (A-07) | 02 repro evidence |
| T-05 | DEF-01 fix F1 plus guard | P1 | T-04 | Claude | NOT STARTED | Repro clean on new build |
| T-06 | Production variables E-1..E-3 on Antideploy | P0 | — | Owner approves | APPROVAL REQUIRED (A-11) | Key list |
| T-07 | Mitigate INF-02 (platform migrate before guard): set T-06 **before** any deploy, and evaluate a hosted Prisma config that runs the guard inside the platform migrate step | P0 | T-06 | Claude | NOT STARTED | Design plus local test |
| T-08 | Provider backup and restore verified | P0 | — | Owner (provider access) | BLOCKED | Backup id, restore test |
| T-09 | Restored-copy 33 → 41 rehearsal | P0 | T-08 | Claude | APPROVAL REQUIRED (A-09) | 09 D-4 record |
| T-10 | CI changes C-1..C-8 (PR) | P1 | T-01 optional | Claude | NOT STARTED | Merged PR |
| T-11 | Transfer the repository | P0 | T-01, T-02 | Owner | APPROVAL REQUIRED (A-04) | 05 §8 |
| T-12 | Update remotes in the 3 local checkouts | P1 | T-11 | Claude | APPROVAL REQUIRED (A-05) | `git remote -v` |
| T-13 | Reconnect Railway (GitHub App) / Vercel | P2 | T-11 | Owner | APPROVAL REQUIRED (A-06) | — |
| T-14 | RC.7 build in CI | P0 | T-02, T-05 | Claude | NOT STARTED | Run id plus hashes |
| T-15 | Clean-VM packaged qualification (OI-03..06, 08, 09, 13) | P0 | T-14, a VM | Owner (VM) plus Claude | BLOCKED (VM) | 04 rows |
| T-16 | Code-signing certificate | P0 | — | Owner | BLOCKED (purchase, A-10) | Valid signature |
| T-17 | Staging on RC.7 | P0 | T-14 | Claude | APPROVAL REQUIRED (A-12) | 11 |
| T-18 | Monitoring provider and alerting | P1 | — | Owner | NOT STARTED | Live monitor |
| T-19 | Production deploy | P0 | 13 all GO | Owner | NOT STARTED | 14 |
| T-20 | Drop `4680864` from any release path (duplicates `82895cf`) | P2 | — | Claude | READY FOR REVIEW | Not in release |

## Approval register (nothing below has been granted)

| ID | Action | Why it needs approval |
|---|---|---|
| A-01 | Account type for `restorsmain` (organization recommended) and plan | Billing / ownership |
| A-02 | Push `4e181ea` and tags | Push |
| A-03 | Changes in the `restora-v6-render` worktree | Another worktree |
| A-04 | Repository transfer | Ownership |
| A-05 | Change remote URLs | Remote change |
| A-06 | Install GitHub Apps / reconnect providers | External integration |
| A-07 | Launch the RC.6 portable exe (scratch data dir) to reproduce DEF-01 | Runs a release build on the host |
| A-08 | Clean-VM installer and upgrade rehearsals | Protected environment |
| A-09 | Production backup and restore into a scratch database | Production data access |
| A-10 | Code-signing certificate purchase and key custody | Billing / credentials |
| A-11 | Set E-1..E-3 on Antideploy | Production variables |
| A-12 | Staging deploy | Deployment |
| A-13 | Release manifest → RC.7 and bucket upload | Installer publication |
| A-14 | Production deploy and production migrations | Production |
