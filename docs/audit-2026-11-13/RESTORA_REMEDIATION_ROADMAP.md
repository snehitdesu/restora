# RESTORA remediation roadmap

> **Progress 2026-11-13.** Phase 0: investigated and documented (`PHASE0_HOSTED_READINESS.md`); every remaining item needs
> the Owner (billing, backup access, configuration confirmation, the first Owner). Phase 1: items 1.2 (refunds), 1.3
> (stock count), 1.4 (transfers and issues), 1.5 (drawer and petty cash), 1.6 (RFQ) and 1.8 (attendance, leave, tasks)
> done, with three defects fixed; 1.1 (Cashier least privilege), 1.7, 1.9 and 1.10 open. 17 capabilities remain UNVERIFIED.

Audit date 2026-11-13, code `872fefe`. For review: **nothing here has been started.** Blocker numbers refer to
`RESTORA_PRODUCT_BLOCKERS.md`. Estimates are engineering days for one engineer with the existing test harness, and
exclude waiting on the Owner, providers or hardware.

Out of scope, as directed: multi-outlet portfolio, central kitchen across outlets, franchise operations.

## Principle

The product does not need more features. It needs (1) the hosted restaurant made usable and recoverable, (2) the
built-but-unproven workflows driven end to end and fixed where they fail, and (3) only then the integrations and the
desktop + cloud architecture. Each phase ends with a gate; a phase is not done because its code is written.

## Phase 0: make the hosted restaurant usable and recoverable (P0)

| Item | Blocker | Who | Work | Acceptance |
|---|---|---|---|---|
| 0.1 Restore CI | B-04 | Owner (GitHub billing) | Settle Actions billing; re-run CI on PR #4 | All 7 jobs green on `872fefe` |
| 0.2 Confirm `PUBLIC_BASE_URL` | B-13 | Owner (console) | Read the value in the Antideploy console | Exactly `https://restora-download.antideploy.app` |
| 0.3 Hosted backup and restore | B-02 | Engineering + Owner | Find out what the database provider backs up and for how long; write the procedure; **rehearse a restore into a scratch database** (never the live one); document the rollback of the app with the new migration in place (B-22) | Written runbook; a restore rehearsed and timed; row counts compared |
| 0.4 Support key custody | B-05 | Owner / support | Confirm the private key for `aa945452` is held offline with a backup; if lost, generate a new pair and ship its public key | Signed statement in the support ledger, not in the repository |
| 0.5 First Owner | B-01 | Owner | `npm run bootstrap:owner -- --expect-provider postgresql` against production (procedure in `docs/multi-device-and-staff-access.md`) | Owner signs in, generates recovery codes, adds one staff member by link from another device |
| 0.6 Hosted acceptance pass | W-2 | Owner + engineering | Walk A, B, E, F, G of the workflow audit on the hosted restaurant with synthetic menu items, then delete them | Recorded pass/fail per step |

Scope: about 2–3 engineering days plus the Owner's steps. Dependencies: 0.1 before any merge; 0.3 before real data.
**Gate G0**: CI green, restore rehearsed, Owner exists, hosted acceptance pass recorded.

## Phase 1: prove or fix the unproven core workflows (P1)

Each item is: write the browser test that drives the workflow through the real screens, run it, fix what fails (root
cause, in the service or the screen), and record the result. The 27 UNVERIFIED rows of the feature matrix are covered
by these items.

| Item | Blocker | Workflow | Affected files (expected) | Acceptance test (new) |
|---|---|---|---|---|
| 1.1 Cashier least privilege | B-11 | Remove `finance.view` from Cashier; let the drawer-session read accept `payment.take` if cashiers need it | `src/server/auth/rbac.ts`, `tests/auth/__golden__/effective-permissions.json`, finance route table | Route sweep and auth matrix updated; `e2e/rbac.spec` cashier gets 403 on P&L; POS and drawer still work |
| 1.2 Refunds | B-09 | Full and partial refund from the payment, over-refund refused, step-up, stock and invoice effects | `features/billing`, `backoffice/finance.tsx`, `svc/payment.ts` | `e2e/refunds.spec.ts` |
| 1.3 Stock count | B-06 | Start a count, enter quantities, see variance, post, ledger rows | `backoffice/inventory.tsx`, `svc/stockOps.ts` | `e2e/stock-count.spec.ts` |
| 1.4 Transfers and issues | B-07 | Raise, send, receive a transfer; issue to a department; detail pages | `backoffice/inventory.tsx`, `svc/inventory.ts` | `e2e/stock-movements.spec.ts` |
| 1.5 Drawer and petty cash | B-10 | Open the drawer, pay-in / pay-out, close with count; petty cash in and out | `backoffice/finance.tsx`, `svc/finance.ts` | `e2e/cash-drawer.spec.ts` |
| 1.6 RFQ | B-08 | Issue, record quotes, compare landed cost, award, raise PO, open the detail page | `backoffice/rfq.tsx`, `svc/rfq.ts` | `e2e/rfq.spec.ts` |
| 1.7 Reorder to PO, vendor payments and statement | — | From the reorder list to an approved PO; pay a bill; statement balances | `backoffice/reorder.tsx`, `backoffice/procurement.tsx`, `svc/vendorFinance.ts` | `e2e/vendor-payments.spec.ts` |
| 1.8 Staff operations | B-16 | Check in / out and correct; request and approve leave; create and complete a task | `backoffice/staffOps.tsx`, `svc/staffOps.ts` | `e2e/staff-ops.spec.ts` (extend) |
| 1.9 Set-up screens | B-21 | Create categories, modifier groups, tables and floors; no-show; discount limits enforced; till PIN sign-in | `backoffice/menu.tsx`, `tables.tsx`, `reservations.tsx`, `terminals.tsx` | extend `catalog.spec`, `floor-ops.spec`, `reservations.spec`; new `pin-signin.spec.ts` |
| 1.10 "Not found" pages | B-17 | Unknown id says "not found", no Retry, link back to the list | `src/components/ui/States.tsx` (one change for 15 routes); menu item, stock and referral pages | extend the route crawl into a committed spec |

