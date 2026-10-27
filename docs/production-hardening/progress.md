# Production hardening — progress record

Development-only pass over the five priorities (payments, security, feature hardening, reliability, UI). Nothing here
was pushed, merged, deployed, installed or published, and no live database was opened. Read this file and
`git log feat/four-features..feat/production-hardening` before continuing; never redo a phase marked done.

## Starting point (2026-10-27)

| | |
|---|---|
| Worktree | `.claude/worktrees/four-features` (the latest implementation: split billing, reservations, replenishment, RFQ) |
| Branch | `feat/production-hardening`, created from `feat/four-features` @ `4428e32` (that branch is left at 4428e32 for the MacBook Phase 5 results bundle) |
| Uncommitted on arrival | 10 `scripts/ops/*.mjs` entries that are CRLF stat noise only (`git diff` empty); left alone, never committed as EOL changes |
| Machine | 7.7 GB RAM, 0.5–0.7 GB free during the pass; 194 GB disk free |
| Version | `1.0.0-rc.4` (unchanged) |

Resource rule followed: one vitest invocation at a time, targeted files only, scoped `tsc`, no `next build`, no Electron
packaging, no Playwright, no PostgreSQL cluster.

## Phase A — audit and baseline

Read: payment, refund, split-share, order repricing / merge / split / cancel paths, guest QR payment, payment recovery,
cloud mirror, manual sales, RBAC matrix, staff rank guards, router auth, every route file outside `createRouter`,
cron / metrics / print-agent bearer checks, sessions, re-auth, owner recovery codes, desktop first-run setup.

Baseline (SQLite, this machine): `npx vitest run tests/domain/payment-balance.test.ts tests/domain/split-billing.test.ts tests/domain/idempotency-refunds.test.ts`
→ **3 files, 51 passed**.

Findings that were checked and are NOT defects (historical leads, verified against current code):
- Overpayment: the balance is re-checked in the transaction that makes a payment SUCCESS, with a compare-and-set on
  the status; repricing (discount, quantity, line removal, voided line) refuses a total below what was collected;
  merge / split refuse bills holding money; cancel refuses an order holding money.
- Duplicates: idempotency keys on payments (actor + order + request hash) and refunds; equal-share labels held by one
  collected payment; gateway refund ids unique; webhooks go through the same compare-and-set.
- Sync: the desktop never decides a payment; cloud payments are mirrored as the cloud verified them.
- Route perimeter: every route is authenticated unless `public: true` (two device-pairing routes); the 21 route files
  outside `createRouter` resolve the session themselves or use constant-time bearer secrets that refuse when unset.
- Sessions: hashed opaque tokens, absolute TTL (7 d), server-side idle revocation (15 min), polls do not extend a
  session, the access context is rebuilt from the database on every request, deactivation revokes sessions, links and
  recovery codes, password change revokes the other sessions.

## Phase B — payment correctness (done)

Confirmed defects fixed:
1. **`scripts/ops/db-verify.mjs` reported a healthy database as corrupt** (PostgreSQL post-restore check):
   `overpaidOrders` counted REFUNDED payments as collected, but the payment service frees a fully refunded part
   (refund ₹40 before settlement, then ₹40 + ₹60 settle a ₹100 bill: ₹140 of rows, ₹100 held) — the state
   `payment-balance.test.ts` itself creates. Now SUCCESS + PARTIAL only. Same fix in `scripts/ops/load-test.mjs`.
2. **The same check flagged every manual sale** as "PAID but not covered": manual sales are PAID with no payment
   rows (money declared at day close). Excluded (`source <> 'MANUAL'`).

New:
- `src/server/services/financialIntegrity.ts` — `findFinancialViolations(db, { organizationId, orderIds? })`, the
  stored-state invariants in one place, engine-neutral, exact decimals (no database SUM): overpaid, refund_exceeds,
  refund_status, paid_not_covered, refunded_not_empty, closed_holding, invoice_duplicate, invoice_missing,
  nonpositive_amount. Each rule is the payment service's own, documented in the file header.
