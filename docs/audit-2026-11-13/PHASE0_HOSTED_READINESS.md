# Phase 0: hosted readiness

Date 2026-11-13. Baseline re-verified: branch `feat/password-recovery`, commit `872fefe`, working tree clean apart from
`docs/audit-2026-11-13/`; hosted deployment `264e7bfe` live and ready (database up, migrations ok); rollback targets
`d34ba5b8` and `a8455bf4` still listed; `CODERS-CAFE-RC5-EXACT-HANDOVER.md` unchanged. Every check below was read-only.
**No production setting, secret, account or row was changed.**

## 0.1 CI

| Question | Answer | Evidence |
|---|---|---|
| Why jobs do not start | GitHub refuses to start them: "The job was not started because recent account payments have failed or your spending limit needs to be increased." Every job ends in 2-7 s with no steps. | Check-run annotations on `872fefe` (2026-11-12) |
| Billing limit or another restriction | **Account billing** (a failed payment or a spending limit of zero). The repository is private, so Actions minutes are billed to the account; the workflow also runs macOS jobs, which consume minutes at a multiple of Linux. | Annotation text; the billing API itself is not readable with the stored token (scopes `repo, workflow, gist`; the billing endpoints answer 404) |
| Required checks for PR #4 | **None are required.** `main` has no branch protection (the protection endpoint answers 404). The workflow defines 7 jobs: SQLite, PostgreSQL 16, web E2E on SQLite, web E2E on PostgreSQL, desktop Windows, desktop macOS x64 and arm64. | GitHub API; `.github/workflows/ci.yml` |
| Local alternative | Yes: the same steps were run locally on 2026-11-12 on `872fefe` (SQLite and PostgreSQL full suites, browser E2E, desktop build and E2E, typecheck, lint, builds). The macOS jobs have no local equivalent on this PC. | 2026-11-12 run log in PR #4 |

**Owner action:** GitHub > Settings > Billing and plans: fix the failed payment or raise the Actions spending limit. Then
re-run the `ci` workflow on PR #4 (Actions tab > the failed run > Re-run all jobs). Optional, to save minutes: run the
workflow by hand with `scope=qualification`, which skips the macOS jobs.

## 0.2 Database recovery

**Blocked. No restore rehearsal was performed.** The exact blocker:

1. **No backup can be reached through any available interface.** The Antideploy API exposes the database's state, size,
   tables, rows (read-only) and its connection variables. It has **no endpoint to list, download or restore a backup or
   snapshot**. Its contract says only: "A database whose application has never gone live is not part of the daily
   backup." This application has gone live, so it is presumably in the platform's daily backup, but neither its
   existence, its retention nor a way to restore it can be confirmed from here.
2. **Taking a copy ourselves would need the production connection string** (`GET /api/v1/database/env`), which this
   phase's rules forbid for development work, and `pg_dump` / `pg_restore` are not among the PostgreSQL binaries on this
   PC (only `initdb`, `pg_ctl`, `postgres`). Installing them needs approval.
3. **There is nothing to restore yet.** The hosted database (Neon, PostgreSQL 17.12, 14.8 MB) has 135 tables; the only
   table with rows is `_prisma_migrations` (33). A rehearsal today would prove the schema only.

What a rehearsal needs (decision for the Owner):

| Option | What it proves | Needs |
|---|---|---|
| A. Ask Antideploy support whether the database is in the daily backup, the retention, and how a restore is requested (into a new database, never over the live one) | The provider's path | An e-mail from the Owner to support@antideploy.com |
| B. Our own logical backup: a scheduled `pg_dump` of the hosted database to storage we control, and a rehearsed `pg_restore` into a disposable local PostgreSQL | A path we control and can test at any time | Approval to install the PostgreSQL client tools (`pg_dump`, `pg_restore`, `psql`), and the Owner running the dump with the production connection (or approving that engineering does it, read-only) |
| C. Both | Defence in depth | Both |

Recommendation: C, and do it **before** the first Owner and real data exist, then again with a day of synthetic data.

Acceptance for the rehearsal, whichever path: restore into a separate database; `prisma migrate status` reports 33
applied and none pending; row counts per table equal the source; append-only triggers present on `AuditLog` and
`InventoryLedger`; the application started locally against the restored copy answers `/api/health/ready` and signs in;
the time from "start restore" to "app ready" recorded.

## 0.3 Configuration

| Item | Status | Evidence | Needed |
|---|---|---|---|
| `PUBLIC_BASE_URL` | **Present; value not confirmed** | The application's owner-set variables are exactly `AUTH_SECRET` and `PUBLIC_BASE_URL`. The API never returns values. The server's start-up check refuses a value that is not a valid `https://` URL, and the server is running, so the value is a valid https URL. | Owner reads it in the Antideploy console: it must be exactly `https://restora-download.antideploy.app` |
| Setup links use the canonical HTTPS address | **Logic verified; production not observed** | Links are built on the `PUBLIC_BASE_URL` origin, never on a request header (`tests/domain/staff-invite.test.ts` J1-J4; DEV-002). In production this can only be seen once an Owner opens People > Staff. | Step 4 of the acceptance checklist below |
| Support recovery public key | **Verified** | The build trusts exactly one key, id `aa945452`: a valid 32-byte Ed25519 public key whose id equals the first 8 hex characters of its SHA-256. No private key is in the repository or the upload. | — |
| Offline custody of the private key | **Not verified (by design)** | Engineering must not look for it. | Owner / support confirms: the private key for `aa945452` exists on the support computer, is encrypted with a passphrase, and has an offline backup. If it is lost, a new pair must be made and its public key shipped before any support recovery is possible. |