Scope: about 12–18 engineering days, depending on how many workflows fail when first driven (unknown until run).
Dependencies: Phase 0 CI (so each fix lands with evidence). **Gate G1**: every new spec green on SQLite and PostgreSQL;
full suites green; no UNVERIFIED rows left in the feature matrix for the core modules.

## Phase 2: production reliability (P1)

| Item | Blocker | Work | Acceptance |
|---|---|---|---|
| 2.1 Background jobs on hosted | B-14 | Trigger the worker on a schedule from outside the app (the existing `/api/cron/worker` route, protected by `CRON_SECRET`), or keep the app awake; decide with the hosting plan | A reminder due at a quiet hour is sent on time; recorded test |
| 2.2 Durable exports on hosted | B-15 | Store export files in the existing private bucket instead of the container disk | An export survives a redeploy and downloads |
| 2.3 Messaging provider | B-12 | Owner chooses and connects one (Resend for e-mail is already built); configure the verified sender | Real invitation, reset and receipt e-mails delivered to a test inbox |
| 2.4 Observability | — | Alerts on failed jobs and deliveries to a place the Owner reads | Induced failure produces an alert |

Scope: about 4–6 engineering days plus provider set-up. **Gate G2**: jobs, exports and one messaging channel proven in
production.

## Phase 3: desktop release (P1, independent track)

| Item | Blocker | Work | Acceptance |
|---|---|---|---|
| 3.1 Package rc.6 (or later) | B-03 | Build the installer from the Phase 1 commit | `desktop:verify` passes |
| 3.2 Clean-machine and upgrade gates | B-03 | The existing checklist on the test VM (never the Coders' Cafe computer): fresh install, upgrade from RC.1 and RC.5 with data preserved | Checklist signed |
| 3.3 Hardware acceptance | B-20 | Physical receipt and kitchen printers, cash drawer | `HARDWARE_ACCEPTANCE_CHECKLIST.md` signed |

Scope: about 3–5 engineering days plus VM and hardware time. **Gate G3**: release verdict changed to GO by the Owner.

## Phase 4: integrations, one at a time (P2)

Only those the restaurant will use, each with real credentials in a sandbox first, then live: SBI UPI (bank onboarding),
Twilio / WhatsApp (approved templates), Tally gateway, Petpooja, Google Sheets. Zomato / Swiggy live orders need partner
API access and a real adapter (2–4 weeks each once access exists). **Gate G4**: per integration, a recorded live
transaction and its reconciliation.

## Phase 5: desktop + cloud architecture (P2, separate project)

| Step | Work | Scope |
|---|---|---|
| 5.1 Desktop online mode | Thin client on the hosted origin, mode choice at first run, no privileged preload for a remote page (`docs/cloud-sync-status.md` §3) | 2–3 weeks incl. shell security review and packaging gates |
| 5.2 Desktop-to-hosted migration tool | One-time cut-over at a closed business day, totals verified | 2–3 weeks |
| 5.3 Offline synchronization | Entity by entity behind the `cloudSync` switch: document numbering, stock costing order, conflict rules, reconciliation (`docs/cloud-sync-status.md` §4) | Months; start only after 5.1 is in use |

**Gate G5**: per step, its own acceptance suite and a rehearsal on synthetic data.

## Order of work

```
G0  Phase 0 (hosted usable, recoverable, CI)
 ├─ Phase 1 (core workflows proven)  ── G1
 │    └─ Phase 2 (production reliability) ── G2
 ├─ Phase 3 (desktop release, parallel track) ── G3
 └─ after G1/G2: Phase 4 (integrations), Phase 5 (desktop + cloud)
```

## Release gates applied to every phase

- Typecheck, lint, full vitest on SQLite **and** PostgreSQL, browser suite, desktop suite where the desktop is touched.
- CI green on the PR.
- No migration that drops, renames or rewrites data without a reviewed plan and a rehearsed restore.
- Production changes (deploy, secrets, first Owner, database) only with the Owner's explicit approval each time.
