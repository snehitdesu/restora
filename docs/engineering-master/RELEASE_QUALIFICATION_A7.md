# Release qualification after Stage A6 (A7), 2026-11-04

Branch `engineering/mega` at `4a74388` (= `origin/engineering/mega`). **Release verdict: NO-GO. Not production-ready.**
Nothing here was merged, deployed, packaged, signed or installed. The live Coders' Cafe database was not touched.

Labels: **executed** = run by the agent with the result shown; **not run** = not executed; **agent browser** =
headless Chromium driven by the agent (not a human); **human** = owner sign-off (none given yet).

## P0 PostgreSQL qualification: BLOCKED (needs the owner)

- `.github/workflows/ci.yml` triggers on push to `main`, `pull_request` and `workflow_dispatch`. A push to
  `engineering/mega` alone does **not** start it.
- `engineering/mega` was pushed (fast-forward to `4a74388`). Whether a run exists is **unknown**: the repository is
  private (unauthenticated API returns 404), `gh` is not installed, and tokens are not taken from credential stores.
  No run was started by the agent.
- To start it: GitHub › repository › **Actions** › workflow **ci** › **Run workflow** › branch `engineering/mega` ›
  Run. Watch job **PostgreSQL 16 (production path)** (migrate deploy, drift checks, PG typecheck, security and
  concurrency suites, full suite) and **web-e2e-postgres**. Alternatively install GitHub CLI and run
  `gh auth login`, then the agent can dispatch and monitor it.
- Until that job passes, Stage A stays **partially complete**.

### Update 2026-11-04: run 41701120666 not started (GitHub Actions billing)

The owner dispatched `ci` on `engineering/mega`. GitHub refused to start the jobs: "recent account payments have failed
or your spending limit needs to be increased". The repository `snehitdesu/restora` is owned by a personal account (type
User), so the restriction is that account's GitHub billing (a failed payment, or included private-repository minutes used up
with a $0 Actions budget). It is not caused by the workflow. No runner started and no job executed, so **PostgreSQL is still
unqualified**. The agent cannot see the run or the billing (the repository is private and there is no authenticated `gh`),
and billing is not changed on the owner's behalf.

Owner action: https://github.com/settings/billing (payment method, failed payments, Actions usage, budgets / spending
limit). Rough billed minutes per full run on a private repository:
- Linux jobs: about 120 billed minutes.
- Windows desktop: about 40 minutes × 2.
- Two macOS jobs: about 40 minutes × 10 each, so most of a full run's cost.

A manual run with `scope = qualification` (D-43) skips only the macOS jobs. The `full` scope still runs everything,
and `main` and pull requests always run in full.

## P1 Human desktop sign-off: PENDING (human)

Checklist: `STAGE_A_ACCEPTANCE.md` (human section). The installed RC.5 contains none of Stage A and an engineering build
must not be installed into Coders' Cafe, so the sign-off needs either the test VM (`RESTORA-Test-Win11`) or a future
approved release candidate. Agent browser inspection of 10 roles is recorded there and is **not** human approval.

## P2 Remaining Stage A findings: classified (no code change)

| Finding | Classification | Basis |
|---|---|---|
| Desktop rate-limit counters in memory, reset on restart | Later-stage requirement | Stage A plan; `RATE_LIMIT_STORE=database` exists for hosted |
| Customer profile by id readable with `customer.view`; exact phones tryable slowly (60 / 10 min / user) | Approved design | D-39, D-40 |
| Admin and Area manager hold `staff.manage` | Approved design | D-33 |
| BUG-08..BUG-18 | See `BUG_REGISTER.md` (BUG-18 fixed in `4a74388`) | — |

## P3 Payment correctness: reviewed and executed on mock providers (SQLite)

Reviewed (read-only) in `src/server/services/payment.ts`, `webhooks.ts`, `paymentRecovery.ts`:
- Payment creation is idempotent on `(organizationId, idempotencyKey)` and handles the unique-violation race.
- Verification refuses an amount or provider-reference mismatch, raises a `RECONCILIATION_MISMATCH` anomaly and does not
  send the order.
- Refunds are append-only. They are capped at the refundable amount, minus any gateway refunds still pending. The
  idempotency key is bound to the payment and amount, and the reason is required.
- Gateway refunds are never called inside a DB transaction, and a stale PENDING refund counts as UNKNOWN.
- Webhook replays are blocked by the `WebhookEvent` unique key, which is namespaced by tenant.

SBI UPI: the adapter is **not implemented** and refuses every callback (401). The env warnings say so. **Not production-ready.**

Executed: 28 files (payment, split billing, refunds, recovery, webhooks/reconciliation, SBI fail-closed, UPI emulator,
settlement concurrency, sessions, staff PIN, re-auth, backup/restore) — **369 passed, 0 failed** on SQLite.
Not run: the same on PostgreSQL (P0); any live gateway (never, by policy).

## P4 RBAC, authentication, sessions: reviewed, no defect found

- Session tokens are random, only a SHA-256 hash is stored, and the cookie is httpOnly, sameSite=lax and secure in
  production.
- Sessions have a 15-minute idle timeout that is revoked on the server, plus an absolute expiry.
- A password change revokes the user's other sessions, a password set or reset revokes all of them, and deactivating a
  user revokes all of theirs.
- Step-up re-auth is a server-side grant scoped to one action, with a 5-minute TTL.
- A role change takes effect on the next request (T4j, executed in A6). Revoking a membership does not end sessions,
  but no access remains, because the access context is rebuilt per request.
- Route authorization is always enforced in production (A4), and every route is declared.
- Not reviewed in this pass: login lockout and brute-force thresholds beyond the existing tests.
- Not proposed: MFA and new step-up scopes. These need a design and owner approval first, per instruction.

## P5 Reliability and operations: partial

Executed: the backup, backup-schedule, upgrade-restore and backup-health suites (included in the 369 above).
Open gaps: PostgreSQL-path behaviour (P0), and a persistent rate-limit store on the desktop (later stage). A restore
drill on the test VM is not run.

## P6 Feature hardening (reservations, forecasting, RFQs): NOT STARTED

## P7 UI polish: NOT STARTED (beyond BUG-18)

## P8 Release qualification: BLOCKED

Missing: PostgreSQL CI pass (P0), human sign-off (P1), the headed `/lock` / discount smoke and the PG items in
`RELEASE_READINESS.md`, and owner approval to merge or publish an RC. No release candidate is published.
