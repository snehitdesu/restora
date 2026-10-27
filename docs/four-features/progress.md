# Four-feature expansion — durable progress log

Worktree `.claude/worktrees/four-features`, branch `feat/four-features`, base `ec655bc` (1.0.0-rc.4).
Safety: no push / merge / deploy / install; live `%APPDATA%\Aharos` never opened; tests use `prisma/test-<pid>.db`,
PG scratch clusters under the session scratchpad, desktop runs a mkdtemp `AHAROS_DATA_DIR`.

Status words: PASS / FAIL / BLOCKED / NOT RUN.

## Machine constraints (2026-10-27)

- 7.9 GB RAM, ~0.8 GB free with editors + other sessions open. `next build` needs ~3 GB → web/desktop build and every
  E2E that depends on it are BLOCKED on this machine until memory is freed or another machine is used.
- Vitest is run one file / small batch at a time with `NODE_OPTIONS=--max-old-space-size=1024`.

## Phase 1 — split billing

- 2026-10-27 start: Phase 1 was NOT committed (worktree still at ec655bc, 42 status entries). `scripts/ops/*.mjs`
  show as modified but are EOL-only (LF on disk, `core.autocrlf=true`) — never staged.
- Added `B4` domain tests: per-rate tax across split bills, split → merge back (no new tickets, one invoice), two tills
  splitting the same line at once, split racing a whole-bill payment, merge racing a payment on the folded bill.
  SQLite: split-billing.test.ts 28/28 PASS.
- Precision audit of `_sum` money aggregates on SQLite (1.4):
  - DEFECT (proven by failing test): petty-cash balance guard compared the float `_sum` — ₹0.70 + ₹0.10 summed to
    0.7999999999999999 and refused spending the exact ₹0.80. Fixed in `finance.ts pettyBalanceTx` (2 dp), `-0` display
    normalised. Regression test in `tests/domain/finance.test.ts`.
  - Loyalty net value (`loyalty.ts orderNetValue`) rounded to 2 dp before points are floored.
  - Reviewed, safe (already rounded to 2 dp before compare/display): drawer expected cash, daily closing, money desk,
    payment refund caps (row reads), reports/analytics (display, rounded).
- Share-label uniqueness: kept app-enforced (order lock + SERIALIZABLE + in-tx check). A partial unique index
  (`WHERE status='SUCCESS'`) cannot be expressed in the Prisma schema, so `migrate diff` drift checks would report it
  and every regenerate would try to drop it. Covered by E4/E5 race tests on SQLite and PostgreSQL.
- Committed `a6d0a76` (local). Browser E2E SPLIT-001..003 and desktop E2E: NOT RUN (build needs ~3 GB; ~0.8 GB free).
  PG: split-billing + finance + split routes + order-ops 66/66 PASS (fresh scratch cluster).

## Phase 2 — reservations

- Migration `20261029100000_reservation_lifecycle` (SQLite + PG, additive): Reservation guestName, guestPhone,
  durationMins (default 90, so existing bookings keep their 90-minute hold), staffNotes, source, arrivedAt, seatedAt,
  completedAt, cancelledAt, noShowAt, cancelReason, lateNotifiedAt; Outlet reservationDurationMins (90),
  reservationGraceMins (15). EXPECTED_MIGRATION bumped. No new Decimal fields. Drift: SQLite and PG `migrate diff` empty.