- `tests/domain/payment-hardening.test.ts` (11 tests): concurrent refunds that together exceed the payment; one
  refund sent three times with one key; refund key reused on another payment / amount; discount and quantity cut
  racing a payment confirmation (4 rounds each); discount below collected; kitchen / cashier / manager money
  permissions; cross-organization pay / verify / refund; the integrity check accepting legitimate states and catching
  rows written behind the services' back.

Results: `npx vitest run tests/domain/payment-hardening.test.ts` → **11 passed**. A first scoped `tsc` run was stopped by the
system for low memory (no result); the Phase F scoped `tsc`, which covers these files, exited 0.

Business decisions required (not invented here):
- **Discount limits per role.** Any role with `order.discount` (CASHIER, MANAGER and up) may discount up to the
  subtotal; there is no per-role cap or approval. `docs/petpooja-gap-matrix.md` lists this as unknown.
- **Refund reason.** Optional today (`refundSchema`). Required reasons would change the refund dialog and API.
- **Gateway refund inside the database transaction** (`refundPayment`): the gateway is called while the transaction
  is open (verification was moved outside; refunds were not). Cloud-only and no live gateway is enabled; revisit
  before a live gateway (SBI) is switched on.

Deferred: the race tests interleave for real only on PostgreSQL (SQLite has one writer) — run
`tests/domain/payment-hardening.test.ts` in the PostgreSQL suite on the 16 GB machine.

## Phase C — owner recovery, sessions, authorization (done)

Confirmed gap fixed:
- **An offline desktop Owner could start without any recovery factor.** Recovery codes existed but were only
  suggested on the dashboard; a sole Owner who never generated them and has no working email (the normal desktop
  case) had no way back in. A local "reset the owner on this computer" button was rejected: counter computers
  usually share one Windows account with staff, so it would let an ordinary employee reset the Owner. Instead, first
  run now issues the Owner's 10 recovery codes and the wizard shows them once; "Open RESTORA" stays disabled until
  the Owner confirms they printed or wrote them down. A failure to issue them never undoes setup (the wizard says so
  and the dashboard keeps asking). The codes are never logged (the log records the count).
  - `desktop/runtime/firstRun.ts` (new; the bootstrap + starter menu + codes logic moved out of `dbtool.ts`),
    `desktop/runtime/dbtool.ts`, `desktop/main/main.ts`, `desktop/static/setup.{html,js}`, `desktop/static/desktop.css`
    (codes panel; printing prints the codes only).
  - `tests/desktop/first-run.test.ts` (3 tests, throwaway databases): 10 distinct well-formed codes stored only as
    owner-bound hashes, audited without the codes; a second first run refused with the codes untouched; a setup code
    sets a new password, revokes every session, the old password fails, the code never works twice.
  - Desktop E2E (`desktop/e2e/desktop.spec.ts`, `starter.spec.ts`) and `desktop/scripts/ui-tour.ts` updated to
    confirm the codes; **not run here** (needs a desktop build).
  - Bundle check: `dbtool` bundled with esbuild before and after — builds, 98 → 100 inputs, `next/server` was
    already in the bundle.

Results: `tests/desktop/first-run.test.ts` → **3 passed**; `tests/desktop/edition-boundary.test.ts` +
`tests/auth/bootstrap.test.ts` → **31 passed**.

External dependency (unchanged): email recovery needs a configured mail provider and a verified owner email.

## Phase D — reservations, forecasting, RFQ (done)

