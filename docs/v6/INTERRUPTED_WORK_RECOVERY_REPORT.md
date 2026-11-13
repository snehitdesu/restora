# RESTORA V6: interrupted-work recovery report (Stage 0)

Date 2026-11-13. Written from the repository and the local machine as they stand, not from earlier reports. Earlier
reports are cited as *historical evidence* only.

## 0. Environment as found

| Item | Observed |
|---|---|
| Worktree | `C:\Users\cheta\Documents\restora-worktrees\mega-engineering` (authorized development worktree; matches the historical record) |
| Branch / HEAD | `feat/password-recovery` @ `41fc796` |
| Remote | `origin` = github.com/snehitdesu/restora. `origin/feat/password-recovery` = `872fefe` |
| Local commits not pushed | 5: `8f629ef`, `45f1cc9`, `7f1f758`, `ee26210`, `41fc796` |
| Other remote branches | `origin/engineering/mega` (`77d15f1`), `origin/feat/production-hardening` (`4ca4ef9`) |
| Other worktree | `C:\Users\cheta\Documents\restora` on `fix/windows-release-gates` @ `26aad68`: the RC.5 checkout. **Not touched** (listed by `git worktree list` only) |
| Stashes | none |
| Uncommitted work | 13 modified tracked files and 5 untracked paths: the interrupted token feature (section 2.1) |
| Pull requests | Not inspectable: `gh` is not installed on this machine. PR #4 status is unknown from here |
| Deployed (historical, not re-checked) | `872fefe` (rc.6) on Antideploy `restora-website`, deployment `264e7bfe`, 2026-11-12, no Owner, no data. Re-checking needs the provider console; not done |
| Desktop download (historical) | RC.5. The installer and `CODERS-CAFE-RC5-EXACT-HANDOVER.md` are present and unmodified |
| Free RAM | **3.84 GB of 15.45 GB**: below the 4 GB floor. No build or test was run in Stage 0 |
| Running workloads | 5 `Aharos` processes: the installed desktop app. Not touched. The node processes are only editor and tooling helpers; no test run or qualification is active |
| Protected paths | `C:\Program Files\Aharos`, `%APPDATA%\Aharos` and `C:\Users\cheta\RestoraTestVM`: not accessed |

## 1. Status legend

Completed and verified · Implemented but unverified · Partially implemented · Started but incomplete · Not started ·
Blocked by external dependency · Superseded · Deferred by explicit decision.

## 2. Recovered work items

### 2.1 Customer order token + per-outlet KOT counter (ACC-D3): **Started but incomplete**

- **Original task.** Give each confirmed order one customer-facing token that is scoped to the outlet and its business
  day. Fix ACC-D3, where all tenants on hosted PostgreSQL share one `kot_number_seq`.
- **Historical evidence.** `FINAL_ACCEPTANCE_REPORT.md` §2: FAIL on daily reset, business day, one token per order and
  per-restaurant numbering. At that point the token was recorded as FAILED "because implementation is frozen".
- **Current evidence (uncommitted, in this worktree).**
  - New: `src/domain/token.ts` (business date with a configurable day start, label format, search parser).
    `src/server/services/counters.ts` (per-outlet counter rows in `InvoiceSequence`; on PostgreSQL an
    `INSERT … ON CONFLICT DO UPDATE … RETURNING`, on SQLite an upsert). `src/server/services/orderToken.ts` (issues the
    token once, with a compare-and-set).
  - Migration `20261113120000_order_tokens`, written for both providers. It adds `Outlet.tokenPrefix` and
    `Outlet.businessDayStartsAt` (default 04:00), adds `Order.tokenNo`, `Order.tokenDate` and `Order.token` with an
    index, and seeds the KOT counters from each outlet's highest `Kot.number`. It is additive. `kot_number_seq` is left
    in place so the previous release can still run after a rollback.
  - Wired in:
    - The token is issued in `kot.createKOTsForOrder`, and in `payment.settleOrderTx` for orders with nothing for the
      kitchen.
    - A split bill keeps the parent order's token (`orderOps`).
    - The token is shown on the KDS ticket (`TicketCard`), the bill and receipt (`bill.ts`, `escpos.receiptDoc`), the
      payment acknowledgment, and the printed KOT.
    - It is on the sync wire type (`wire.ts`, type only).
    - It can be configured in the Outlet dialog, which validates the prefix and audits changes.
  - `readiness.EXPECTED_MIGRATION` points at the new migration.
