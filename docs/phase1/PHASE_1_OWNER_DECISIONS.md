# Phase 1 owner decisions

Updated 2026-11-16 (session 4). No owner decision has been recorded yet. Nothing below has been assumed or acted on.
A request for approval is not approval.

| # | Decision | Why needed | Recommendation | Required owner action | Status |
|---|---|---|---|---|---|
| 1 | Commit, push, PR (no merge) | B-01: tsc / build / PG16 / PG17 / E2E / packaged desktop can run only in CI | Three commits on a **new branch `phase1/qualification`** created from `0e847bc`. Push it, then open a PR with **base `feat/password-recovery`** (details below) | Open the PR in the browser and send its number | **APPROVED and executed** for commits and push (`304eeb3`, `8e2abf0`, `75a07a0`; remote verified). PR #6 opened (session 7); its CI run started no job (B-10) |
| 2 | Antideploy `RATE_LIMIT_STORE`, `PUBLIC_BASE_URL`, `TRUSTED_PROXY_HOPS` | B-02/B-03: hosted start-up refuses without a store; cookies, CSRF and rate limits depend on URL and hop count | `RATE_LIMIT_STORE=database`. The URL and hop count must come from you or the provider. They are not guessed | Supply the public URL and proxy-chain evidence (or approve the staging header diagnostic), and permission to read/set the env | **PENDING** |
| 3 | Hosted backup | B-04: no hosted backup exists | Daily `pg_dump` + verified restore. The storage target sits outside the hosting provider. The encryption key is held by the Owner, not the app. Retention 7 daily / 4 weekly / 3 monthly. Proposed RPO 24 h, RTO 4 h (to be measured) | Choose storage, key holder, retention, frequency and restore owner; supply the provider's backup/PITR capability | **PENDING** |
| 4 | Monitoring + alert destination | B-07 | An uptime probe on `/api/health/ready` (1–5 min interval) plus `ALERT_WEBHOOK_URL` to a channel you watch. A free-tier probe is enough for Phase 1 | Choose the service (no paid plan without approval) and the alert destination | **PENDING** |
| 5 | Staging deployment + S1–S24 | B-06 | Deploy only the CI-green commit to Railway staging, with synthetic data | Approve after Decision 1 is green | **PENDING** (after 1) |
| 6 | Zod GHSA-mrhx-c7xc-m3w5 | B-09 | **Option A**: accept for rc.6 with the verified mitigation and a deadline for the Zod 4 change (waiver draft below). Option B: the Zod 4 upgrade as its own change with full CI | Choose A or B. Under A, sign the waiver | **PENDING** |
| 7 | Isolated Windows machine for W1–W14 | B-05 | A VM or spare PC; never the dev PC (real data in `%APPDATA%\Aharos`) | Provide the machine | **PENDING** |
| 8 | Restored DB copy for the 8-migration rehearsal | B-08 | A restored copy of the Antideploy production DB (0 business rows per the 2026-11-14 manifest) on a disposable PG17 | Authorize the copy (needs Decision 3) | **PENDING** |
| 9 | Retention location for the rc.5 installer | P1-28 | Copy `RESTORA-Setup-1.0.0-rc.5.exe` + Portable (SHA-256 in master §7) to a private release asset or an offline drive, and record the location here | Approve a location | **PENDING** |
| 11 | 4th commit on `phase1/qualification`: `scripts/ops/pg-upgrade-rehearsal.mjs` + `ci.yml` rehearsal/backup-drill steps + Phase 1 doc updates | Gives PG16/PG17 synthetic evidence for B-08 and B-04 in the same CI run | Approve the commit and a normal push (the open PR picks it up) | Approve | **PENDING** |
| 10 | Incident contacts | P1-27 | Fill `docs/incident-response.md` §0 and approve its escalation sequence | Supply names / channels | **PENDING** |
| 12 | Obsolete Vercel integration | P1-30 / E-08 | Follow master §10.1 in order: confirm in the Vercel dashboard what the project builds, then disconnect the Git integration, then (later, separate change) remove `vercel.json` and the `VERCEL=1` code paths | Approve each step; Claude deletes nothing | **PENDING** |
| 13 | Are the macOS jobs mandatory for Phase 1? | P1-31 | Not mandatory: the release scope is the Windows desktop edition, and no Phase 1 criterion names macOS. Keep the jobs in the workflow (they still run on `main` and PRs); qualify Phase 1 with `scope=qualification` | Confirm or overrule | **PENDING** |
| 14 | Test-only fixes in the 4th commit | F-6.1 and F-7.1 (both fixed in WT, session 9), and F-10.1 `tests/db/guest-checkout-concurrency.test.ts` (one clock reading for the four phone numbers; session 10, master §10.7). The 4th commit is therefore **9 files** | Add `tests/domain/windows-printing.test.ts` (counter suffix) and `tests/domain/coders-cafe-seed.test.ts` (`settleAfterCommit()` + second seed without draft recipes) to the 4th commit. No assertion or timeout changed; full domain group 1,327/0 failed | Approve the inclusion | **PENDING** |
| 15 | Unblock CI (B-10) | Every CI criterion | Owner reads the run annotation and fixes the account-side cause. Optionally allow Claude read-only GitHub access (Chrome extension or an allow rule) so it can read logs itself | Owner action | **PENDING** |

