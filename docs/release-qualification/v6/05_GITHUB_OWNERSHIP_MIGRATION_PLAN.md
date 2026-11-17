# 05 — GitHub ownership migration plan

**Nothing in this plan has been executed.** The transfer itself is approval **A-04**.

## 1. Identities

| | Current | Target |
|---|---|---|
| Account | `snehitdesu` (GitHub User, created 2025-10-25) | `restorsmain`: **does not exist** as a user or organization (API 404, 2026-11-18; ACC-01) |
| Repository | `snehitdesu/restora` (private) | `restorsmain/restora` (proposed; keep the name so redirects are simple) |

## 2. Recommended strategy: official transfer

Use **official transfer** (Settings → General → Danger Zone → Transfer). Reasons:

- It keeps issues, PRs (#1–#6), wiki, stars, watchers and full commit history.
- Webhooks, services, secrets and deploy keys "remain associated" (GitHub docs, read 2026-11-18).
- It redirects old web and git URLs.

A controlled migration (new repository plus `git push --mirror`) loses issues, PRs and their review history. It is
only justified if a transfer is impossible, for example a same-name repository already in the target. Never use a ZIP
copy.

## 3. Preconditions (all must be true)

| # | Precondition | How verified |
|---|---|---|
| P-1 | `restorsmain` exists. Recommended: an **organization** with two owners (05 §6) | Owner creates it; `GET /orgs/restorsmain` 200 |
| P-2 | The target has no repository named `restora` and no fork in the same network | Owner checks in the UI |
| P-3 | The target plan keeps the features in use. **A Free plan loses protected branches on a private repo** | Owner chooses the plan (billing: not this audit's decision) |
| P-4 | RC.6 build commit `4e181ea` pushed; no work exists only locally that should travel | `git ls-remote` (A-02) |
| P-5 | No CI run or deploy in progress | Actions tab |
| P-6 | 2FA on both accounts; recovery codes stored offline | Each account owner confirms |
| P-7 | Snapshot of the current settings (§4) recorded before the transfer | Owner screenshots or exports |
| P-8 | For a user target: the new owner accepts within **one day** (the invitation expires) | — |

## 4. Inventory to record before transfer (could not be read here: no `gh`, no authenticated API)

- Default branch.
- Branch protection rules.
- Rulesets.
- Environments and their reviewers.
- Actions secrets: names only (`WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` are referenced by CI; whether they are set is unknown).
- Actions variables.
- Webhooks.
- Deploy keys.
- Installed GitHub Apps (Vercel? Railway is not installed).
- Pages (expected none).
- Packages (expected none).
- Collaborators.
- Open PRs (#6).

## 5. What survives, and what to reconnect

| Resource | After transfer | Action |
|---|---|---|
| Git history, branches | Preserved | — |
| Tags, releases | None exist | Create `v1.0.0-rc.6` **after** the transfer, under the new owner |
| Issues, PRs, wiki, stars | Preserved (docs) | Check #6 |
| Collaborators | User → user: old owner and collaborators become collaborators. User → organization: org defaults apply | Re-grant least privilege |
| Actions secrets | "Remain associated" (docs) | **Verify names exist**. Rotate the signing certificate password anyway if the old owner should lose access |
| Actions variables, environments | Not stated in the docs | Verify each; recreate if missing |
| Branch protection | Lost on a Free-plan private repo | Re-create on the new owner's plan |
| Webhooks, deploy keys | Remain (docs) | Review each and remove stale ones |
| GitHub App installations (Vercel, future Railway) | Not stated | **Re-install on `restorsmain`**, then reconnect the projects |
| Old URL redirect | Automatic for web and git | Update remotes: `git remote set-url origin https://github.com/restorsmain/restora.git` in **each** of the three local checkouts (A-05). Never create a new `snehitdesu/restora` |
| Railway | Not GitHub-linked (CLI upload) | Install the Railway GitHub App on `restorsmain/restora` only (A-06) |
| Antideploy | Archive upload, no GitHub link | None. Its account identity is separate (decide whether it moves too: owner) |
| Hard-coded references | `website`, docs and scripts may name `snehitdesu/restora` | grep and update in a PR after the transfer |

## 6. Account security

- Organization `restorsmain`:
  - two owners (the person's personal account plus a recovery account), both with 2FA;
  - members by team with least privilege;
  - "Require 2FA" on.
- Personal access tokens: fine-grained, scoped to `restorsmain/restora`, with expiry. Never paste them into chat or
  commit them.
- Commit identity: this worktree has no `user.email` configured. Commits made after the transfer should use an
  identity the owner chooses. Changing git config needs approval.

## 7. Execution sequence (after approvals)

1. P-1 … P-8 true. Record §4.
2. Transfer (A-04). The new owner accepts.
3. Verify (§8).
4. Update the remote URLs in the local checkouts (A-05).
5. Recreate environments and protection (06).
6. Reconnect apps (A-06).

## 8. Post-transfer verification

- `git ls-remote` on the new URL lists the same 11 heads with the same SHAs.
- The old URL redirects.
- Issues and PRs are present.
- Each secret name listed in §4 is present.
- A `workflow_dispatch` CI run (scope `qualification`) goes green.
- Protection rules are active on `main` and `release/v6`.

## 9. Rollback

A transfer can be reversed by transferring back, which needs the same acceptance. Redirects follow the latest move.
Anything recreated (apps, environments) must be undone by hand.

**The one irreversible mistake is creating a repository at the old path**: it permanently deletes the redirect. Do not
do that.