Confirmed defect fixed:
- **Back-to-back bookings were refused with the table free.** Each booking claimed every 15-minute slot its window
  touched, so two windows meeting end to start inside one slot collided on the unique `(tableId, slot)` lock even
  though the exact overlap check passed. Realistic: a party seated at 19:07 for 90 minutes held slot 20:30, and a
  booking for 20:40 was refused ("double-booking prevented") while the schedule showed the table free; the booking
  form takes any minute and seating always starts at an arbitrary instant. A window now claims the slots whose
  midpoint it contains (`occupancySlots`): windows that share a slot really overlap, so touching windows never
  collide; every window (at least 15 minutes) still claims a slot, and overlaps of a slot or more always share one.
  Shorter overlaps are refused by the exact check in the same SERIALIZABLE transaction (SQLite: one writer;
  PostgreSQL: SSI). Slots written by earlier builds are a superset, so they never miss a clash.
  - `src/server/services/reservations.ts`; `tests/domain/reservation-concurrency.test.ts` (slot math pinned to the new
    rule, every start minute 19:00-19:59 checked; touching bookings accepted, 1-minute overlap refused; a sub-slot
    overlap raced at once → exactly one booking). The touching-bookings test **fails on the old code** (checked by
    restoring the previous file) and passes on the new.

Checked, no defect: seating refuses an occupied table or one with a running order; walk-ins and waitlist parties take
slot locks; late flagging never cancels; versioned edits. Forecasting: negative stock clamped and flagged, censored /
short history never raises the reorder point, pack and unit factors must be > 0, supplier MOQ / multiples only when the
order unit converts, ABOVE_PAR shown, drafts only behind an Idempotency-Key. RFQ: one quotation per supplier (a
revision replaces its lines, so an award from a stale screen is refused), awards capped by the offer and the requested
quantity unless a reasoned override, ACTIVE suppliers only, one idempotent DRAFT PO per supplier, cancel refuses live POs.

Results: `tests/domain/reservation-concurrency.test.ts` + `reservation-lifecycle.test.ts` → **30 passed**;
`tests/domain/order-ops.test.ts` + `tests/e2e/guest-journey.test.ts` + `tests/api/reservation-routes.test.ts` →
**35 passed**.

Business notes: quote-level freight and fixed discounts go onto the PO notes whole, even when only part of that
supplier's quotation is awarded (billing then decides); `durationMins` accepts any minute count (the form offers fixed
choices), which the new slot rule now handles.

Deferred: the reservation races interleave for real only on PostgreSQL — run `reservation-concurrency` and
`reservation-lifecycle` in the PostgreSQL suite.

## Phase E — reliability (done)

Confirmed defect fixed:
- **Backups and restores were not on the disk when they were declared good.** A backup was VACUUMed into a
  `.partial`, verified, renamed and given a manifest with no flush; the second copy (USB drive) likewise; and a restore
  renamed a freshly copied file over the live database with no flush. Verification reads come from the OS cache, so
  a power cut right after (routine at a restaurant; this laptop lost power mid-run on 2026-10-21) could leave an empty
  or torn file under the final name — including in place of the live database, or of the pre-restore backup meant to
  protect it. A torn manifest also hid its backup from the list (`listBackups` skips unparsable JSON).
  - `desktop/runtime/durable.ts` (new): `flushFile` (fsync / FlushFileBuffers), `flushDir` (POSIX only; Windows cannot
    open a directory and NTFS journals the rename), `writeFileDurably` (temp `*.partial`, flush, rename — the existing
    stale-partial sweep reclaims a cut-off one), `renameDurably`.
  - `desktop/runtime/backup.ts` (local backup and second copy), `desktop/runtime/restore.ts` (restored copy and
    roll-back copy before they replace the live database).
  - `tests/desktop/durable.test.ts` (6 tests): fsync of each file strictly before its rename for the backup, its
    manifest, the second copy and the restore; failed rename keeps the old file and leaves no temp; a cut-off manifest
    is never listed and is swept.

Checked, no defect: API errors (`api/respond.ts`) never return stacks or 5xx internals, transient conflicts / busy /
unavailable answer 503 with Retry-After; logging is structured JSON with a request id per API request, deep
credential redaction, PII masking and stacks only server-side; backups verify integrity, migrations and SHA-256,
rotate by a recent + daily policy, refuse a routine backup on an unknown schema, and a restore verifies the copy,
removes stale WAL/SHM and rolls back a failed upgrade; the setup IPC checks the sender frame.

