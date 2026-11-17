# 03 — RC.6 stabilization plan

Goal: replace RC.6 (a local, unsigned build from an uncommitted tree) with **RC.7**, built by CI from a tag. Every step
below that changes code is proposed only. Steps marked **A-xx** need the approval named in the master tracker.

| # | Step | Depends on | Approval | Exit evidence |
|---|---|---|---|---|
| S-1 | Push `4e181ea` to `release/v6-rc6` (fast-forward) and tag `v1.0.0-rc.6` | — | A-02 (push) | `git ls-remote` shows both |
| S-2 | Archive or delete the six `*.before-*-fix` files, and commit `docs/release-qualification/rc6/` in the RC.6 worktree | Owner of that worktree | A-03 | Clean `git status` |
| S-3 | DEF-01 reproduction on RC.6 portable (02 §Reproduction) | — | A-07 | Log and directory listing |
| S-4 | DEF-01 fix F1 (`portable.unpackDirName: true`) plus a build-time assertion | S-3 (or the owner accepts the risk without a repro) | Code change (routine once approved) | Repro passes on the new build |
| S-5 | Hosted-only fixes, if any, from the rehearsal (S-8) | S-8 | — | — |
| S-6 | Bump to `1.0.0-rc.7`, open a PR into `release/v6`, run full CI (`workflow_dispatch scope=full`) | S-1, S-4, account transfer optional | A-02 | Green CI run id |
| S-7 | CI `desktop` job artifacts become RC.7 (SHA256SUMS from CI) | S-6 | — | Artifact plus run id |
| S-8 | Restored-copy rehearsal of the 8 pending PostgreSQL migrations (09 §3) | Provider backup access | A-09 | Rehearsal record |
| S-9 | Packaged qualification on a clean VM: OI-03, 04, 05, 06, 08, 09, 13 on RC.7 | S-7, clean VM | A-08 | 04 matrix rows re-graded |
| S-10 | Code signing (OI-07) | Certificate purchase | A-10 | `Valid` signature |
| S-11 | Release record `docs/desktop-release-rc7.md` with hashes | S-7 | — | Committed |

## Not in RC.7 scope

- Better Auth (gate B).
- Sync V2 (numbering decision).
- Razorpay (excluded).
- Database row-level security (SEC-V6-01, planned as P1 after RC.7).

## Local work that must not ride along

`4680864` (this worktree) duplicates fixes on the RC.6 line; drop it from any release merge. The uncommitted
`@electron/fuses` dependency in this worktree's `package.json` is a new package. It is not to be added to the release
without an explicit package approval.
