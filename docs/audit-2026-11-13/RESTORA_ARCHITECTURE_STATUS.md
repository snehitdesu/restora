# RESTORA architecture status

Audit date 2026-11-13, code `872fefe`. Each capability is marked with what is actually true of it:

| Mark | Meaning |
|---|---|
| **Implemented** | The code exists. |
| **Tested** | Automated tests exercise it and pass on this commit (named). |
| **Deployed** | Running on the hosted application now (`restora-download.antideploy.app`, deployment `264e7bfe`, built from `872fefe`). |
| **Designed only** | Written down, no code. |
| **Not implemented** | Neither. |

## Versions

| | Value | How it was established |
|---|---|---|
| Development | `feat/password-recovery` at `872fefe`, clean tree; pushed to GitHub; PR #4 open to `main` | `git` |
| Hosted (deployed) | Deployment `264e7bfe` from an upload built from `872fefe` (sha256 `82fffffb…`), 1.0.0-rc.6 | Antideploy deployment record and upload manifest, 2026-11-12 |
| Hosted database | PostgreSQL (Neon, managed by Antideploy), 33 migrations applied, none pending; **no data, no Owner** | Platform migrate step and boot log; `/api/health/ready` |
| Desktop published | RESTORA 1.0.0-rc.5 installer (138,371,933 bytes, ETag unchanged since 2026-11-02), offered as an unverified test build | Release bucket, download page |
| Desktop release verdict | **NO-GO** (clean-VM install / upgrade, hardware, human sign-off pending) | `docs/engineering-master/` |

**Development and deployed hosted versions are identical** (`872fefe`). The differences are configuration and data:
no Owner, no e-mail provider, `PUBLIC_BASE_URL` value unconfirmed. The **desktop** that customers can download is RC.5:
it lacks everything built since then, notably support-authorized Owner recovery and the invitation-options screen.

## Status by capability

| Capability | Implemented | Tested | Deployed | Notes |
|---|---|---|---|---|
| Hosted PostgreSQL | yes | full suite on PostgreSQL 16.14: 3,339 passed, 0 failed (2026-11-12) | yes | Migrations by `prisma migrate deploy` only; `db push` refused by the hosted Prisma config (20 policy tests) |
| Browser access from any device | yes | `multi-device.spec` (5), also on PostgreSQL | yes | Nobody can use it yet: no Owner |
| Independent sessions per sign-in | yes | `tests/auth/multi-device.test.ts` (11) | yes | No one-session-per-user rule; nothing binds a session to a device |
| Owner and staff permissions | yes | route sweep (69), auth matrix (332), `rbac.spec` | yes | Cashier holds `finance.view` (see blockers) |
| Staff onboarding by one-time link | yes | PWD-001/002, DEV-002 | yes | E-mail delivery not configured |
| First hosted Owner | yes (command) | on disposable PostgreSQL (2026-11-12) | **not run** | Owner's action |
| Desktop local SQLite | yes | desktop E2E 15/15 | RC.5 published; rc.6 not packaged | |
| Desktop authentication | yes, local accounts in the local database | desktop E2E RBAC, logout, recovery | — | Separate from hosted accounts, even with the same email |
| Desktop backups and restore | yes | desktop E2E (restart, restore) | — | |
| Hosted database backups | **not RESTORA's**; the provider's | — | unknown | No restore has been rehearsed; no procedure written |
| Cloud sync (desktop ↔ hosted) | partly: one-way mirror of **online orders** plus 3 actions back (accept, ticket progress, payment) | `tests/sync/*` | hosted side served; **off in the desktop edition** | Not general synchronization |
| Desktop online mode (desktop app on the hosted restaurant) | **not implemented** | — | — | Designed: `docs/cloud-sync-status.md` §3 (thin client loading the hosted origin) |
| Cloud API client for the desktop | partly (`src/server/sync/cloudClient.ts`, for the order mirror only) | yes, for that use | — | Not a general client |
| Local / offline operation | yes, **desktop only**: everything runs on the computer | desktop E2E | — | The hosted edition needs the internet |
| Offline synchronization and conflict handling | **not implemented** (receipts and conflict marking exist for the 3 mirrored actions only) | — | — | Design outline: `docs/cloud-sync-status.md` §4 |
| Desktop-to-hosted migration of a restaurant | **not implemented** | — | — | Described only |
| Background jobs on hosted | yes, in-process worker | worker tests | yes | Run only while the app is awake (the host idles it) |
| External integrations | adapters for SBI UPI, Razorpay (legacy), Petpooja, Twilio, Resend, Tally, Zoho, Google Sheets; **mock only** for Zomato / Swiggy | against mocks / emulators | code deployed; **no credentials configured** | None has been run against the real provider |

## What the product is today

- **Online restaurant**: hosted RESTORA in any browser, every device the same data. Code complete for the core and
  deployed; not yet in use (no Owner).
- **Offline restaurant**: RESTORA Desktop on one computer. Code complete for the core; RC.5 downloadable as an
  unverified test build; release NO-GO.
- **Not both for the same restaurant.** A desktop and the hosted restaurant are two different restaurants with two
  different sets of accounts. Desktop + cloud unification does **not** exist.