Results: `tests/desktop/durable.test.ts` + `backup.test.ts` + `upgrade-restore.test.ts` + `backup-schedule.test.ts`
→ **40 passed**.

Deferred: an actual power-cut drill on the installed app (hardware acceptance), and the macOS directory flush path
(runs on the MacBook).

## Phase F — UI/UX (done for what could be confirmed and tested here)

Confirmed issues fixed:
1. **A part-paid QR bill was labelled "QR · unpaid"** in the POS open-orders list (every running QR order was), even with
   two of three guests' shares paid from their phones. `listOrders` now returns `paid` (the payment service's balance
   rule, added exactly; the payment rows themselves are not sent), and the list shows **"Part-paid · ₹X due"** for
   any running bill with money on it. The running order's header at the POS shows the same mark (from the order's own
   payments via the existing `amountDue`). `src/server/services/orders.ts`, `OpenOrdersDialog.tsx`, `CartPanel.tsx`.
2. **The KDS had no new-ticket indicator.** A ticket that arrives while the board is open is now marked "Just in" (and
   counted in a "N new tickets just in" status) until it is accepted or a minute passes; the tickets already there when
   the board opens, or when the station changes, are not. Pure tracker `trackArrivals` / `isJustIn` in
   `src/features/kitchen/kds.ts`; presentation only, the ticket lifecycle is untouched.
3. **A KDS that lost the server said so in a small corner note** and dropped the time it last updated. It now shows a
   full-width "Connection lost" alert (role=alert): the tickets may be out of date, when it last updated, that new
   orders will not appear, the retry interval, and a **Retry now** button; the toolbar keeps "Last updated HH:MM:SS".

Tests: `tests/ui/kitchen-board.test.tsx` (3 new: arrival rules, just-in on a real poll, connection lost → retry),
`tests/ui/pos-open-orders.test.tsx` (+1), `tests/ui/pos-voided-item.test.tsx` (+2), `tests/domain/payment-hardening.test.ts`
(+1, PH5: `paid` exact, pending / failed / refunded excluded, PARTIAL at full amount, no payment rows in the list).
Results: kitchen-board + kitchen-timing → **13 passed**; pos-open-orders + common-qr-ui + pos-voided-item +
payment-hardening → **25 passed**; pos-voided-item after the cart tests → **5 passed**.

Static checks over every file changed on this branch (25 TypeScript files + 2 ops scripts + setup.js): scoped `tsc`
→ **exit 0**; `eslint --no-eslintrc -c .eslintrc.json` → **exit 0**.

Deferred (needs a browser and a person looking at it; not attempted, to avoid unverified cosmetic regressions):
broader visual polish of inventory, procurement (RFQ comparison), reservations calendar, staff / permissions, settings,
backup screens and reports; keyboard-only and screen-reader passes; the new KDS / POS marks seen on a real kitchen
monitor and counter screen.

## Phase G — final development review (2026-10-27)

Full diff `4428e32..feat/production-hardening` reviewed: no change to the release version, no migration, no schema
change, no production configuration; nothing pushed, merged, deployed, installed or published; `%APPDATA%\Aharos`
never opened. `docs/security.md` gained the desktop first-run row.

Final bounded regression (one sequential vitest run, SQLite, this laptop), 26 files:
payment-balance, split-billing, idempotency-refunds, payment-hardening, reservation-concurrency,
reservation-lifecycle, order-ops, guest-journey, reservation-routes, split-billing-routes, mobile-routes, routes,
first-run, edition-boundary, bootstrap, owner-recovery, session-security, durable, backup, upgrade-restore,
backup-schedule, kitchen-board, kitchen-timing, pos-open-orders, common-qr-ui, pos-voided-item
→ **26 files, 320 passed, 0 failed**.

### Status