- **Missing.**
  1. The token is not on the POS (order toast, ticket view), not in order search (`parseTokenQuery` is unused), not on
     customer tracking or the guest page, and not in reports or notifications.
  2. The sync server does not fill `WireOrder.token`; only the type exists.
  3. **No tests.** `tests/acceptance/token-and-bill.test.ts` still holds the GAP tests (TOK-GAP-1..3), which assert the
     *old* behaviour. They will now fail and must be rewritten as real acceptance tests.
  4. No concurrency or isolation tests for `counters.ts` on PostgreSQL.
  5. No specification document.
  6. The offline/desktop provisional-reference rule is not defined.
- **Risk found during recovery (to verify, not yet proven).** `nextval()` was chosen in `20261010100000` because reading
  the counter inside SERIALIZABLE transactions made concurrent placements conflict (15 of 20 failed). New-order
  placement runs READ COMMITTED (`orders.ts` `NEW_ORDER_TX`), where the row lock simply queues. The existing-order
  paths, however, run SERIALIZABLE: send to kitchen and add round (`orders.ts:516/539/597`) and prepaid release
  (`payment.ts:425`). On those paths two concurrent updates of the same counter row are a serialization failure, which
  `runInTx` retries a bounded number of times. Concurrent round-sends at one outlet could therefore see more 503
  retries than before. **Acceptance:** `tests/db/kot-concurrency.test.ts`, extended to rounds, must pass on PostgreSQL.
- **Can it be resumed safely?** Yes. The code reads coherently, the migration is additive, and nothing has been
  committed or deployed.
- **Dependencies.** PostgreSQL test binaries (inside the protected `RestoraTestVM`; each use needs the Owner's
  permission). At least 4 GB free RAM for vitest.
- **Final acceptance criteria.**
  - One token per order per business day, allocated atomically.
  - Never reused, and never generated for a held draft.
  - Survives modification, payment and reprint.
  - Visible on POS, KDS, KOT, receipt, search and tracking.
  - Concurrency (including 2 restaurants at once) proven on SQLite and PostgreSQL.
  - KOT numbers are per outlet on both providers.
  - Offline rule documented.

### 2.2 Manual bill and receipt template editor: **Not started**

- **Historical.** Acceptance journey 8 FAIL. The layout is hard-coded in `src/integrations/printer/escpos.ts` and
  "Thank you!" is fixed.
- **Current.** No template model, route or editor exists. `tests/acceptance/token-and-bill.test.ts` covers what does
  exist: widths, wrapping, tax lines, reprint and the invoice snapshot (ACC-D1). That file is acceptance scaffolding,
  **not** an editor.
- **Reusable.**
  - The `Doc` line model in `escpos.ts`, which already renders both widths and a Windows/HTML page.
  - `bigLines` / `amountLines` wrapping (ACC-D2).
  - The `TaxInvoice` seller snapshot (ACC-D1).
- **Missing.**
  - A structured template schema with versions, one per format: 58 mm, 80 mm and A4 (there is no A4 layout today).
  - An admin page with a live preview.
  - A snapshot of the template version used on each issued document.
  - Statutory fields that cannot be hidden.

### 2.3 Roster hydration error ACC-D4: **Not started (root cause unknown)**

- **Historical.** One React #418 on `/staff/roster` (PostgreSQL build, 768×1024) while `/api/staff/roster` took 3.25 s.
  Two reruns passed.
- **Current.** No fix and no investigation since. `docs/hydration-418-investigation.md` exists from an earlier, separate
  #418 investigation and should be read first.
- **Next.** Run the QUALITY-001 tablet case in a loop on a non-minified PostgreSQL build to capture the mismatching
  node. This needs PostgreSQL (permission) and at least 4 GB RAM.

### 2.4 Cashier `finance.view` (B-11): **Not started**

- **Current evidence.** `src/server/auth/rbac.ts`: `CASHIER` includes `"finance.view"`. Confirmed in the browser
  historically: a cashier's P&L request returned 200.
