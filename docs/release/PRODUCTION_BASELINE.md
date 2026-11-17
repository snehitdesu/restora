# RESTORA production baseline (Phase 0)

Recorded 2026-11-16 before any change in this session. Facts were read from the repository. Anything not
re-verified in this session is labelled *historical* with its source.

## 1. Repository

| Item | Value |
|---|---|
| Path actually used | `C:\Users\ADMIN\Documents\restora-next` (the brief names `C:\Users\cheta\Documents\restora-worktrees\mega-engineering`; that path is not this machine's checkout. The session worked only in the checkout it was started in) |
| Branch | `engineering/mega` |
| HEAD | `0e847bc678e45b838bf434d8f9c5ede59c6bd91c` ("Merge pull request #5 … feat/cyclic-customer-tokens") |
| Other worktrees | `…/scratchpad/deploy-wt` at `dce09db` (detached, another session's deploy build). Not touched |
| Version | `package.json` `1.0.0-rc.6` |
| Migrations at baseline | SQLite `prisma/migrations`: 50; PostgreSQL `prisma/postgres/migrations`: 40; newest both `20261115100000_cyclic_tokens` |
| Hosted tooling on this branch | Present: `Dockerfile`, `scripts/hosted-migrate.mjs`, `deploy/antideploy`, `deploy/railway` (the 2026-11-14 manifest's "absent" is out of date) |

### Uncommitted work at baseline (preserved; nothing staged)

- **42 modified tracked files**: AUTH-03..08 in `src/` (login, password, router, middleware, rate-limit store, env,
  respond, account/reauth/PIN/device/link), their tests, `.env.example`, `deploy/antideploy/README.md`, and 15 docs.
- **17 untracked files**: `src/server/api/originPolicy.ts`; 8 test files (`tests/api/origin-policy`,
  `rate-limit-store-unavailable`, `tests/auth/auth-secret-rotation`, `password-hashing`, `password-rollback-compat`,
  `session-credential-security`, `sign-in-hardening`, `fixtures/password-rc6.ts`); 5 docs; `.local-safety-backup/`
  (3 files, an earlier session's safety copies; not touched).

## 2. Machine constraints

| Resource | Value | Consequence |
|---|---|---|
| RAM | 0.79 GB free of 7.69 GB | Full `tsc` (≥ 3 GB), `next build`, `desktop:dist`, browser E2E: **cannot run here** |
| PostgreSQL / Docker | Not installed | PostgreSQL qualification cannot run here without installing software (not authorized) |
| Real RESTORA install | `%APPDATA%\Aharos` | Never touched. No desktop install / upgrade tests on this PC |

## 3. Existing evidence (historical, re-run where stated in `docs/qa/FINAL_REGRESSION_REPORT.md`)

| Evidence | Source | Notes |
|---|---|---|
| Full SQLite regression 3,790 passed / 0 failed / 13 skipped, 321 files | `AUTHENTICATION_FINAL_SIGNOFF_2026-11-16.md` §3 | Working tree before this session |
| CI pipeline | `.github/workflows/ci.yml` | SQLite job (migrate, drift, `tsc`, lint, tests, `next build`); **PostgreSQL 16 job** (`db:pg:deploy`, drift, `tsc`, lint, security subset, full suite); web E2E in Chromium on SQLite and PostgreSQL 16; Windows and macOS desktop build + packaged E2E + `desktop:verify`. Runs on pull requests and manual dispatch. **The AUTH-03..08 working tree has never been through CI** |
| Railway staging | `docs/deployment/RESTORA_RAILWAY_STAGING_HANDOVER.md`, commit `dce09db` | Deployed from `feat/password-recovery`, 17/17 smoke. Predates AUTH-03..08 |
| Antideploy production | `docs/handover/final-deployment-manifest-2026-11-14.md` | `restora-website`, deployment `264e7bfe` (2026-11-12), 33 PostgreSQL migrations, DB with 0 business rows. Predates AUTH-03..08 and the 7 later migrations. Not re-verified in this session (no read of hosting APIs) |
| Desktop packages | `build/desktop`, `dist-desktop` | Dated 2026-11-01, stale: they predate AUTH-05 and later work |

## 4. Known issues at baseline

| ID | Issue | Class | Source |
|---|---|---|---|
| D1 | Antideploy needs `RATE_LIMIT_STORE=database` or the AUTH-03 build refuses to start | Deployment config | Sign-off §4 |
| D2 | `TRUSTED_PROXY_HOPS` on Antideploy unverified | Security config | Sign-off §2.3 |
| D3 | Desktop 421 Host layer depends on edge-runtime env access in the packaged build | Desktop security, unverified | Sign-off §2.2 |
| D4 | **AUTH-06 rollback lockout** | Release blocker | Sign-off §4; resolved in this session, see `AUTH06_ROLLBACK_COMPATIBILITY.md` |
| — | No independent penetration test | Security | V6 matrix SEC-05 |
| — | Provider-level hosted backup/PITR restore never rehearsed | DR | V6 matrix BDR-01 |
| — | Installer unsigned (no certificate); no auto-updater | Desktop release | `electron-builder.yml` |
| — | Printers / KDS hardware never qualified on devices | Hardware | V6 matrix HW-01 |
| — | Full offline two-way Cloud Sync **not built**; one-way online-order mirror built but disabled on desktop | Architecture scope | `docs/cloud-sync-status.md` |

## 5. Missing infrastructure / access

Disposable PostgreSQL 16 (or CI run), Antideploy proxy-chain evidence, a Windows qualification machine (≥ 8 GB free),
hosted backup storage + schedule, a code-signing certificate (if signing is required), and approval to push / open a
PR / deploy.

## 6. Test commands and their cost

| Command | Cost | Runnable here |
|---|---|---|
| `node scripts/ensure-sqlite-client.mjs && npx vitest run tests/<group>/` | 0.3–0.6 GB, 1–10 min per group | Yes, one group at a time |
| `npm run test:pg` (needs `TEST_DATABASE_URL`) | as above + PostgreSQL | No (no PostgreSQL) |
| `npx tsc --noEmit -p .` | ≥ 3 GB | No |
| `npx eslint <files>` | ~0.5 GB for a file list | Yes, changed files |
| `npm run build` / `npm run e2e*` | ≥ 3–4 GB | No |
| `npm run desktop:dist` / `desktop:e2e` | ≥ 4 GB, Windows | No (and never on this PC's real install) |