| Item | Status |
|---|---|
| Financial invariant check + payment race / abuse tests; ops integrity false positives | IMPLEMENTED, VERIFIED (SQLite); PostgreSQL run DEFERRED |
| Desktop first run issues Owner recovery codes | IMPLEMENTED, PARTIALLY VERIFIED (service + bundle; desktop E2E DEFERRED) |
| Reservation slot rule (touching bookings) | IMPLEMENTED, VERIFIED (SQLite, fails on old code); PostgreSQL run DEFERRED |
| Durable backups / second copy / restore | IMPLEMENTED, VERIFIED (call order on Windows); power-cut drill and macOS DEFERRED |
| POS part-paid marks; KDS just-in and connection-lost | IMPLEMENTED, VERIFIED (jsdom); on-screen review DEFERRED |
| Broad visual polish (inventory, procurement, reservations, admin, reports) | DEFERRED |
| Full SQLite suite, PostgreSQL suite, `next build`, web E2E, desktop build + E2E, installer, hardware | DEFERRED to the 16 GB / MacBook machine — not run here, not passes |

### Business decisions required

1. Per-role discount limits / approval (today any `order.discount` holder may discount up to the subtotal).
2. Whether a refund reason is mandatory.
3. Gateway refunds are called inside the database transaction; move out before a live gateway (SBI) is enabled.
4. RFQ: quote-level freight and fixed discounts go onto the PO notes whole even for a partial award.

### External dependencies (unchanged)

Mail provider + verified owner email for email recovery; SBI UPI merchant onboarding; code-signing certificates;
RC.5 version decision before any desktop build.

### Commits (local only, branch `feat/production-hardening`, base `4428e32`)

d17c5d3 payments · cffb583 desktop first-run recovery codes · 43c92a5 reservations · bef38c1 durable backups ·
c6418ff POS / KDS · (this record + docs/security.md: next commit).

---

# Second pass — Batches 1–5 (2026-10-27, continued)

Same worktree and branch; starting HEAD `3576cc9` (the 7 commits above present). Uncommitted on arrival: the same
`scripts/ops/*.mjs` CRLF stat noise (left alone). Machine: 7.7 GB RAM, 0.7–0.9 GB free; 195 GB disk free. Same
resource rule (one sequential vitest run at a time, scoped `tsc`, no build / Playwright / Electron / PostgreSQL).

## Batch 1 — financial integrity (done; details in `financial-integrity.md`)

| Item | Finding | Status |
|---|---|---|
| 1.1 gateway refund inside the DB transaction | CONFIRMED BUG | fixed: GatewayRefund request → gateway outside any tx → books; UNKNOWN / FAILED / retry-when-idempotent / settle-by-hand; VERIFIED (SQLite) |
| 1.2 refund reason | decision default applied | required (3–500 chars) on every refund, shown with who refunded; VERIFIED (SQLite + jsdom) |
| 1.3 per-role discount limits | BUSINESS DECISION REQUIRED | framework + Owner settings API, NOT enforced by default; VERIFIED (SQLite) |
| 1.4 RFQ freight / discount on part awards | CONFIRMED DESIGN RISK | explicit AS_QUOTED / PRORATED / UNRESOLVED; VERIFIED (SQLite); charge columns on POs / bills DEFERRED (decision) |
| 1.5 reconciliation | — | two new integrity rules for gateway refund requests; VERIFIED (SQLite) |
| PostgreSQL migration + suite for the above | — | IMPLEMENTED / NOT VERIFIED on PostgreSQL |

## Batch 2 — operational reliability (done; details in `reliability-findings.md`)

| Item | Finding | Status |
|---|---|---|
| 2.1 QR-order latency / timeout | fixed earlier (073c98a, 2fb5ae2) | VERIFIED (code + 68 tests) |
| 2.2 offline sync | no new defect | VERIFIED by the existing suite (SQLite) |
| 2.3 backup durability | CONFIRMED BUG: orphan copy when the manifest write fails (disk full) | fixed (local + second copy); VERIFIED, test fails on old code |
| 2.4 desktop stability | CONFIRMED GAP: renderer crash left a blank till; main-process rejections unlogged | fixed; guard unit-tested; Electron runtime NOT VERIFIED |
| 2.5 performance | no evidence-backed bottleneck found here | DEFERRED (measure on the stronger machine) |

