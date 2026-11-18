# RESTORA V6 release: master tracker (RC.6 → RC.7 → production)

This is the **single** release tracker from 2026-11-18 on. It continues the audit tracker
`docs/release-qualification/v6/RESTORA_V6_PRODUCTION_RELEASE_MASTER_TRACKER.md` in the mega-engineering worktree:
- commit `bb34ebe`, local, not pushed;
- not modified, because that worktree is outside this release's authorization.

Its 18 audit documents (00–16) are the reference for the findings named here. A row is **DONE** only with evidence.
The runbook for owner actions is `RC7_RELEASE_RUNBOOK.md`, in this folder.

## 1. Repository and branch (verified 2026-11-18, 02:40 IST)

| Item | Value |
|---|---|
| Release worktree | `C:\Users\cheta\Documents\restora-v6-render` |
| Branch | `deploy/v6-render` |
| Base | `4e181ea` (the RC.6 build commit, unpushed). `origin/release/v6-rc6` = `bc194ad`; `origin/main` = `0b83096` |
| Remote | `origin https://github.com/snehitdesu/restora.git` (private; the unauthenticated API returns 404) |
| New local commits | `1d5badb` (INF-02), `0567613` (DEF-01), `96f1f54` (CI C-1..C-8), plus the docs commit for this tracker. **None pushed** |
| Untracked, preserved | the 6 `*.before-*-fix` backups and `docs/release-qualification/rc6/` (RC.6 report, PDF, matrix, outstanding items). Not modified, not committed |
| `4680864` | Not in this branch: `git merge-base --is-ancestor 4680864 HEAD` is false; it is only on `feat/password-recovery`. It stays out of the release (it duplicates `82895cf`) |
| Version | `package.json` `1.0.0-rc.6`. The RC.7 bump waits for the content freeze (runbook §4) |
| Not inspected | GitHub issues and pull requests (Actions runs: §1a step 3) |

## 1c. Direction (owner, 2026-11-18, supersedes earlier wording)

The target is **`restorsmain/restora`**: the existing repository, transferred. It deploys to the **existing** Antideploy
application `restora-website` (`3c20882d-d927-43d8-8bcf-f8c372bb6419`, `restora-download.antideploy.app`) and keeps the
existing production PostgreSQL. CI runs under the organization, never on the old account's billing. No second
application, no new repository, no deploy of the GitHub-linked app `restora` (`e182c086…`).

| Phase | Step | State | Evidence / next |
|---|---|---|---|
| 1 Ownership | Repository and commits verified | DONE | Local HEAD `315a6a0` (macOS kept out of the release gate) on top of `a725077`; `release/v6-rc7` = `aedc861` on `snehitdesu/restora` |
| 1 | Organization exists | **NO**: `orgs/restorsmain` 404 (re-checked) | **Owner:** create it (runbook §1.1) |
| 1 | Transfer prepared | DONE | Baseline inventory in runbook §1.1a (12 branches, 0 tags, 1 draft release, 6 PRs, 2 collaborators, environments `Preview` and `Production` unprotected, 0 secrets, 0 variables). Post-transfer audit in runbook §1.3 |
| 1 | Secrets, variables, environments, permissions identified | DONE | Runbook §1.3. Environment `Production`: protect it, then add `ANTIDEPLOY_TOKEN` (the account that owns `restora-website`), `ANTIDEPLOY_APPLICATION_ID`, `PRODUCTION_URL`. Signing secrets later (A-10). Workflow token read-only. Organization member `dokkuprashanth7` with write access (this laptop pushes as that user) |
| 1 | Transfer | WAITING | A-01 (organization) → A-04 (owner transfers as `snehitdesu`, the only admin) |
| 2 CI | Workflows in the new repository | Automatic on transfer (`release/v6-rc7` carries them) | Then push the local commits since `aedc861` (approval) |
| 2 | Full CI under `restorsmain` | NOT STARTED | After the transfer and the organization's Actions billing |
| 2 | RC.7 build, provenance, checksums | NOT STARTED | Green CI → version bump → tag (approval) |
| 3 Antideploy | Access to the account that owns `restora-website` | **MISSING** | The local token's account cannot see it (§1b). **Owner:** device login on the right account |
| 3 | Mechanism | Upload-based (from deploy history); re-confirm with the right account | §1b |
| 3 | 5 setting names, database, backup, 33 → 41 rehearsal, guard before migrations | NOT STARTED | Needs the access above; A-09, A-11 |
| 4 Production | Deploy RC.7 to `restora-website` | NOT STARTED | Only after every §7 gate is GO and A-14 |