Also found (production implications, nothing changed):

- **E-mail is available from the platform at no extra provider.** Antideploy offers each application a relay that
  speaks Resend's API (`POST /api/v1/email`), state for this app: `none`. It sets `RESEND_API_KEY`, `RESEND_BASE_URL` and
  `EMAIL_FROM`; RESTORA's server-level mailer expects `RESEND_API_KEY`, **`RESEND_FROM`** and `PUBLIC_BASE_URL` and
  does not read `RESEND_BASE_URL`. A small code change is needed before it can be used (Phase 3). Switching it on is a
  production change and needs approval.
- **Scheduled jobs are available from the platform** (`/api/v1/cron`, up to 3 per application, none set). They call a
  path with the header `x-antideploy-cron: 1` and cannot send an `Authorization` header, so RESTORA's
  `/api/cron/worker` (which expects `Bearer <CRON_SECRET>`, the Vercel convention) cannot be used by it as it stands
  (Phase 3).

## 0.4 Hosted Owner onboarding (prepared, not executed)

The bootstrap command was verified on a disposable PostgreSQL 16.14 database on 2026-11-12: it created exactly one
organization, one outlet and one organization-wide Owner with a bcrypt hash and a `BOOTSTRAP` audit row; a second run was
refused (exit 2); a SQLite address was refused when PostgreSQL was required and vice versa (exit 1, nothing created).

Production runbook, **for the Owner to run after approving it**:

1. On a computer with this repository at `872fefe` or later and `npm ci` done, in a terminal **not** being recorded.
2. Put the hosted database variables into a local `.env` that is git-ignored (never printed, never pasted):
   `curl -fsS -H "authorization: Bearer <account token>" "https://antideploy.com/api/v1/database/env?applicationId=3c20882d-d927-43d8-8bcf-f8c372bb6419" > .env.hosted`
3. Set the restaurant details:
   `BOOTSTRAP_ORG_NAME`, `BOOTSTRAP_OUTLET_NAME`, `BOOTSTRAP_OUTLET_CODE` (1-20 of A-Z 0-9 _ -), `BOOTSTRAP_OWNER_NAME`,
   `BOOTSTRAP_OWNER_EMAIL`; optionally `BOOTSTRAP_TIMEZONE` (default Asia/Kolkata), `BOOTSTRAP_CURRENCY` (default INR).
4. Generate the PostgreSQL Prisma client (the checkout's default client is SQLite and cannot talk to PostgreSQL):
   `npm run db:pg:schema && npx prisma generate --schema prisma/postgres/schema.prisma`
5. Run, typing the password at the hidden prompt:
   `npx tsx --env-file=.env.hosted scripts/bootstrap-owner.ts --expect-provider postgresql`
   It prints the kind of database before it asks for anything.
6. Expected: exit 0 and "created organization ..., outlet ... and owner ...". Exit 2 means the database already has an
   organization or user: stop and investigate, do not delete anything.
7. Delete `.env.hosted`, and restore the SQLite client for development: `node scripts/prisma-generate-for-target.mjs`.
8. Sign in at `https://restora-download.antideploy.app/login`, then continue with the checklist below.

## 0.5 Hosted acceptance checklist (to run after 0.4)

Use only invented names and data; remove the test staff account at the end (deactivate it). Record pass / fail and the
time for each step.

| # | Step | Expected |
|---|---|---|
| 1 | Owner signs in on a PC | Lands on Restaurant setup (new organization) |
| 2 | Account security: generate recovery codes, print them | 10 codes shown once |
| 3 | Account security: e-mail status | Says e-mail delivery is not set up (until 0.3 e-mail is enabled) |
| 4 | People > Staff > Add staff (test cashier at the outlet) | One-time link shown; it starts with `https://restora-download.antideploy.app/set-password#token=` and says it opens on the person's own device; the e-mail box is disabled with the reason |
| 5 | Open the link on a phone (not signed in) | "Set your password"; the address bar no longer shows the token |
| 6 | Set a password, sign in on the phone | Cashier lands in the same restaurant; no staff or finance administration |
| 7 | Same link opened again on another device | "invalid or has expired" |
| 8 | Owner signs in on a second device (phone) | Both Owner sessions stay signed in |
| 9 | Cashier creates a takeaway order on the phone and sends it | Owner sees it on the PC; Kitchen screen shows the ticket (sign in the Kitchen role if created) |
| 10 | Cashier takes cash for it | Owner's Finance > Payments shows it on both devices |
| 11 | Cashier opens Staff, Finance > P&L, Settings by address | "Not available" (Staff, Settings). **P&L currently opens for a cashier**: see Phase 2 |
| 12 | Owner signs out on the phone | PC still signed in; the phone's old session is refused |
| 13 | Owner deactivates the test cashier | The cashier's phone session ends at once; sign-in refused |
| 14 | Owner recovery: sign out, Forgot password > Use a recovery code, with one printed code | Password replaced; every Owner session ended; the code no longer works |
| 15 | Audit log | Shows LOGIN, CREATE, PASSWORD_LINK, PASSWORD_SET, LOGOUT, UPDATE (deactivation), OWNER recovery rows; no password or token anywhere |
| 16 | Cancel the test order or leave it for the Owner to void | Test data does not distort real takings; note the order number |
