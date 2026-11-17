# 06 — CI/CD migration and release automation

Source: `.github/workflows/ci.yml` at `4e181ea` (the only workflow).

## 1. Current state

| Item | Finding |
|---|---|
| Triggers | `push` to `main`, every `pull_request`, `workflow_dispatch` (scope `full` / `qualification`). **Release and feature branch pushes run nothing**, so RC.6 has no CI run (OI-02) |
| Permissions | `contents: read` (good, least privilege) |
| Jobs | `sqlite` (migrate, drift, typecheck, lint, tests, build); `postgres` 16 + 17 (migrate deploy, drift, suites, synthetic upgrade rehearsal, encrypted backup drill); `web-e2e` (SQLite browser + investor + acceptance); `web-e2e-postgres`; `desktop` (Windows build, E2E, `desktop:verify`, NSIS + portable from the verified folder, SHA256SUMS); `desktop-macos` (arm64 + x64) |
| Repository references | None hard-coded in the workflow. It works unchanged after a transfer |
| Secrets used | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`. Exported only when non-empty; otherwise the build is unsigned. Whether they are set: **UNVERIFIED** |
| Artifacts | Windows/macOS packages kept **14 days**; PostgreSQL evidence 30 days. No GitHub Release, so artifacts expire |
| Deployment | **None** in CI. Staging: manual `railway up`. Production: manual Antideploy archive upload |
| Environments, approval gates | **None** |
| Action pinning | By major tag (`@v4`), not by commit SHA |
| Hash generation | Yes, `SHA256SUMS.txt` in the `desktop` job |

## 2. Gaps and proposals (proposed files only; nothing created)

| # | Gap | Proposal |
|---|---|---|
| C-1 | No CI on the release branch | Add `push: branches: [main, "release/**"]` and `tags: ["v*"]` |
| C-2 | Artifacts expire | New `release.yml` on `v*` tags: needs the `ci` jobs to pass, then creates a **draft** GitHub Release with the Setup, Portable and SHA256SUMS attached. A person publishes it |
| C-3 | No environments | Create GitHub environments `staging` and `production` on `restorsmain/restora`. `production` gets required reviewers (two owners) and is limited to `v*` tags |
| C-4 | Manual deploys | `deploy-staging.yml` (environment `staging`): Railway deploy by `RAILWAY_TOKEN` (project-scoped staging token), then `deploy/railway/smoke.mjs`. `deploy-production.yml` (environment `production`, manual dispatch, tag input): runs `build-upload.mjs --ref <tag>` and uploads to Antideploy with `ANTIDEPLOY_TOKEN`. **Only after** the restored-copy rehearsal (09) |
| C-5 | Signing | `WIN_CSC_*` as **environment** secrets of `production` (not repository secrets), so PR builds can never sign |
| C-6 | Supply chain | Pin third-party actions to SHAs; add Dependabot for `github-actions` |
| C-7 | Reproducibility | The release job records `git rev-parse HEAD`, the Node and npm versions, and the lockfile hash in the release notes |
| C-8 | DEF-01 guard | A CI step fails the build when `electron-builder.yml` lacks `portable.unpackDirName: true` (after the fix) |

## 3. Secrets to create under the new owner (names only; values are never handled by this process)

| Secret | Scope | Owner action |
|---|---|---|
| `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | env `production` | After the certificate is bought (A-10) |
| `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD` | env `production` | Only if macOS ships |
| `RAILWAY_TOKEN` | env `staging` | Railway project token, staging only |
| `ANTIDEPLOY_TOKEN` | env `production` | Account token. It cannot delete apps or read secrets (2026-11-11 notes) |

## 4. Rollback of CI changes

Every workflow change is a normal PR and is reverted by PR. Deleting an environment or secret is never done by
automation.