## Batch 3 — security and data integrity (done; details in `security-parity.md`)

| Item | Status |
|---|---|
| 3.1 PG / SQLite parity | static review; SQLite drift clean; PostgreSQL migration, drift and suite NOT VERIFIED (pending stronger machine) |
| 3.2 authorization of the new endpoints | VERIFIED (tenant / sister-outlet tests); perimeter audit from Phase A stands |
| 3.3 Owner recovery | VERIFIED (25 tests); no bypass added |
| 3.4 reporting reconciliation | reports read confirmed refunds only; PG `db-verify` NOT re-run |

## Batch 4 — product completeness and UI (partly done; details in `ui-ux-review.md`)

Built (jsdom-verified, NOT visually verified): refund reason / By / refunds-needing-a-check panel; RFQ "Raise purchase
orders" confirmation with per-supplier charge decisions; Owner discount-limits card. Deferred: inventory, reservations,
reports drill-down, keyboard / screen-reader / tablet passes, on-screen review.

## Batch 5 — release verification (prepared, NOT executed; `release-readiness.md`)

Exact gate commands (from package.json / ci.yml), the RC.4 → new-schema upgrade rehearsal, Windows and hardware
acceptance procedures, and the readiness matrix. Verdict: not production-ready on this evidence (full suites, PostgreSQL,
builds, E2E, upgrade rehearsal, clean install and hardware all pending).

## Second pass — closing record

Commits on `feat/production-hardening` after `3576cc9` (local only; nothing pushed, merged, deployed, installed or
published; `%APPDATA%\Aharos`, installed RC.1 / RC.4, Vercel, Neon, QR tokens and the release version untouched):
62f9e2a Batch 1 payments / refunds / discount policy / RFQ charges (+ migration) · e74f7f3 Batch 2 backup orphan,
renderer crash reload, rejection logging · fa4984f Batch 3 boundary tests + record · 6265314, 447105a lost-codes
procedure · 63a1f24 Batch 4 RFQ confirmation + discount-limits card · 64fea63 Batch 5 readiness · (this record: next).

Final bounded regression (SQLite, sequential): gateway-refunds, discount-policy, rfq, payment-hardening, ui/rfq,
ui/backoffice-modules, desktop/durable, desktop/shell-policy, auth/session-security, db/decimal-precision →
**10 files, 168 passed, 7 skipped (PostgreSQL-only), 0 failed**. Earlier in the pass: 34 regression files (231 + 253
passed; the 2 failures found were fixed and re-run 48/48), sync + guest 68 passed, backup suites 42 passed, recovery 25
passed. Scoped `tsc` exit 0 and eslint exit 0 over every changed file of each batch.

Decisions still open: enforce the discount limits (and their values); in-place manager PIN approval at the POS;
charge columns on POs / supplier bills; SBI refund idempotency (before `refundIdempotent` is set for `sbi_upi`); the
vendor maintenance tool for a locked-out sole Owner; RC.5 version.

---

# Discount limits enabled (2026-10-27, continued)

Same worktree and branch; starting HEAD `d72b454`. Uncommitted on arrival: the same `scripts/ops/*.mjs` CRLF stat
noise (left alone). Machine: about 1.1 GB RAM free. Resource rule as before (one bounded vitest run at a time, at most 2
workers; scoped `tsc`; no build / Playwright / Electron / PostgreSQL). Installed app, live databases, production
configuration and backups untouched; version unchanged (`1.0.0-rc.4`).

Approved limits: **cashier 5 %, manager 20 %, Owner 100 %** (Owner never limited). Admin / area manager keep the 100 %
that was already proposed (not part of the approval).

