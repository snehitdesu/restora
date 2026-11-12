# Phase 1 test evidence (increment 1)

Date 2026-11-13. Branch `feat/password-recovery`, commits after `872fefe`:

| Commit | Content |
|---|---|
| `8f629ef` | Stock counts, transfers, issues driven on screen; two defects fixed |
| `45f1cc9` | RFQ, cash drawer, petty cash, refunds driven on screen |
| `7f1f758` | Attendance, leave, tasks driven on screen; one defect fixed |

All runs: the hosted production build (`next build`, `next start`) on the synthetic demo seed (SQLite, rebuilt per run by
`e2e/prepare-db.ts`), a real Chromium browser, signed in through the real sign-in form or the stored sessions of
`e2e/auth.setup.ts`. Every effect is read back through the real API (ledger rows, balances, document states). Nothing
touched production, the Coders' Cafe installation or `RestoraTestVM`.

## Capabilities moved from UNVERIFIED to WORKING (10 of 27)

| Capability | Spec | What is proven | Result |
|---|---|---|---|
| Stock count | `e2e/stock-movements.spec.ts` COUNT-001 | create, start (book frozen), enter, a negative quantity refused with its reason, save, reload, submit; the Store keeper cannot approve (no button, API 403); the Manager approves; exactly one `COUNT_ADJUSTMENT` of -2; re-approval refused; read-only after approval | pass |
| Stock transfers | TRANSFER-001 | outlet manager cannot create an inter-outlet transfer and is told why; Owner creates; source manager dispatches (`TRANSFER_OUT` -3); source cannot receive (403); destination receives with 1 damaged, over-receipt refused; `TRANSFER_IN` +2 at the dispatch rate; receiving twice refused | pass |
| Stock issues | ISSUE-001 | over-issue refused at posting with the reason, nothing written; normal issue: draft moves nothing, posting writes one `ISSUE` out of Store and one into Kitchen at the same rate, outlet total unchanged, re-post harmless | pass |
| Supplier RFQs | `e2e/rfq.spec.ts` RFQ-001 | two approved suppliers, issue, two quotations, lowest landed cost on price + tax + freight, award, one DRAFT PO for the awarded supplier at 20 x 95, raising again creates nothing, persists after reload, cashier 403 | pass |
| Cash drawer | `e2e/cash-and-refunds.spec.ts` DRAWER-001 | float 2000, pay-out 5000 refused, pay-out 150, pay-in 500, a cash sale, close at expected - 10: expected, counted and variance (-10) exact; second close refused; kitchen 403; no drawer left open | pass |
| Petty cash | PETTY-001 | top-up 1000, expense 250, expense above the balance refused, adjustment without a reason refused, reasoned adjustment 10; balance exact at every step; cashier 403 | pass |
| Refund dialog | REFUND-001 | cashier has no refund action, API 403; Manager refunds 100 with password confirmation; listed with reason and refunder; same idempotency key twice refunds 37 once; over-refund 422; remaining amount prefilled and refunded; no refund offered afterwards | pass (also twice on its own) |
| Attendance | `e2e/staff-time.spec.ts` ATT-001 | check in, second check-in refused, check out; the Cashier cannot correct (403); the Manager corrects with a reason; persists | pass |
| Leave | LEAVE-001 | two requests; end before start refused (422); Cashier cannot approve (403); Manager approves one, rejects one; "decided by" shown; no re-decision | pass |
| Staff tasks | TASK-001 | a task for the Cashier refused on the field; Kitchen cannot create (403); the cook starts and finishes, cannot verify (403); the Manager verifies | pass |

## Defects found and fixed

| # | Found by | Defect | Root cause | Fix | Regression tests |
|---|---|---|---|---|---|
| F-1 | COUNT-001 | A rejected count entry showed only "Something went wrong / Validation failed". | Input validation errors carry the generic message and put the reason in `details`; the one-line error display ignored `details`. | `describeError` shows the first specific reason for a validation error (every one-line error display benefits); the count rule names its message. | `tests/ui/infra.test.ts` (4 new cases) |
| F-2 | TRANSFER-001 | The other outlet of a transfer showed as "Outlet #<id>", and a manager without access to it was told to "switch to that outlet to receive". | Outlet names came only from the person's own accessible outlets. | Transfer responses carry both outlets' name and code (label only); the switch hint is shown only to someone who can switch. | `tests/domain/master-data.test.ts`, `tests/ui/backoffice.test.tsx` (new case) |
| F-3 | TASK-001 | A task or checklist could be assigned to a Cashier, Captain or Accountant, roles that can never see tasks, so it could never be done. | The assignee check only asked whether the person works at the outlet. | `createTask` and `startChecklist` refuse an assignee without `task.view` at that outlet, with a field-level message. The existing checklist test C2 had assigned a checklist to a Captain; it now uses a cook. | `tests/domain/staff.test.ts`, `tests/domain/staff-ops.test.ts` |

Behaviour confirmed as designed, not changed: creating an inter-outlet transfer needs access to both outlets
(Owner, Admin, Area manager); a cashier holds `finance.view` (Phase 2 proposes removing it).

## Test runs (exact)

| Run | Result |
|---|---|
| `e2e/stock-movements.spec.ts` (final) | 3 passed |
| `e2e/rfq.spec.ts` | 1 passed |
| `e2e/cash-and-refunds.spec.ts` | 3 passed; REFUND-001 alone twice: passed |
| The three specs together | 7 passed (plus 5 sign-in setup) |
| `e2e/staff-time.spec.ts` + existing `e2e/staff-ops.spec.ts` | 5 passed |
| `tests/ui/infra`, `tests/ui/backoffice`, `tests/domain/master-data` | 33 passed |
| `tests/domain/staff`, `tests/domain/staff-ops`, `tests/api/staff-ops-routes` | 35 passed |
| TypeScript | clean |
| Full SQLite vitest suite and full browser suite after these changes | see the Phase 1 report |

Earlier attempts that failed and why (all were the tests' own assumptions, except the three defects above): exact label
matching (`Item 1` also matched `Item 10`-style labels), a variance warning announced as an alert rather than a status, a
password prompt checked before it appeared (made the refund test wait for the prompt or the dialog closing).

## Still UNVERIFIED (17)

- Owner recovery codes (generate, redeem)
- Till PIN sign-in on enrolled terminals
- Reservations: mark no-show
- Floors and tables: create / edit / deactivate
- Categories: create / edit
- Upselling strip at the POS
- Sub-recipe production batches
- Variance and leakage
- Indents (kitchen requests)
- Reorder suggestions
- Vendor payments, dues, aging, statement
- Segments
- Terminals (enrol, revoke)
- Daily and vendor reconciliation
- Aggregator payouts (Zomato / Swiggy settlement files)
- Dish prep times, department costing
- Anomalies, notifications

Plus the UNVERIFIED half of mixed rows: Support-authorized Owner recovery (WORKING on desktop; UNVERIFIED on hosted); POS: discount, staff discount limits (WORKING (discount) / UNVERIFIED (limits)); Outlets, departments, purchasing rules (WORKING (rules) / UNVERIFIED (outlets, departments)).

Next in dependency order: tables and categories (set-up), indents and reorder (feed purchasing), vendor payments (follows
bills), reconciliation (follows payments and drawer), then the rest.
