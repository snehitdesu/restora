# RESTORA product blockers

> **Update 2026-11-13 (Phase 0 and Phase 1 increment 1).** Resolved: B-06 (stock counts), B-07 (transfers and issues),
> B-08 (RFQ), B-09 (refund dialog), B-10 (cash drawer and petty cash), B-16 (attendance, leave, tasks): each driven end to
> end in a browser, evidence in `PHASE1_TEST_EVIDENCE.md`. Three defects found on the way were fixed (F-1 unclear
> validation message, F-2 transfer outlet shown as an id, F-3 tasks assignable to roles that cannot see them). Phase 0
> findings in `PHASE0_HOSTED_READINESS.md`: B-02 is blocked on the Owner (no backup is reachable through any available
> interface); B-04 is an account billing issue; B-05 and B-13 need the Owner's confirmation. Open items are unchanged
> otherwise.

Audit date 2026-11-13, code `872fefe`. Ranked by severity. "Blocker" here means something that stops the product being
used as a restaurant operating system, or that could cause unauthorized access, financial loss or data loss. Each row
says what it blocks and how it was established.

No defect was found in this audit that corrupts data, takes money twice, lets one restaurant see another's data, or lets
a role do what it may not. The highest-ranked items are things that are **missing or unproven**, not things that are
broken.

## P0: stops use, or risks money, access or data

| # | Blocker | Blocks | Evidence |
|---|---|---|---|
| B-01 | **No Owner on the hosted restaurant.** | All hosted use: nobody can sign in. | Hosted database has the schema and no rows; bootstrap verified on disposable PostgreSQL only. Owner's action. |
| B-02 | **No restore of the hosted database has ever been done**, and no backup / restore procedure is written. | Safe go-live: the first real data would have no proven recovery path. | The Backups screen says the operator backs up the hosted database; nothing in the repository or the deployment records a restore. |
| B-03 | **Desktop release is NO-GO** (clean-machine install, upgrade from earlier releases with data preserved, hardware sign-off). The downloadable desktop is RC.5, which lacks password recovery. | Selling or installing the desktop as a release. | `docs/engineering-master/`; release manifest `verified: false`. |
| B-04 | **CI does not run.** GitHub Actions jobs fail before starting (account billing / spending limit). | Any merge to `main` with evidence; PR #4. | GitHub check-run annotations on `872fefe`, 2026-11-12. |
| B-05 | **Support recovery key custody unconfirmed.** The app trusts one support public key (`aa945452`); whether its private half exists offline was not checked. | Recovering an Owner who has no codes and no e-mail (the only way back in). | Audit did not, and should not, look for the private key. |

## P1: core workflows not proven end to end, or production configuration missing

| # | Blocker | Blocks | Evidence |
|---|---|---|---|
| B-06 | ~~RESOLVED 2026-11-13~~ **Stock counts** have never been driven on screen. | Trusting month-end stock and variance. | Feature matrix; API tests only. |
| B-07 | ~~RESOLVED 2026-11-13~~ **Transfers and issues** have never been driven on screen; their detail pages have never been opened in a browser. | Kitchens that issue stock to departments; restaurants with a second outlet store. | Route audit (3 unverified routes); API tests only. |
| B-08 | ~~RESOLVED 2026-11-13~~ **RFQ / quotations** have never been driven on screen. | Using quotations to choose suppliers. | API tests only. |
| B-09 | ~~RESOLVED 2026-11-13~~ **Refund dialog** has no dedicated browser workflow test (partial refund, over-refund refusal, step-up). | Confidence in refunds at the till. | One full refund is exercised indirectly (ANA-001); the rest is service-tested. |
| B-10 | ~~RESOLVED 2026-11-13~~ **Cash drawer sessions and petty cash** have never been driven on screen. | The cash side of the day close. | API tests only (money desk close itself is browser-verified). |
| B-11 | **Cashier holds `finance.view`**: a cashier can read the P&L, tax summary, vendor dues and statements, expenses, reconciliations. No cashier screen needs it. | Least privilege for the till role. | `src/server/auth/rbac.ts`; confirmed in the browser (a cashier's P&L request answered 200). |
| B-12 | **No messaging provider configured.** Receipts, booking reminders, campaigns, invitations, reset e-mail and security notices reach nobody. | Every customer- or staff-facing message. | Integrations; the screens say so for invitations and reset. |
| B-13 | **Production `PUBLIC_BASE_URL` value unconfirmed** (the variable exists; values are not readable by API). | Correct setup and QR links in production. | Antideploy variable names only. |
| B-14 | **Hosted background jobs run only while the app is awake.** | Time-based work: reminders, campaign sends, retries, daily summary, the export runner. | In-process worker (`src/instrumentation-node.ts`); the host idles the app. |
| B-15 | **Hosted export files are lost on every deploy and restart** (`EXPORT_DIR` unset, container disk). | Reliable exports on hosted. | `deploy/antideploy/README.md` known limits. |
| B-16 | ~~RESOLVED 2026-11-13~~ **Attendance, leave and tasks** have never been driven on screen. | Staff operations beyond roster and checklists. | API tests only. |

## P2: quality, coverage, integrations, architecture

| # | Blocker | Blocks | Evidence |
|---|---|---|---|
| B-17 | **Detail pages with an unknown id show "Something went wrong" + Retry** (15 routes) or an empty frame (3 routes) instead of "not found". | Clear behaviour on stale or mistyped links. | Route audit R-1, R-3. |
| B-18 | **No live provider integration has ever run** (SBI UPI, Petpooja, Twilio, Resend, Tally gateway, Zoho, Sheets). Zomato / Swiggy live orders have a **mock only**. | Selling any integration as working. | Feature matrix. |
| B-19 | **Desktop + cloud are two separate products.** No desktop online mode, no synchronization, no migration from desktop to hosted. | A restaurant that wants both offline resilience and multi-device access. | Architecture status; designs in `docs/cloud-sync-status.md`. |
| B-20 | **Physical printer and cash-drawer acceptance not signed off.** | Relying on printed KOTs and receipts. | `HARDWARE_ACCEPTANCE_CHECKLIST.md`; the desktop E2E used a Windows driver, not a physical printer. |
| B-21 | Creating categories, modifier groups, tables and floors on screen; marking a reservation no-show; staff discount limits; till PIN sign-in: **not browser-tested**. | Confidence in set-up screens. | Feature matrix. |
| B-22 | Rollback of the hosted app to `c14baac` is **untested against a database that has the new migration**. | A confident rollback. | 2026-11-12 preflight. |