## Decision 1: proposed commits and PR base

**Why a new branch and base `feat/password-recovery`** (verified read-only on 2026-11-16 with `git ls-remote` and a
fetch of `refs/pull/*/merge`):

- Every open PR targets `main` (`a80caa9`).
- PR #4 head = `feat/password-recovery` = `0e847bc` = local HEAD. The 60 commits that local `engineering/mega` has
  over `origin/engineering/mega` are already pushed and under review there.
- PR #3 head = `origin/engineering/mega` (`77d15f1`). Pushing local `engineering/mega` would add those 60 commits plus
  the new ones to PR #3. That PR is not to be merged, so this would duplicate PR #4.
- A new branch with base `feat/password-recovery` gives the smallest correct diff: only this work (3 commits). `ci.yml`
  runs on every `pull_request`, so all jobs run. Later, PR #4 can absorb it if it is merged into
  `feat/password-recovery`.
- Alternative: base `main`, which runs the same CI but makes a 257-commit review diff that duplicates PR #4.

| # | Message | Files |
|---|---|---|
| 1 | `feat(auth): AUTH-03..08 hardening, AUTH-06 marker migration and downgrade guard, keyed rate-limit keys` | modified `src/**` (21 files), `.env.example`, `tests/**` (10 modified); new `src/server/api/originPolicy.ts`, both `20261116100000_auth06_password_scheme_marker/migration.sql`, 9 new test files + `tests/auth/fixtures/password-rc6.ts` |
| 2 | `ci: PostgreSQL 17 matrix; Windows NSIS + portable with SHA-256; packaged Host/cookie checks; browser cookie asserts` | `.github/workflows/ci.yml`, `desktop/scripts/verify-package.ts`, `e2e/login.spec.ts`, `deploy/antideploy/README.md` |
| 3 | `docs: technical and Phase 1 qualification package` | modified `docs/**` (15 files incl. `docs/incident-response.md`) + 30 new docs (`docs/architecture`, `database`, `deployment/*`, `handover`, `operations`, `phase1`, `qa`, `release`, `security/*`, `v6/BETTER_AUTH_INTEGRATION_AUDIT_2026-11-16.md`) |

- **Excluded:** `.local-safety-backup/`. It is not git-ignored, so it is staged by path list only; `git add .` is never used.
- **Secret scan:** done on 2026-11-16 over all changed and new files. Only synthetic test fixtures were found (for example
  `pw-must-not-leak@db.internal`) plus already-tracked public hostnames. No live keys, tokens or connection strings.
- **Risks:**
  - The PR runs CI only; nothing is deployed.
  - The T1 HMAC rate-limit keys reset the counters once when deployed.
  - The `web-e2e`, `desktop` and `postgres` jobs have never run on this tree, so failures are possible and will be fixed and
    re-run.

## Decision 6: Zod waiver draft (Option A). Not in effect until signed

| Field | Value |
|---|---|
| Vulnerability | GHSA-mrhx-c7xc-m3w5, "Zod can exhaust memory while validating oversized constrained collections" |
| Severity | High (npm advisory) |
| Installed / affected / fixed | `zod` 3.25.76, a direct dependency / `<4.6.6` / 4.6.7 (semver-major) |
| Exposure analysis | All 6 server request-body readers cap the size (16 KB–1 MB) and run `assertJsonBounds` (arrays ≤ 2,000, depth ≤ 32, nodes ≤ 50,000) before any Zod parse. Webhook payloads reach Zod only after the tenant HMAC check, and again behind `assertJsonBounds`. Re-audited 2026-11-16 (master §6 #4) |
| Mitigations | `src/server/api/jsonBounds.ts`; size caps in `router.ts`, `guestRouter.ts`, `authBody.ts`, `auth/login`, `desktop/print-agent`, the webhook route; tests `json-bounds`, `print-agent-route`, `route-perimeter` |
| Residual risk | Low. It needs a Zod path that the bounds do not cover (none known) or a large provider *response* (TLS-authenticated provider) |
| Remediation plan | Zod 4.6.6+ as its own change. Breaking: 13 `.errors`, 4 single-argument `z.record`, changed default messages. Also review 156 `.default()` uses. Then full CI and a clean `npm audit`. Importing `zod/v3` from zod 4 is **not** a remediation: the v3 code is unpatched (zod#6653). Keep `assertJsonBounds` after the upgrade, because 4.6.6 does not cap unbounded arrays (master §8) |
| Owner approval / date | **Not given** |
| Review / expiry date | Proposed: before rc.7 or 2027-01-31, whichever comes first |

If signed, B-09 becomes **WAIVED**, never PASS.