| Requirement | What was done | Status |
|---|---|---|
| Enable the existing policy | `orderDiscountPolicy.ts`: no saved row = enforced at `APPROVED_DISCOUNT_LIMITS` (5 / 20 / 100). No migration, no data change; an Owner's saved row still wins | VERIFIED (SQLite) |
| Server-side enforcement / direct API | unchanged guard in the services; `tests/api/discount-policy-routes.test.ts` drives the HTTP routes (403 above the limit, nothing changed) | VERIFIED (SQLite) |
| Stacking, quantity, removal | already guarded (order + line discounts measured together); tests extended to several line discounts and both roles' boundaries | VERIFIED (SQLite) |
| Split billing | **CONFIRMED BYPASS, fixed**: a cashier could move a discounted line onto its own bill (12.5 %) and give the rest a fresh 5 %. A split may not leave either bill above max(source bill's %, person's limit), one paisa of rounding per rounded share | VERIFIED; test fails on the old code |
| Kitchen-voided line removal | **CONFIRMED GAP, fixed**: `removeVoidedItem` did not run the guard (a manager could lift a bill past 20 %) | VERIFIED; test fails on the old code |
| Negative open items | **CONFIRMED BYPASS, fixed**: an open item whose price with add-ons is below zero was a discount without `order.discount` (a captain could add one); refused | VERIFIED; test fails on the old code |
| Concurrent line + order discount | `updateOrderItem` / `removeOrderItem` now take the order's lock like `applyDiscount` | test passes, but SQLite serializes writers anyway: the race this closes is PostgreSQL-only and NOT VERIFIED there |
| Existing orders / history | enabling changes no order, discount or total (snapshot test); a discount above the limit given before stays and may be lowered, not raised | VERIFIED (SQLite) |
| Persists after restart | saved policy read back through a new database client; the default lives in code | VERIFIED (SQLite) |
| Cashier / manager cannot change limits | service: ForbiddenError for cashier, manager and admin (raising their own, or switching off), no row or audit written; route: refused | VERIFIED (SQLite) |
| Higher-approval mechanism | none exists (no manager PIN); nothing enabled. A larger discount is given by a person whose own login covers it | unchanged |
| Owner card | wording: enforced at the approved limits until the Owner changes them | jsdom suites pass; not visually reviewed |

Tests changed to respect the limits (intent kept): `order-ops` T3 (split by a manager), T6 (cashier line discount 12 =
5 %); `qr-transaction` repricing (discount by a manager); `sync/desktop-sync` counter sale (4.50 = 5 % of 90);
`e2e/analytics.spec.ts` ANA-001 and `e2e/finance.spec.ts` FIN-P4-002 (discount by the manager session; E2E NOT RUN).

Results (SQLite, bounded, sequential):
- `discount-policy` + `discount-policy-routes`: 25 passed (20 + 5).
- Related suites, five runs: 10 files 133 passed + 2 failed (the T3 / T6 limit cases above, fixed); 10 files 204 passed +
  2 failed (qr-transaction, split-billing rounding — the rounding allowance was added); rerun of those plus the new files
  4 files 75 passed; 8 files 103 passed + 1 failed (desktop-sync counter sale, fixed; rerun 38 passed); 8 files 99
  passed; 9 files 109 passed. Every failure was fixed and its file re-run green.
- Scoped `tsc` over every changed file: exit 0 (full-project `tsc` ran out of memory at 2 GB, no result).
- `eslint --no-eslintrc -c .eslintrc.json` over every changed file: exit 0 (the plain run fails on the duplicate
  `@next/next` plugin from the parent checkout's config, a worktree artefact).

Not run here: full SQLite suite, PostgreSQL suite (gate 15 now lists the new files), `next build`, web / desktop E2E.
Remaining limitations: external POS imports record the source system's discount as sent; coupons (configured
promotions) are outside the staff limit; an open item's free-entered price has no reference price; no in-place
manager-PIN approval at the POS.