## 1a. Execution log (final scope, 2026-11-18)

The scope is final: RESTORA V6 only.
- Repository: `snehitdesu/restora` transferred to the `restorsmain` organization.
- Hosting: the existing Antideploy application and its existing production PostgreSQL.
- Desktop: Windows installer and portable.

| Step | State | Evidence |
|---|---|---|
| 0 Verify working tree, branch, remote, history | DONE | Branch `deploy/v6-render`. HEAD `ea999df` → `96f1f54` → `0567613` → `1d5badb` → `4e181ea`. `origin` = `snehitdesu/restora`. Remote has `release/v6-rc6` = `bc194ad` and `main` = `0b83096`; no `release/v6-rc7`, no `v1.0.0-rc.*` tags. Untracked: only the 6 `*.before-*` backups and `rc6/`. `restorsmain`: 404 (orgs and users) |
| 1 Verify release branch and CI changes | DONE (local) | Fix: the DEF-01 guard step ran before `prisma generate`, and vitest's setup needs the client. It now runs after `desktop:build` and still before any packaging. Results: isolated `tsc --strict` clean; `eslint` on every changed file: exit 0; workflow, guard and hosted tests 67/67; all workflows parse. Not run locally: the full typecheck, the full suites and the E2E tests (RAM 2 GB; CI runs them) |
| 2 Push the release branch | **DONE** (A-02 approved 2026-11-18) | `git push origin deploy/v6-render:refs/heads/release/v6-rc7` → `* [new branch]`. `git ls-remote`: `release/v6-rc7` = `aedc861abdaebde835437c1818d190bfc0569a84`. No tag, no force |
| 3 GitHub Actions | **Old account: refused by billing (path abandoned; CI moves to `restorsmain`, §1c)** | Run `44212862874` (ci, push, `aedc861`). **All 8 jobs `failure` within 2–3 s; no step ran.** Annotation on every job: *"The job was not started because recent account payments have failed or your spending limit needs to be increased. Please check the 'Billing & plans' section in your settings."* Same on the RC.6 run `44092711597` (`bc194ad`, 2026-11-17). Nothing to fix in code; there is **no CI evidence yet**. Inspected read-only through the REST API with git's stored credential, which was never printed |
| 4 Transfer to `restorsmain` | BLOCKED | `orgs/restorsmain` 404; needs A-01, then A-04 |
| 5 Antideploy mechanism | **VERIFIED (partly)**; see §1b | Production `restora-website` (`3c20882d…`) is **upload-based**: every recorded deploy (d34ba5b8, 264e7bfe) was an archive from `build-upload.mjs`. It is **not visible** to the account token on this laptop |
| 6 Five production settings | **NOT VERIFIABLE with the local token** | `GET /secrets?applicationId=3c20882d…` → 404 "No such application" |
| 7–13 | NOT STARTED | See §4 and §7 |

## 1b. Antideploy read-only inspection (2026-11-18, approved; GET only, no values read or printed)

| Check | Result |
|---|---|
| Production URL | `https://restora-download.antideploy.app/api/health/ready` → 200 `{"ok":true,"status":"ready","checks":{"database":"up","migrations":"ok"}}`; `/api/health/live` 200. The first attempt failed to connect (curl 000); retries succeeded |
| Local account token | `~/.antideploy/config.json`, unchanged since 2026-11-11 10:23 IST: the same file used for the 2026-11-11 / 11-12 production deploys |
| `GET /applications` (that account) | Only two apps: `restora` (`e182c086…`, `sourceType: github`) and `adprobe-migrate-test` (`322a5c66…`, `sourceType: push`, nothing deployed). **`restora-website` (`3c20882d…`) is not listed** |
| `GET /applications/3c20882d…`, `/deployments`, `/secrets` | **404 `not_found` "No such application."** Production now belongs to an Antideploy account this token cannot reach (moved, or the owner works from another login) |
| `restora` (`e182c086…`) | Linked to GitHub `snehitdesu/restora`, branch `main`, `deployOnPush: false`, `rootDirectory: null`. **0 deployments, 0 variables**; `restora.antideploy.app` answers "Nothing deployed here". It is **not** production. Deploying it would create the second, independent application the scope forbids. Created outside this session |
| Settings changed | None |

