# 00 — Project and account discovery

Audit date: 2026-11-18, 02:00–02:40 IST. Read-only. No push, transfer, remote change, deploy, secret or database
operation was performed. Every fact below has its source command or file; anything not verified is marked **UNVERIFIED**.

## 1. Repository identity

| Item | Value | Source |
|---|---|---|
| Remote | `https://github.com/snehitdesu/restora.git` (fetch and push) | `git remote -v` |
| Owner | `snehitdesu`: a GitHub **User** account (not an organization), created 2025-10-25 | `GET api.github.com/users/snehitdesu` |
| Repository name | `restora` | remote URL |
| Visibility | **Private**. An unauthenticated `GET /repos/snehitdesu/restora` returns 404, while an authenticated `git ls-remote` succeeds | API + `git ls-remote` |
| Default branch | **UNVERIFIED** (needs an authenticated API call); `main` is assumed by CI (`on.push.branches: [main]`) | `.github/workflows/ci.yml` |
| Remote branches (11) | `main`, `release/v6-rc6`, `phase1/qualification`, `phase2/engineering`, `feat/password-recovery`, `feat/production-hardening`, `feat/cyclic-customer-tokens`, `engineering/mega`, `fix/windows-release-gates`, `release/coders-cafe-2026-10-13`, `claude/serene-ramanujan-rmvdss` | `git ls-remote --heads origin` |
| Tags | **None**, locally or on the remote. No RC has ever been tagged | `git tag`, `git ls-remote --tags origin` (0) |
| Pull requests | #1–#6 exist; #6 still has a `merge` ref, so it is probably open | `git ls-remote origin 'refs/pull/*'` |
| `gh` CLI | Not installed. Branch protection, environments, secrets names, webhooks, apps, deploy keys, Pages and packages **could not be inspected** | — |

## 2. Remote branch heads (2026-11-18)

| Branch | Head | Meaning |
|---|---|---|
| `main` | `0b83096` | Phase 1 qualification line (= `phase1/qualification`) |
| `release/v6-rc6` | `bc194ad` | RC.6 release branch, **one commit behind** the build commit |
| `phase2/engineering` | `fd636e9` | Phase 2 implementation |
| `feat/password-recovery` | `0e847bc` | Merge of PR #5 (cyclic tokens). The local branch in this worktree has **diverged** (local `4680864` is not on the remote) |

## 3. Local checkouts on this machine

| Path | Branch / HEAD | State | Rule |
|---|---|---|---|
| `C:\Users\cheta\Documents\restora` | `fix/windows-release-gates` / `26aad68` | clean | **Protected (RC.5). Not touched** |
| `C:\Users\cheta\Documents\restora-v6-render` | `deploy/v6-render` / `4e181ea` | untracked: `docs/release-qualification/rc6/` and six `*.before-*-fix` copies | **The RC.6 build worktree.** Read only; not modified by this audit |
| `C:\Users\cheta\Documents\restora-worktrees\mega-engineering` | `feat/password-recovery` / `4680864` | modified `package.json` / `package-lock.json` (adds `@electron/fuses`; not from this audit, preserved) | This audit's documents live here |

## 4. Target account: `restorsmain`

| Check | Result |
|---|---|
| `GET api.github.com/users/restorsmain` | **404 Not Found** |
| `GET api.github.com/orgs/restorsmain` | **404 Not Found** |
| Near spellings (`restoramain`, `restora-main`, `restorasmain`, `restorsmain1`, `restorsmainn`) | all 404 |

**Finding ACC-01 (blocking for Phase 2):** no GitHub user or organization named `restorsmain` exists that the public
API can see. Possible explanations: the account has not been created yet; the name is spelt differently; or the
account is suspended or flagged (GitHub also answers 404 for those). The audit cannot tell which.
**Owner action:** confirm the exact login, create it if needed, and sign in to it once in a browser.

