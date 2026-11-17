# 01 — Release baseline

Audit date: 2026-11-18. Read-only on the RC.6 worktree `C:\Users\cheta\Documents\restora-v6-render`.

## 1. Answers

| # | Question | Answer | Evidence |
|---|---|---|---|
| 1 | Which commit produced RC.6? | **`4e181ea4dfce31faec2f93741d9db567caa208a9`** on `deploy/v6-render` (inferred, strong) | `build/desktop/app/main.js` contains the fix string introduced by `4e181ea`. Builder ran at 22:43:21, two minutes after that commit (RC.6 report §5.3) |
| 2 | Does the portable match that source? | **Consistent, not proven.** No build manifest ties bytes to a tree | as above |
| 3 | Does the installer match? | Same as 2 | as above |
| 4 | Are the artifacts stale? | Not against `4e181ea`. But `main.js` was compiled at **22:17:01**, 24 minutes **before** the commit (22:41:00), from an uncommitted tree. Any difference between that tree and `4e181ea` is unknown | RC.6 report §5.3 |
| 5 | Changes after the packaged commit? | None on `deploy/v6-render`. **`4e181ea` is not on GitHub**: `origin/release/v6-rc6` is `bc194ad`, its parent | `git ls-remote` |
| 6 | Unfinished changes? | RC.6 worktree: untracked `docs/release-qualification/rc6/` and six `*.before-*-fix` copies (OBS-02). This worktree: `@electron/fuses` in `package.json` / lock (owner unknown, preserved) | `git status` |
| 7 | Is the branch suitable for release preparation? | **Not as is.** The build commit is unpushed, and no tag, release record or SHA256SUMS exists | — |
| 8 | Release-branch strategy | §4 | — |

## 2. Release manifest (RC.6 as built)

| Field | Value |
|---|---|
| Product | RESTORA (`productName`); executable `Aharos.exe`; appId `com.aharos.desktop` |
| Version | `1.0.0-rc.6` (`package.json`; PE FileVersion) |
| Source commit | `4e181ea4dfce31faec2f93741d9db567caa208a9` (inferred; see §1) |
| Branch | `deploy/v6-render` (local); nearest pushed: `release/v6-rc6` @ `bc194ad` |
| Build host | This laptop (Windows 11 Home 10.0.26220 x64). Not CI, so not reproducible as is |
| Build timestamp | electron-builder 2026-11-17 22:43:21 IST; Setup 22:44:44; Portable 22:44:56 |
| Installer | `RESTORA-Setup-1.0.0-rc.6.exe`, 138,720,983 bytes, SHA-256 `3af9873a8081fb741672d17f7fc59224e428876ef73a7dd54a770cc26bc81122` (**re-hashed by this audit: match**) |
| Portable | `RESTORA-Portable-1.0.0-rc.6.exe`, 138,508,388 bytes, SHA-256 `ec805b9150ed5a2c67d373ed82dede61f5f588c1a8c09e612a5abf7a17005c88` (**re-hashed: match**) |
| Signing | **NotSigned** (both) |
| Runtime | Electron 44.5.1; Next.js 15.5.28 standalone server; Prisma + SQLite |
| Database migration version | Desktop SQLite: 51 migrations, newest `20261116100000_auth06_password_scheme_marker`. Hosted PostgreSQL: 41, same newest |
| Architecture | Windows x64 only (NSIS + portable). macOS DMGs come from CI only |
| Update mechanism | None (`publish: null`); upgrade by running a newer installer |
| Release notes | **None exist.** Proposed location: `docs/desktop-release-rc6.md` (OI-11) |

## 3. Lines of work that must be reconciled

| Line | Head | Notes |
|---|---|---|
| `deploy/v6-render` (RC.6) | `4e181ea` | Contains `main`, phase 2 and PR #5 |
| `main` | `0b83096` | Ancestor of `4e181ea` |
| local `feat/password-recovery` | `4680864` | One local commit (OBS-V6-02/03, 2026-11-18). It **duplicates** fixes already on the RC.6 line (`82895cf` names materials and vendors; `tests/ui/reconciliation-filter.test.tsx`). Do not merge it into the release. Keep it only as a reference |
| hosted production | `872fefe` (2026-11-12 record) | 33 PostgreSQL migrations applied; RC.6 needs 41 |
| Railway staging | `561f2f6` (2026-11-14) | Older than RC.6 |

## 4. Recommended branch strategy

1. Push `4e181ea` to `release/v6-rc6` (fast-forward from `bc194ad`, no force). **Needs approval A-02.**
2. Treat `release/v6` as the only release branch from then on. Fixes land on it by pull request with CI, and are
   merged back to `main`.
3. Tag every build that leaves the machine: annotated `v1.0.0-rc.6` on `4e181ea` now, then `v1.0.0-rc.7`, and so on.
   Tags are what the manifest cites.
4. Build release artifacts **only in CI** (the `desktop` job) from a tagged commit. Local builds are for testing.
   That makes Q2–Q4 provable: the CI log ties commit, artifact and SHA-256 together.
5. RC.6 as built is **not** a production candidate. It is unsigned, DEF-01 is open, and it was built from an
   uncommitted tree. The next candidate, RC.7, carries the DEF-01 fix and is built by CI.