## 2. Engineering changes in this release line

| Commit | Change | Evidence |
|---|---|---|
| `1d5badb` | **INF-02:** the hosted `prisma.config.ts` (Antideploy's own migrate step, which runs before the container) now runs the environment guard. On production it also runs a migration gate (`RESTORA_MIGRATION_TARGET` = newest shipped migration; `RESTORA_PRE_MIGRATION_BACKUP` = `<target>:<backup ref>`). A refusal exits 1 before Prisma connects. The hosted scripts ignore `NODE_ENV` and `AHAROS_DESKTOP` for this check. The same gate runs in `hosted-migrate.mjs` | `tests/ops` hosted-prisma-config, hosted-migrate, hosted-package, railway-stage: **51/51**, including the real Prisma CLI against a `.invalid` host |
| `1d5badb` | **PRE-01 (new finding, fixed):** the real-CLI test fixture lacked `src/server/config/database-environment.mjs`. **5 of 13** tests in `hosted-prisma-config.test.ts` failed on `4e181ea`, reproduced at HEAD in a scratch copy. `npm test` (CI `sqlite` job) therefore cannot have been green on that test file since `da97372` (not checked on GitHub) | Scratch run at HEAD: 5 failed / 8 passed; after the fix: 13 + 11 new passed |
| `0567613` | **DEF-01:** `portable.unpackDirName: true` | §3 |
| `96f1f54` | **CI C-1..C-8:** `ci.yml` (release/** branches, `workflow_call`, SHA pins, signing only on `v*` tags, DEF-01 guard, provenance), `release.yml` (tag → full CI → verified **draft** release), `deploy-production.yml` (manual, confirmation, published release, `production` environment, variable-name preflight, rollback target, readiness and smoke), `deploy-staging.yml` (read-only acceptance), `dependabot.yml`, `scripts/ci/build-provenance.mjs`, `deploy/antideploy/deploy.mjs` | `tests/ops/release-workflows.test.ts` **22/22**. A mutation (a push trigger added to the production deploy) fails it. All 5 YAML files parse. **No workflow has run on GitHub yet** |

Also run: `tests/ops` + `tests/desktop` in full, **310 passed, 1 skipped, 0 failed** (31 files).

Not run in this session: the full typecheck, the full suites (SQLite, PostgreSQL), browser E2E, desktop E2E and
`desktop:verify`. Free RAM was 1.06 to 4.06 GB, against the 4 GB floor. The changed TypeScript files pass an isolated
`tsc --strict`. CI runs everything once the branch is pushed (A-02).

## 3. DEF-01: portable extraction-folder collision

**Mechanism** (from electron-builder 26.15.3 source):
- `NsisTarget.js` defines `UNPACK_DIR_NAME` for a string or a falsy `unpackDirName`. Falsy means the build's fixed KSUID.
- `portable.nsi` uses `$TEMP\${UNPACK_DIR_NAME}` when that is defined, otherwise `$PLUGINSDIR\app`, which is unique per
  launcher process. It runs `RMDir /r $INSTDIR` before extracting and again after the app exits.
- RESTORA takes a single-instance lock (`main.ts`), so a second launch exits at once and its launcher deletes the
  shared folder.

**Safety constraint met:** a user-run RC.6 portable instance was running during this work:
- launcher PID 19936;
- 5 processes in `%TEMP%\3MF9xE2YXgJqGlkJsEEBmKGFi23`.

Launching the RC.6 exe would have deleted that instance's files, so the RC.6 exe was **not launched**. Instead, two
portable wrappers were built from the RC.6 `dist-desktop/win-unpacked` (`--prepackaged`, output in the job scratch
folder; the RC.6 artifacts are unchanged):
- **repro:** a fixed, unique `unpackDirName`, the same behaviour as RC.6 in an isolated folder;
- **fix:** `unpackDirName: true`.

Each was run with a scratch `AHAROS_DATA_DIR`. The script launches A, waits for a stable extraction, then launches B
with the same data folder, checks A, and closes A with WM_CLOSE.

| Run | A's folder before B | A's folder after B | `(app)\finance\page.js` after B | A alive after B | Folder after A closes |
|---|---|---|---|---|---|
| **repro** (RC.6 behaviour) | 3,095 files | **7 files** | **deleted** | yes | removed |
| **fix** (`unpackDirName: true`) | 3,095 files (`%TEMP%\nsyF4BD.tmp\app`) | **3,095 files** | present | yes | removed (only A's own folder) |

During both runs the user's RC.6 instance was untouched: still 3,095 files, launcher 19936 still running.
Scratch evidence: job tmp `def01/result-repro.json`, `result-fix.json`, `concurrency.ps1`.

**Corroboration from a second session** (session c3de8a, `C:\RESTORA-RC7-WORK\evidence`). It used the same
`--prepackaged` method, a seeded synthetic database, a server-level health check and 40 never-loaded API route probes.
- Read back here:
  - RC.6 config, run `A-same-030121`: after the second launch, instance 1 had `files=1` and `/api/health/ready` 500;
    the route probes returned 500.
  - Fix, run `B-same-030831`: 3,022 → 3,022 files, health 200, 0 route failures, 0 `MODULE_NOT_FOUND`, its own folder
    removed, the live RC.6 folder unchanged.
- Reported by that session, not re-read here (the log is UTF-16):
  - 38 `MODULE_NOT_FOUND`;
  - the automatic **backup also failed** under DEF-01 ("DB tool exited", ICU data missing). DEF-01 breaks backups as
    well as routes.
- Pitfall it found: a CLI override `-c.portable.unpackDirName=true` arrives as the STRING `"true"` and gives a shared
  folder named `true`. The fix must stay in `electron-builder.yml` as a YAML boolean; the guard test checks that.

**Status: FIXED and verified on a scratch rebuild of the RC.6 bytes.**
- Not yet run: the RC.7 portable built by CI (§6).
- Not yet run: the "different data folder" variant, and repeat runs (that session stopped below 4 GB RAM).

## 4. Phase status

| Phase | Status | Evidence / blocker |
|---|---|---|
| A Audit | DONE for local state | §1. GitHub issues, PRs and runs not audited (no credential) |
| B DEF-01 | **FIXED** (config `0567613` + guard test); verified on a scratch rebuild | §3. Re-run on the RC.7 portable in §6 | §3 |
| C Antideploy migration safety | **DONE in code**; production variables NOT SET | `1d5badb`; A-11 (runbook §2) |
| D CI/CD | **DONE in code**; never run on GitHub | `96f1f54`; needs A-02 (push) and the owner's environment setup |
| E Database 33 → 41 | Synthetic rehearsal in CI (`ci.yml` postgres). Production-copy rehearsal **NOT RUN** | A-09; no `pg_dump` on this laptop; PostgreSQL binaries only in the protected RestoraTestVM (forbidden) |
| F GitHub ownership | **BLOCKED**: `restorsmain` does not exist (404 on 2026-11-18) | Owner creates it (runbook §1.1); A-04 transfer |
| G RC.7 build | NOT STARTED | A-02 push, then a tag via `release.yml`; signing A-10 |
| G Desktop qualification | NOT STARTED | Clean Windows VM (A-08); the host has live RC.1 data and a running RC.6 |
| H Staging | NOT STARTED | Railway GitHub App (A-06); staging deploy of RC.7 (A-12) |
| I Readiness | **NO-GO** | §7 |
| J Production | NOT STARTED | A-14 after every §7 row is GO |
| K Operations | Runbook drafted (runbook §6; audit docs 15 and 16) | Monitoring provider: owner choice (T-18) |

## 5. Tasks

| ID | Task | Owner | Status |
|---|---|---|---|
| T-01 | Create `restorsmain` (organization, 2 owners, required 2FA, contact `restoramain@gmail.com`) | Owner | BLOCKED: not created |
| T-02 | Push `deploy/v6-render` to `release/v6-rc7` | Claude after A-02 | APPROVAL REQUIRED |
| T-03 | Commit or retire the untracked RC.6 docs and `*.before-*` backups | Owner decision | OPEN (preserved untouched) |
| T-04/05 | DEF-01 reproduction and fix | Claude | **DONE** (§3); RC.7 re-check in T-15 |
| T-06 | Set the 5 production variables (runbook §2) | Owner, A-11 | APPROVAL REQUIRED |
| T-07 | Guard inside the platform migrate step | Claude | **DONE** `1d5badb` |
| T-08 | Verified production backup | Owner (provider) | BLOCKED |
| T-09 | Restored-copy 33 → 41 rehearsal | Claude, A-09 | APPROVAL REQUIRED |
| T-10 | CI C-1..C-8 | Claude | **DONE in code** `96f1f54`; first run after A-02 |
| T-11 | Repository transfer | Owner, A-04 | BLOCKED (T-01) |
| T-12 | Update remotes in the 3 checkouts | Claude, A-05 | BLOCKED (T-11) |
| T-13 | GitHub environments, rulesets, Actions settings, Railway app | Owner, A-06 | BLOCKED (T-11) |
| T-14 | RC.7 tag build in CI (draft release + provenance) | Claude, A-02/A-13 | NOT STARTED |
| T-15 | Clean-VM packaged qualification (§6) | Owner VM + Claude, A-08 | BLOCKED (VM) |
| T-16 | Code signing: choose a CA and cloud-signing service, then purchase | Owner, A-10 | OPEN: research in runbook §5 |
| T-17 | Staging on RC.7 + acceptance workflow | Claude, A-12 | NOT STARTED |
| T-18 | Monitoring and alerting provider | Owner | NOT STARTED |
| T-19 | Production deploy | Owner, A-14 | NOT STARTED |
| T-20 | Keep `4680864` out of the release | Claude | DONE (not on this branch) |
| T-21 | Full local qualification of this branch (typecheck, SQLite, PostgreSQL, browser, desktop) | Claude | DEFERRED: RAM; CI covers it after A-02 |

## 6. Desktop qualification (RC.7, clean Windows VM): none run yet

Each check: fresh install; Owner setup; sign-in and session persistence; POS; KDS; backup and restore; app restart;
Windows restart; upgrade from an isolated RC.5 install; uninstall (data kept); portable concurrent launches (the §3
script against the RC.7 portable).

## 7. Production readiness (every GO needs evidence)

| Gate | State | Evidence / missing |
|---|---|---|
| Repository owned by `restorsmain` | NO-GO | T-01, T-11 |
| Verified source commit and tag | NO-GO | T-14 |
| Green CI on that commit | NO-GO | Never run |
| Reproducible artifacts with provenance | NO-GO | T-14 |
| DEF-01 resolved | GO (scratch rebuild) / re-check on RC.7 | §3; RC.7 portable not yet tested |
| Antideploy migration guard fixed | GO (code) | `1d5badb`, 51/51. Not yet deployed |
| Production variables set | NO-GO | T-06 |
| Production backup verified | NO-GO | T-08 |
| 33 → 41 rehearsal on a restored copy | NO-GO | T-09 |
| Rollback / forward-fix documented | GO (doc) | Audit doc 16; runbook §3.5. Owner sign-off pending |
| Windows upgrade qualification | NO-GO | T-15 |
| Code signing status documented | GO (doc) | Runbook §5. Builds are **unsigned** (DEF-02) |
| Monitoring and alerting | NO-GO | T-18 |
| Staging acceptance | NO-GO | T-17 |
| Production environment protected | NO-GO | The workflow is ready; the GitHub environment exists only after T-13 |

**Verdict: NOT READY for production.**

## 8. Approvals still required (none granted for these in this session)

| ID | Action |
|---|---|
| A-01 | Owner creates the `restorsmain` organization (account type and plan) |
| A-02 | Push `deploy/v6-render` → `release/v6-rc7`; later the `v1.0.0-rc.7` tag |
| A-04 | Repository transfer `snehitdesu/restora` → `restorsmain/restora` |
| A-05 | Change the remote URLs in the 3 local checkouts |
| A-06 | Install the Railway GitHub App on the new owner; reconnect staging |
| A-08 | Clean-VM installer, upgrade and portable qualification |
| A-09 | Production backup and restore into a scratch database for the rehearsal |
| A-10 | Code-signing purchase and key custody |
| A-11 | Set the production variables on Antideploy |
| A-12 | Staging deploy of RC.7 |
| A-13 | Publish the RC.7 draft release (and any bucket upload for `/download`) |
| A-14 | Production deploy and migrations |