- **Next.** Find which cashier screens call `finance.view` routes (the money desk, cash drawer, own-shift close) and
  split them into narrow permissions (e.g. `cashdrawer.operate`, `shift.close.own`). Then remove `finance.view` from
  `CASHIER`. Update the golden effective-permissions file and the route authorization sweep.
- **Risk.** Existing cashiers losing a screen they use at the till. The criterion is that the RBAC browser specs for
  the cashier till workflow still pass.

### 2.5 Fable real-user acceptance: **Not started (blocked on people)**

- **Current.** `docs/acceptance-2026-11-13/FABLE_TESTER_KIT.md` exists (141 lines). No session has been run, and no
  tester findings exist. The Owner's decision on record is that the Owner runs the sessions and engineering prepares
  the kit.

### 2.6 Phase 0 Owner blockers B-01..B-05: **Blocked by owner / external dependency**

| ID | Item | State |
|---|---|---|
| B-01 | No Owner on the hosted restaurant | Owner action |
| B-02 | No hosted restore rehearsed (Neon PITR) | Owner / provider access |
| B-03 | Desktop release NO-GO (clean-machine install, upgrade from RC.1/RC.5 in the VM, hardware) | Needs the VM: Owner approval |
| B-04 | CI does not run (GitHub Actions billing) | Owner billing |
| B-05 | Support recovery-key custody unconfirmed | Owner |

### 2.7 Other open P1/P2 items from the 2026-11-13 audit: **Not started**

| ID | Item |
|---|---|
| B-12 | No messaging provider |
| B-13 | Production `PUBLIC_BASE_URL` value unconfirmed |
| B-14 | Hosted jobs run only while the app is awake |
| B-15 | Hosted exports lost on restart |
| B-17 | Unknown-id detail pages show "Something went wrong" (15 routes) or an empty frame (3 routes) |
| B-18 | No live provider has ever run; Zomato/Swiggy are mock only |
| B-19 | Desktop and cloud are separate products (no sync) |
| B-20 | Physical printer and drawer not signed off |
| B-21 | Some set-up screens not browser-tested |
| B-22 | Hosted rollback untested against the new migration |

The 2026-11-13 Phase 1 work resolved B-06..B-10 and B-16. That work is in the local commits `8f629ef`..`7f1f758`, which
are **not pushed**.

### 2.8 Acceptance fixes ACC-D1 (invoice reprint uses the seller snapshot) and ACC-D2 (line wrapping): **Implemented, verified locally, not deployed**

- These are in local commit `41fc796`. That run recorded vitest SQLite at 3,453 passed and 0 failed, and the browser
  suite on SQLite at 158 of 158.
- They are not pushed and not deployed.

### 2.9 Historical items reconciled as already done (need no new work beyond regression)

These are taken from the commit history and the 2026-11-13 acceptance run. They count as *verified at that time*, not
re-run now:

- Password recovery: email, link status and revoke, and support-authorized Owner recovery (`0b776af`).
- Desktop opens at sign-in again (`872fefe`).
- Payment idempotency, over-refund and split shares (PAYMENT-004, SPLIT-003, REFUND-001).
- Staff discount limits (`origin/feat/production-hardening` `4ca4ef9`). **Whether this branch is merged into the
  current line needs checking in Stage 1.**

### 2.10 Previously reported feature-status table (prompt §4.3)

Each row is carried into the Stage 1 master inventory, where it will be checked against the code. Nothing in this table
is accepted as fact yet.

## 3. Safety statement

- The RC.5 checkout, `%APPDATA%\Aharos`, `C:\Program Files\Aharos` and `RestoraTestVM` were not accessed or modified.
- No production system was contacted, no credentials were used, and nothing was pushed, deployed, reset or stashed.
- The uncommitted token work was preserved untouched.
- The only file written in Stage 0 is this report.

## 4. Gate and next actions

Stage 0 is complete. Stage 1 (master inventory and architecture documents) can start; it needs no RAM-heavy work. Any
implementation work that needs tests is gated on:

1. Free RAM of at least 4 GB.
2. Explicit permission for each PostgreSQL run that uses the `RestoraTestVM` binaries.