Whether the user controls both accounts, and whether either has 2FA, **cannot be verified** from here. GitHub shows
2FA status only to the account itself and to organization owners.

## 5. Questions in the brief, answered

| # | Question | Answer |
|---|---|---|
| 1 | Is `restorsmain` a user or an organization? | **Unknown: the account does not exist (yet).** Recommendation in §7 |
| 2 | Does the user control both accounts? | `snehitdesu`: yes (authenticated git access from this machine). `restorsmain`: cannot be verified |
| 3 | Can the repository be transferred? | Yes in principle: personal → personal or personal → organization; admin access is required (GitHub docs) |
| 4 | Does the target already have `restora`? | Cannot be checked until the account exists. A same-name repository or a fork in the same network blocks transfer |
| 5 | Are issues, PRs, releases, tags preserved? | Issues, PRs, wiki, stars, watchers and commit history: yes (GitHub docs). There are no tags or releases to lose. Branches travel with the git data |
| 6 | Do Actions secrets / environments need recreating? | GitHub docs: "webhooks, services, secrets, or deploy keys … remain associated". Environments, Actions variables and branch protection are **not stated**: verify each after transfer. If the target is a **Free** plan, a private repo loses protected branches |
| 7 | Are deployment providers connected to the old account? | Railway: GitHub App **not installed**, deployed by CLI upload. Antideploy: source archive upload from this machine, no GitHub link known. Vercel: `vercel.json` exists and the RC.5 checkout has a "disable deployment" commit, so a Vercel project may be linked to the GitHub repo (**UNVERIFIED**) |
| 8 | OAuth apps, webhooks, GitHub Apps? | Not inspectable without `gh` / an authenticated session. Known: a Railway OAuth identity link exists for `snehitdesu` (2026-11-14) |

## 6. Deployment providers found

| Provider | Role | Evidence | Linked to GitHub? |
|---|---|---|---|
| **Antideploy** (`restora-website`, `https://restora-download.antideploy.app`) | **Production**: public website, hosted restaurant app, installer download. Neon PostgreSQL 17 | `deploy/antideploy/README.md`; deploy log 2026-11-17; last recorded live deploy `264e7bfe` = `872fefe` (2026-11-12) | No (archive upload) |
| **Railway** (project `RESTORA`, env `staging`, `https://restora-app-staging.up.railway.app`) | **Staging**: own Railway PostgreSQL | `railway.json`, `deploy/railway/*`, deployment `205d86da` of `561f2f6` (2026-11-14) | No (GitHub App not installed) |
| **Vercel** | Unclear; `vercel.json` has one cron | `vercel.json`; RC.5 checkout commit `26aad68` | **UNVERIFIED** |
| GitHub Actions | CI only, no deployment | `.github/workflows/ci.yml` | n/a |

None of these is "live state verified today". The production deploy state comes from the 2026-11-12 record and the
2026-11-17 log, not from a fresh API read. Reading it again needs the Antideploy token, which is the owner's.

## 7. Ownership-transition recommendation

1. **Create `restorsmain` as a GitHub organization** (owned by the person's personal account, with a second owner for
   recovery), not as a second personal account. Reasons: GitHub's own guidance discourages shared or extra personal
   accounts; an organization gives teams, least-privilege roles, environments with required reviewers, and owner
   recovery through a second owner. If it must be a personal account, the transfer works the same way, but every
   item in 05 §5 still applies.
2. Use **GitHub's official repository transfer** of `snehitdesu/restora` to `restorsmain/restora` (05). Do not
   recreate the repository from a copy.
3. Do the transfer **before** connecting CI, Railway or Vercel to the new owner, and **after** RC.6's build commit
   `4e181ea` is pushed (01 §4), so nothing that matters exists only on this laptop.
4. Do not create a repository at `snehitdesu/restora` afterwards: that permanently deletes the redirect.

Required owner actions: ACC-01 (create or correct the account), the plan choice (organization or user), and
approvals A-01 to A-04 in the master tracker.