- Service: ARRIVED state (BOOKED/CONFIRMED -> ARRIVED -> SEATED; ARRIVED can be cancelled, not no-showed); per-booking
  duration for overlap + slot locks; seating re-locks from the moment the party sits down; `updateReservation`
  (reschedule time / duration / table / party / guest details atomically with slot moves; optimistic `expectedUpdatedAt`
  -> 409); `seatWalkIn`; waitlist promotion records source WAITLIST + name/phone (no bookkeeping note any more);
  `getReservationHistory` (audit trail + guest's other bookings); per-outlet duration / grace settings (outlet.manage);
  `runReservationLateCheck` on every worker tick: compare-and-set `lateNotifiedAt`, one RESERVATION notification
  ("Guest running late"), never changes status; ignores bookings > 12 h old.
- Permissions: CASHIER gains `reservation.manage` (approved). Tests that asserted "a cashier may not" notify the waitlist
  now assert KITCHEN / STORE may not (floor-extras W6, floor-routes).
- Unchanged rule kept: staff may mark a booking no-show at any time (existing test no-shows a future booking); only an
  ARRIVED guest cannot be a no-show.
- UI: Day / Upcoming / Late / History views, list + per-table day timeline (bookings that run past midnight shown with →),
  late banner + badge, check-in, Edit (reschedule) with version, walk-in dialog, cancel reason, history dialog,
  settings dialog for managers.
- Tests: tests/domain/reservation-lifecycle.test.ts (24), tests/api/reservation-routes.test.ts (4), UI 5 (2 new);
  SQLite 24/24 + routes 4/4; PG lifecycle + concurrency 28/28, Phase 2 PG batch 98/1 skip after one TEST fix (a
  five-way race asserted "exactly one" for windows that do not all overlap — PG legitimately let two through).
  Regression batch (41 files touching reservations / scheduler / notifications / RBAC): 896 pass, 3 skip, 0 fail.
- E2E written, NOT RUN: e2e/reservations.spec.ts RES-002..004; e2e/guests.spec.ts RES-001 updated for the new screen.
- Committed `afb806d` (local).

## Phase 3 — replenishment

- DEFECT (proven by failing test B4b): ledger quantity sums used SQLite's float `_sum`; 0.1 + 0.2 − 0.3 read 5.55e-17,
  so stock counted down to exactly zero was neither OUT_OF_STOCK nor CRITICAL (NORMAL priority), `negativeStock`
  could report a −2.8e-17 "anomaly", stock-count book quantities were frozen as "0.30000000000000004", and
  `assertAvailable` could refuse issuing / wasting the exact remainder (0.7 + 0.1 < 0.8). Fixed with
  `inventory.sumQty` (4 dp, the ledger's precision) in currentQuantity, departmentQuantity, stockByOutlet,
  negativeStock, the weighted-average prior balance, the stock-count freeze and the reorder engine.
  Reviewed, display-only (not changed): analytics, departmentCosting, expiry, stockLabels, productionWorksheet.
- Migration `20261030100000_replenishment_alerts` (additive): VendorMaterial minOrderQty / orderMultiple (Decimal
  QTY 16,4; null = no rule) and table ReplenishmentAlert (unique outlet + material). Decimal count 126 → 128 (both
  assertions). SQLite + PG drift empty.
- Engine (`planLine`): supplier minimum then multiple, in the ORDER unit; not applied when the purchase unit does not
  convert (SUPPLIER_RULES_NOT_APPLIED, never guessed); ABOVE_PAR + `overParBy` whenever packs / minimum / multiple push
  the order above par (4 dp rounding alone does not); `expectedDelivery` = asOf + lead time; supplierRules on the row.
  Reserved / committed stock: RESTORA has no reservation concept for raw materials — not applicable.
- Alerts (`replenishmentAlerts.ts`): hourly per outlet (JobRun claim on local "YYYY-MM-DDTHH"), one REPLENISHMENT
  notification per outlet per run (purchase.create: owner / manager / store), new → told, worse → told "(worse)",
  better → remembered, snooze (1–168 h) quiet until it ends (reminded once) or priority rises above the snoozed one,
  covered by stock / an incoming PO / an indent → RESOLVED silently, back → told. Manual "Check now".
  The morning OPS_ALERTS no longer sends the threshold LOW_STOCK message (it kept vendor dues): the same shortage is
  never told twice. ops-alerts A1/A2 tests updated accordingly (explained in their header).
- Auto draft indents: NOT implemented (approved default OFF; manual raise from the reorder screen works and is tested).
- UI: reorder rows show supplier rules, "N kg above par", estimate line (run-out date, delivery date, "low confidence"
  for short history, "no usage history" when none), below-minimum warning on edited quantities; Alerts tab (snooze
  4 h / 1 day, unsnooze, Check now; read-only without purchase.create); vendor link form has minimum / multiple.
- Tests: tests/domain/replenishment-alerts.test.ts (17), reorder B4b, tests/api/replenishment-routes.test.ts (1),
  UI +3. SQLite: Phase 3 files PASS; regression batch (63 files on inventory / procurement / notifications /
  scheduler): 829 pass, 2 skip, 0 fail. PG: replenishment + reorder + reorder-concurrency + ops-alerts + routes +
  decimal + finance: 96 pass + decimal 16/1 skip after the count fix.
- Committed `a3b1e63` (local).

## Phase 4 — supplier RFQ

- Migration `20261031100000_supplier_rfq` (additive, DDL generated by `prisma migrate diff` for both engines; no drops):
  Rfq, RfqLine, RfqSupplier, RfqQuote, RfqQuoteLine, RfqAward; PurchaseOrder.rfqId. 14 new Decimal fields (QTY / RATE /
  MONEY / PCT) → 142. SQLite + PG drift empty.
- Service `rfq.ts`: create (manual / REORDER source, Idempotency-Key required), from an APPROVED indent (one open RFQ per
  indent, lines copied), edit (lines DRAFT only), invite ACTIVE suppliers only, issue (needs lines + suppliers, deadline
  not passed), record sharing by hand (export / print never marks shared), declined, quotes (invited suppliers, units
  must convert via resolveUnit, price > 0 at ≤ 6 dp, tax / discount 0–100, quote discount ≤ value, partial offers,
  revisions in place, idempotent), comparison (landed = net after line discount + tax + freight share − quote discount
  share, per base unit; lowest awardable marked, nothing chosen; expired / non-ACTIVE not awardable), award
  (purchase.approve; per line, partial, several suppliers; ≤ offered; > requested or expired only with flag + reason;
  one transaction; second concurrent award refused), convert (one DRAFT PO per supplier via createPurchaseOrderInTx,
  key rfq:<id>:<vendor>, all-or-nothing, replay / race returns the same POs; indent must still be APPROVED, then closed;
  freight / quote discount noted on the PO), cancel (reason; after award purchase.approve; refused while live POs).
  CSV export via domain/csv (formula-injection safe), audited as EXPORT.
- Limitation: quote-level freight / discount are written on the PO's notes, not as PO lines (the PO model has no
  charge lines; the supplier bill records them). Supplier-specific purchasing restrictions: not implemented (optional).
- UI: Purchasing › Quotations (nav + ProcureNav), list, new request dialog, detail (request / suppliers & quotes /
  compare & award tabs), print (window.print), CSV export per supplier, shared / declined, quote dialog, award panel
  (approvers only), raise POs, cancel with reason.
- Tests: tests/domain/rfq.test.ts 15 (SQLite PASS; PG 31/1 skip with decimal), tests/api/rfq-routes.test.ts 2,
  tests/ui/rfq.test.tsx 4. Procurement / nav / auth / sync regression batch 53 files: 1131 pass, 6 skip, 0 fail.
  Two test expectations corrected (not service bugs): the lowest PRICE was not the lowest LANDED cost (tax + freight),
  and re-posting a GRN is a no-op rather than an error (stock checked not doubled).
- Committed `e12f53c` (local).

## Phase 5 — integration and release verification (IN PROGRESS, 2026-10-27)

- Full SQLite regression (4 serial shards, `--max-old-space-size=1536`): shards 1–3 PASS — 177 files, 2,268 tests
  passed, 10 skipped, 0 failed. Shard 4: NOT RUN TO COMPLETION — the background run was stopped by Claude Code's
  memory-pressure guard (~0.6 GB free on the machine). Not restarted automatically; needs a go-ahead / more free RAM.
  Command: `bash <scratchpad>/fullsqlite.sh` (vitest run --shard=N/4, one at a time).
- Written, NOT YET RUN: tests/integration/restaurant-day.test.ts (steps 1–34: RFQ purchase → GRN → reservation →
  order → KOT → equal shares + ack print (simulated printer) → one invoice → stock once → partial refund + credit note
  → SALES_VS_PAYMENTS reconciliation → wastage → replenishment alert once → daily closing → verified backup → restart
  → restore into a separate folder: integrity, foreign keys, identical footprint).
- Written, NOT YET RUN: scripts/ops/rc5-upgrade-rehearsal.ts — RC.4 → RC.5 upgrade on a COPY of the Phase 0 live-DB
  scratch copy (refuses %APPDATA%\Aharos sources; prints counts only).
- Uncommitted: removal of an unused helper in rfq.ts; the two files above.
- Reviewed (5.8): every new exported service checks permissions (directly or via its loader); new POSTs go through the
  router's CSRF origin check; no new log line carries guest / supplier data; RFQ CSV via domain/csv (formula guard),
  filename sanitised; worker tick (alerts, late guests) runs on desktop via startWorker().
- BLOCKED on this machine (needs ~3 GB free RAM): next build, browser E2E (SPLIT-001..003, RES-001..004 + full suite),
  desktop build / package / desktop E2E, RC.5 packaging. Clean-Windows acceptance: BLOCKED (no VM). Epson USB paper and
  cash drawer: HARDWARE NOT TESTED.
- Remaining after the above: full PostgreSQL regression (sharded, fresh DB per shard), final readiness report.

### Phase 5 resume (2026-10-27, second session)

Start: ~790 MB free, no test workers / PostgreSQL left running. Every job ran alone under a guard (abort once if free
RAM < 200 MB for 15 s; never retried).

1. SQLite shard 4: PASS — 58 files, 560 passed, 1 skipped, 0 failed (min free 549 MB).
   Shard coverage check: tests/integration/restaurant-day.test.ts was created while shards 1–2 were already running,
   so shards 1–2 were cut from a 234-file list and shards 3–4 from 235 (vitest shards by sha1 of the path).
   Reconstructed and confirmed from the logs: tests/desktop/print-agent.test.ts (7 tests) ran in shards 2 AND 3; the new
   integration file ran in none (run separately below); every other file ran once.
   Full SQLite regression, unique: 234 files, 2,821 passed, 11 skipped, 0 failed (+ the integration file: 235 files).
   (The shard-3 "restaurant-day" line is the older tests/qa/restaurant-day.test.ts.)
2. Restaurant-day integration (SQLite): PASS 7/7. Five implied claims made explicit and re-run (PASS 7/7, with
   tests/qa/restaurant-day 3/3): booking SEATED then COMPLETED, KOT SERVED, the share-1 acknowledgment is one RECEIPT
   print job, cash share recorded ₹600 tendered for its exact amount (change ₹75), exactly one REPLENISHMENT
   notification. Not run on PostgreSQL (shard 4 below did not reach it).
3. RC.4 → new schema rehearsal: PASS. Source: a further copy of the Phase 0 scratch copy (sha256 c5ef772d…,
   integrity ok, WAL, 33/33 migrations, head 20261027100000_windows_printing). Result: 4 pending → applied
   (split_bill_shares, reservation_lifecycle, replenishment_alerts, supplier_rfq); verified pre-migration backup;
   every table's row count unchanged; integrity ok; 0 foreign-key problems; 7 new tables; outlet defaults 90 / 15 on
   1/1 outlet; second start applies nothing and takes no backup; 37 applied, 0 pending; backup verifies (33 migrations,
   1 organization); reservations / reorder / RFQ / alerts services read the upgraded copy; source unchanged.
   Limitation: that database has 0 reservations and 0 vendor-material links, so the new column defaults on existing
   booking / supplier rows were not exercised by real data (the SQL defaults are covered by the migration tests).
4. Full PostgreSQL regression (scratch cluster, port 55521, fresh DB per shard): INCOMPLETE.
   - Shard 1 PASS: 57 files + 2 skipped, 577 passed, 50 skipped, 0 failed.
   - Shard 2 PASS: 59 files, 1,007 passed, 1 skipped, 0 failed.
   - Shard 3 PASS: 58 files + 1 skipped, 623 passed, 20 skipped, 0 failed.
   - Shard 4 NOT COMPLETED: at 07:49:23 a PostgreSQL backend died with Windows status 0xC0000142 (process could not
     initialise — memory pressure); the postmaster reset and then shut down ("startup process failure"); the running
     test (ops-alerts A4) failed on "connection forcibly closed" (10054) — environmental, not an assertion; Claude Code's
     memory-pressure guard then stopped the job. 25 files had reported before the crash. Not retried.
   - SQLite Prisma client restored afterwards (provider sqlite); no postgres / vitest processes left.
5. Static checks: `tsc --noEmit` first found 1 error in the new integration test (`method` string vs the payment
   method union in saveDailyReconciliation) → cast, then exit 0 (re-run after the last edit: exit 0). ESLint
   (`--no-eslintrc -c .eslintrc.json` over src, tests/integration, the rehearsal script): exit 0, no findings.
   Drift: SQLite `migrate diff` empty; PostgreSQL `migrate diff` (scratch cluster shadow DB) empty; regenerated
   prisma/postgres/schema.prisma identical to the committed one; EXPECTED_MIGRATION = head = 20261031100000_supplier_rfq.
   Memory: during tsc free RAM fell to 11 MB (guard did not trip: no 3 consecutive samples under 200 MB).
6. Review before commit: rfqAbilities had no callers (removed). Rehearsal script now also refuses a work dir inside
   %APPDATA%\Aharos; both refusals checked with non-existent paths (exit 2; live folder listing unchanged).
   Integration + RFQ suites re-run after the edits: 22/22 PASS. The 10 scripts/ops/*.mjs LF conversions stay
   uncommitted (local vite CRLF workaround, `git diff --ignore-cr-at-eol` empty).

Build / E2E decision: NOT RUN — BLOCKED. Free RAM stayed 0.1–1.0 GB all session (7.9 GB total), tsc alone drove it to
11 MB and the PostgreSQL shard crashed from memory pressure; `next build` needs ~3 GB. Running it would only produce a
memory failure. Procedure for a 16 GB machine: docs/four-features/verification-procedure.md.

Release readiness: NOT READY. Outstanding: PostgreSQL shard 4 (incl. the integration day on PG), web build, browser
E2E (SPLIT-001..003, RES-001..004 + full), desktop build / verify / E2E, RC.5 version decision + packaging, rehearsal on
an RC.4 copy with bookings and supplier links, clean-Windows install, Epson printer + cash drawer.
