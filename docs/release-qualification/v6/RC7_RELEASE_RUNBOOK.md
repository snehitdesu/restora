# RESTORA V6 RC.7: release runbook

Written 2026-11-18. It covers the owner actions and the exact steps that remain. Every step marked **APPROVAL** needs
the owner's explicit go-ahead at that moment; approval of one step does not carry over to the next.
The release tracker is `RESTORA_V6_RELEASE_MASTER_TRACKER.md`, in the same folder.

## 0. Prerequisites found on 2026-11-18 (owner actions, before anything else)

1. **CI runs under `restorsmain`, not the old account.**
   - Actions minutes are billed to the repository owner. The `snehitdesu` account refuses every job ("recent account
     payments have failed..."; runs `44212862874` and `44092711597`). That path is abandoned.
   - After the transfer, CI is billed to the `restorsmain` organization's plan.
   - A Free organization includes a monthly allowance of private-repository minutes (check the current figure on
     GitHub's billing page). With no payment method and a $0 spending limit, jobs stop when it runs out.
   - CI is now sized for that: the macOS jobs run only on a manual `scope=full` run, never on a push or a tag. The
     Windows release gate is the SQLite, PostgreSQL 16/17, web E2E (SQLite and PostgreSQL) and Windows desktop jobs.
   - If the allowance is not enough, the organization needs a paid plan or a spending limit. That is a billing
     decision for the owner.
2. **Antideploy account for production.** `restora-website` (`3c20882d-d927-43d8-8bcf-f8c372bb6419`, serving
   `restora-download.antideploy.app`) is not visible to the account token on this laptop (404 "No such application").
   - Sign in to the Antideploy dashboard and find which account owns `restora-website`.
   - Give Claude read access to that account with Antideploy's device login (`POST /api/v1/device/code`). You approve
     it in the browser on the right account. The token goes to `~/.antideploy/config.json` and is never shown.
   - Do not deploy the GitHub-linked app `restora` (`e182c086…`, `snehitdesu/restora@main`, never deployed). It would
     be a second, independent deployment. Delete it in the dashboard if it is not needed (account tokens cannot
     delete apps).
   - Production is **upload-based**: nothing at Antideploy points at the GitHub repository, so the transfer needs no
     provider reconnection. Only the GitHub `production` environment needs `ANTIDEPLOY_TOKEN` (for the account that
     owns `restora-website`), `ANTIDEPLOY_APPLICATION_ID` = `3c20882d-…` and `PRODUCTION_URL` =
     `https://restora-download.antideploy.app`.

## 1. GitHub organization `restorsmain` (Phase F)

Status on 2026-11-18: `GET https://api.github.com/orgs/restorsmain` and `/users/restorsmain` both return **404**. The
name is not taken by a public account or organization. The current repository, `snehitdesu/restora`, is private.

### 1.1 Owner creates the organization (Claude cannot do this)

1. Sign in to GitHub as `snehitdesu`. Open <https://github.com/account/organizations/new>.
2. Choose the **Free** plan, unless you decide otherwise. Billing is your decision.
3. Fill in the form:
   - **Organization name:** `restorsmain`. This is the URL slug. It is not the email address.
   - **Contact email:** `restoramain@gmail.com`.
   - **Belongs to:** choose "My personal account" or a business, whichever applies.
4. After creation, go to Settings → Authentication security and turn on **Require two-factor authentication for
   everyone**. Every member without 2FA is removed, so enable 2FA on both owner accounts first.
5. Add a **second owner**: People → Invite member → role **Owner**. One owner is a single point of failure for the
   repository, the secrets and the production approvals.
6. Settings → Member privileges:
   - Base permissions: **No permission** or **Read**.
   - Repository creation: owners only.
   - Repository deletion and transfer: owners only.
7. Tell Claude the organization exists. Claude then checks for HTTP 200 on `GET /orgs/restorsmain` and continues.

### 1.1a Transfer baseline (read-only inventory, 2026-11-18; must match after the transfer)

| Item | `snehitdesu/restora` now |
|---|---|
| Visibility / default branch | private / `main`; size about 10.4 MB |
| Branches (12) | `claude/serene-ramanujan-rmvdss`, `engineering/mega`, `feat/cyclic-customer-tokens`, `feat/password-recovery`, `feat/production-hardening`, `fix/windows-release-gates`, `main`, `phase1/qualification`, `phase2/engineering`, `release/coders-cafe-2026-10-13`, `release/v6-rc6`, `release/v6-rc7` (`aedc861`) |
| Tags | 0 |
| Releases | 1: `v1.0.0-rc.1`, **draft**, 2 assets |
| Pull requests | 6: #6 open (`phase1/qualification`); #1–#5 closed |
| Issues | 0, besides the pull requests |
| Collaborators | `snehitdesu` (admin), `dokkuprashanth7` (write) |
| Environments | `Preview`, `Production`, both **without protection rules** |
| Actions secrets / variables | 0 / 0 |
| Workflows | `ci` (`.github/workflows/ci.yml`). `release.yml`, `deploy-production.yml` and `deploy-staging.yml` exist only on `release/v6-rc7` until it is merged |
| Not readable (needs admin) | webhooks, deploy keys, rulesets, Actions permissions, branch protection, Pages |

Who can do what:
- The credential stored on this laptop is **`dokkuprashanth7`** (write access). Pushes from this laptop are made as that
  user.
- Only `snehitdesu` (admin) can transfer the repository or read its admin settings.

After the transfer, Claude runs the same inventory against `restorsmain/restora`
(job tmp `gh-inventory.mjs`) and compares it with this table.

### 1.2 Repository transfer (**APPROVAL A-04**; the owner performs it)

Before the transfer, confirm:
- `restorsmain/restora` does not exist. It returns 404 today. If it ever exists, do not transfer; ask first.
- `release/v6-rc7` (`aedc861`) is already on GitHub, so the transfer carries it with the workflows. There are no tags
  yet: the RC.7 tag is created under `restorsmain` after a green CI.

Steps:
1. As `snehitdesu`, go to <https://github.com/snehitdesu/restora/settings> → Danger Zone → **Transfer**. Enter
   `restorsmain` and confirm.
2. GitHub moves the history, branches, tags, issues, pull requests, releases and wiki, and redirects the old URLs,
   including `git` remotes. **Do not assume** that Actions secrets, variables, environments, webhooks, deploy keys or
   app installations carry over (not verified here). Audit each one after the transfer and re-create anything
   missing (§1.3). Third-party apps such as Railway must be installed on the new owner.
3. Never create a fresh `restorsmain/restora` and push into it. That would split the issues, pull requests and
   releases from the code.

### 1.3 After the transfer (Claude audits; the owner changes provider settings)

| Item | Action | Approval |
|---|---|---|
| Local remotes | This release worktree first: `git remote set-url origin https://github.com/restorsmain/restora.git`, then `git ls-remote origin refs/heads/release/v6-rc7` must equal `aedc861`. The RC.5 checkout and the mega-engineering worktree are **not** changed by Claude (scope rule); GitHub's redirect keeps them working until the owner updates them | A-05 |
| First CI under `restorsmain` | Push the local commits made since `aedc861` to `release/v6-rc7` (a new push: approval). The push starts `ci` on the organization's minutes. Claude watches every job and fixes real failures | A-02b |
| Environments | `Production` **already exists, unprotected**. GitHub environment names are case-insensitive, so `deploy-production.yml`'s `production` resolves to it. Before any deploy, set required reviewers = both owners, prevent self-review, deployment branches and tags = `v*` tags only. `Preview` exists and is not used by these workflows. Create `staging` (deployment branches `release/**`, `main`) only if staging acceptance runs | owner |
| Organization membership | Add `dokkuprashanth7` (the account this laptop pushes as) to the organization with **write** on `restora`, or have another member push. Without it, Claude cannot push to the new repository | owner |
| Actions billing | The organization's plan pays for minutes from now on (§0.1) | owner |
| Environment secrets | `production`: `ANTIDEPLOY_TOKEN`. Signing secrets per §5. Never repository-level | owner |
| Environment variables | `production`: `ANTIDEPLOY_APPLICATION_ID`, `PRODUCTION_URL`. `staging`: `STAGING_URL` | owner |
| Branch protection / rulesets | `main` and `release/**`: pull request required, status checks = the `ci` jobs, no force push, no deletion. Tag ruleset `v*`: owners only | owner |
| Actions permissions | Settings → Actions: allow GitHub-owned actions only (every action is pinned by SHA). Default workflow token: **read-only** | owner |
| GitHub Apps | Railway: install on `restorsmain` and reconnect the staging service. Vercel only if still used | A-06 |
| Webhooks | List and re-verify each one | owner |
| Dependabot | Enable alerts and security updates. `.github/dependabot.yml` is committed | owner |

## 2. Production variables on Antideploy (Phase C; **APPROVAL A-11**)

RC.7 refuses to migrate, and refuses to start, unless every one of these is set. Set them before any RC.7 deploy.
The deploy workflow's preflight checks the names. The guard inside Antideploy's migration step checks the values.

| Name | Value | Secret? |
|---|---|---|
| `RESTORA_DEPLOYMENT_ENVIRONMENT` | `production` | no |
| `RESTORA_DATABASE_ENVIRONMENT` | `production` | no |
| `PRODUCTION_DATABASE_HOST` | the host name of the production Neon database: the direct `ep-…` host, without `-pooler` and without credentials | no (a label) |
| `RESTORA_MIGRATION_TARGET` | `20261116100000_auth06_password_scheme_marker` (the newest of the 41 PostgreSQL migrations in RC.7) | no |
| `RESTORA_PRE_MIGRATION_BACKUP` | `20261116100000_auth06_password_scheme_marker:<reference of the verified backup>`. Set it only after §3 step 2 passes | no (a reference) |

Use Antideploy's secrets **request link** (`POST /api/v1/secrets/request`). Values are typed into Antideploy's page,
never into a chat or a log.

How each failure behaves:
- A value is missing or wrong: Antideploy's migration step exits 1 before Prisma connects. The deploy fails and the
  previous version keeps serving.
- `PRODUCTION_DATABASE_HOST` does not match the `DATABASE_URL` host: refused the same way.
- The backup reference was recorded for another target: refused the same way.

## 3. Database migration 33 → 41 (Phase E)

The audit inventory: 51 SQLite (desktop) migrations and 41 PostgreSQL migrations. Production is recorded at 33, so 8
are pending. The rehearsal tool's `--from` value is `20261112100000_password_recovery`.

1. **Synthetic rehearsal (CI, no approval).** The `postgres` job in `ci.yml` runs `scripts/ops/pg-upgrade-rehearsal.mjs`
   from 33 to 41, then `backup-drill.mjs`, on PostgreSQL 16 and 17, and uploads the `phase1-evidence-pg*` artifacts.
   It needs a green CI run of the RC.7 commit after the push (A-02).
2. **Verified production backup (APPROVAL A-09; owner provides provider access).**
   - Take a Neon branch or snapshot, or a `pg_dump -Fc` with a client matching server major 17. This laptop has no
     `pg_dump`.
   - Record its id or SHA-256.
3. **Restored-copy rehearsal (APPROVAL A-09).**
   - Restore the backup into a **new scratch database** whose name contains `rehearsal`. Never the live database.
   - Run `pg-upgrade-rehearsal.mjs` on it, with migration-order, foreign-key, row-count and critical-record checks.
   - Run a sign-in check for the existing password hashes (AUTH-06 marker).
   - Record the timings. Delete the scratch database afterwards.
4. Set `RESTORA_PRE_MIGRATION_BACKUP` (§2) to the step 2 reference.
5. **Rollback limits.**
   - Downgrade is **not** safe. Once anyone signs in on RC.7, the password-scheme marker (AUTH-06) makes an RC.6
     server refuse those hashes.
   - Recovery after the migration is therefore forward-fix, or a restore of the step 2 backup, which loses the
     writes made since.
   - Antideploy's `POST /api/v1/rollback` rebuilds the previous code but **does not** roll back the schema.

## 4. RC.7 build (Phase G)

1. **APPROVAL A-02:** push `deploy/v6-render` to `release/v6-rc7`.
   - First bump `package.json` to `1.0.0-rc.7`. That bump is a separate commit, made only when the release content is
     frozen.
2. CI runs on `release/**`. When it is green, tag `v1.0.0-rc.7` and push the tag (A-02/A-13). `release.yml` re-runs the
   full CI and opens a **draft** release with:
   - `RESTORA-Setup-1.0.0-rc.7.exe`
   - `RESTORA-Portable-1.0.0-rc.7.exe`
   - `SHA256SUMS.txt`
   - `build-provenance.json` (commit, run id, Node / npm, lockfile hash, runner image)
3. **Clean-VM qualification (APPROVAL A-08; a VM the owner provides).** Run every check in tracker §6. Publish the
   draft only after it passes.

## 5. Windows code signing (Phase G; **APPROVAL A-10**, purchase)

Findings from 2026-11-18 web research (reseller and vendor sources; check the CA's own price before buying):
- **Azure Artifact Signing** (formerly Trusted Signing), about $9.99 a month. Individuals: US and Canada only. India is
  not eligible as an individual, and only a few regions are eligible as an organization. Probably unavailable unless
  RESTORA has an eligible legal entity.
- **OV code-signing certificate:** about $129 to $550 a year, depending on the CA or reseller.
  - The key must be on FIPS 140-2 Level 2 hardware (a token, or the CA's cloud HSM). A hardware token costs about
    $120 more.
  - From 1 March 2026, new certificates last at most 460 days.
- **EV no longer gives instant SmartScreen reputation** (Microsoft, 2024). An OV certificate builds reputation over
  downloads, the same way EV now does.
- **Consequence for CI:** a post-2023 key cannot be exported as the `.pfx` that `WIN_CSC_LINK` expects. Signing in
  GitHub Actions needs a cloud-signing service, such as the CA's cloud HSM or Azure Key Vault with a supported CA.
  electron-builder then calls it through `win.signtoolOptions.sign` or a custom sign script. Choose the CA and service
  first. Claude then wires it as `production` environment secrets (C-5).

Sources:
- [Microsoft: code signing options](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options)
- [Azure Artifact Signing cost (G.D.G. Software)](https://www.gdgsoft.com/faq/azure-trusted-signing-cost-effective-exe-code-signing)
- [OV and EV price ranges (my-ssl.com)](https://my-ssl.com/learn/code-signing-certificate-price)
- [Sectigo OV price (SSL2Buy)](https://www.ssl2buy.com/sectigo-code-signing-certificate.php)
- [EV no longer gives instant reputation (ToDesktop)](https://www.todesktop.com/blog/posts/windows-apps-psa-ev-certs-do-not-grant-immediate-reputation-anymore)

## 6. Production deploy (Phase J; **APPROVAL A-14**)

Run it only when every row of tracker §7 is GO.

1. Actions → `deploy-production` → Run workflow.
   - tag: `v1.0.0-rc.7`
   - confirm: `deploy v1.0.0-rc.7 to production`
2. A second owner approves the `production` environment.
3. The workflow then:
   - verifies the tag, that the release is published, and that the variable names are set;
   - records the rollback target;
   - builds the upload from the tag commit, uploads it and watches it;
   - checks readiness (`database: up`, `migrations: ok`) and runs the smoke test.
4. Manual checks afterwards:
   - Owner sign-in;
   - a POS order to KDS on a test outlet;
   - the logs (Antideploy's last 100 lines) and the error rate for 30 minutes.
5. Keep:
   - the rollback deployment id;
   - the upload manifest artifact (90 days);
   - the backup reference.
