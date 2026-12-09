# Owner Dashboard — Implementation Status

Branch: claude/dazzling-bell-c3n8xz. Baseline commit: 0b830964f17f6f14498cda76d80724f932dbfe92.

## Baseline (untouched code, before any change)
- Command: `npm test` (runs `scripts/ensure-sqlite-client.mjs` then `vitest run`).
- Exit code: 0.
- Test files: 325 passed, 1 skipped (326).
- Tests: 3830 passed, 13 skipped (3843). Failed: 0. Timed out: 0.
- Two "timed out" log lines are simulated gateway-failure log entries from payment tests, not test timeouts.
- Full log: scratchpad `baseline-vitest.log`.
- Working tree after install and test: clean (`git status --short` empty).

## Increment 1 — pure calculation layer (done)
- `src/domain/dashboardHeadlines.ts`: AOV (SD-4 as amended by SD-15), coverage ratio and classification on unrounded values (SD-58), display rounding, same-weekday change, trailing weekday average with eligibility (SD-2, SD-10 stage one), H3 collected-against-billed with completeness (SD-57, SD-61).
- `tests/domain/dashboard-headlines.test.ts`: 40 tests, all passing. Expected values hand-computed.
- Typecheck: `npx tsc --noEmit` exit 0.
- Existing analytics, reports and `salesSummary` are unchanged.

## Increment 2 — backend (done, 2026-11-21/22)
- S-2 resolved: `dashboard.owner` permission; `rbac.EXPLICIT_GRANT_ONLY` stops "ALL except ..." roles inheriting it.
  OWNER (ALL) and ADMIN (explicit grant) hold it; AREA_MANAGER and outlet roles do not. ADMIN's grant is a product
  decision not confirmed by a spec text: one line in rbac.ts to change.
- V-14 established, not assumed: SALE_CONSUMPTION rows are NOT reliably linked to orders (soft sourceType/sourceId, no
  relation; recordSaleConsumption can write "ORDER" with no id; unmapped catch-up points at an UnmappedSale aggregate).
  H2 coverage therefore reads OrderItem.lineCost, never the ledger. Evidence: tests/domain/v14-sale-consumption-linkage.
- services/ownerDashboard.ts (H1 + same-weekday comparison + trailing average from latest DayClose revisions, AOV, H2,
  H3) and GET /api/analytics/owner-headlines (dashboard.owner; foreign outlet 404).
- Tests: owner-dashboard-service 12 (hand-computed), owner-dashboard-rbac + routes 29, v14 3.

## Moved onto the shipping UI line (2026-11-22)
The branch had been started from origin/main; the redesigned UI (and the counter-batch exe) is on
release/counter-batch. Work continues on `feat/owner-dashboard-1a` = release/counter-batch (3c8e48f) + dc8fb54
(calculations) + 6cc71ad (backend). Re-verified there: 221/221 across dashboard, RBAC pins, route sweep and the
tenant-scope ratchet; typecheck clean.

## Increment 3 — /dashboard owner view (uncommitted, 2026-11-22)
- `src/features/dashboard/OwnerHeadlines.tsx`: "Owner view · today" for holders of dashboard.owner (Owner, Admin):
  net sales (same-weekday comparison and 4-week average, or the reason there is none), AOV ("No paying orders" when
  none), recipe coverage with its state, collected vs billed ("Incomplete" withholds the gap). As-of time and day
  state, Refresh, loading placeholder (aria-busy), load error with retry, failed refresh keeps the last figures,
  "No sales yet today", incomplete-data note. 1 / 2 / 4 columns by width.
- `/dashboard`: the owner view replaces the operations "Net sales today" and "Average order value" tiles for Owner /
  Admin (the operations AOV is tax-inclusive over all settled orders; two different AOVs on one screen would mislead).
  Other roles are unchanged. This settles the AOV mismatch noted below for the dashboard; reports are unchanged.
- `src/components/charts/Charts.tsx`: Recharts 3 `accessibilityLayer={false}` on the three charts. The chart sits in an
  aria-hidden wrapper (the figcaption is the accessible summary) but its surface was keyboard-focusable: axe
  aria-hidden-focus (serious), found by the browser check below; present since 343282d.

### Evidence (existing results, not re-run)
- UI: tests/ui/owner-headlines.test.tsx 11/11; tests/ui/dashboard-widgets.test.tsx 6/6 (after the chart change).
- Backend / permissions on the new base: 221/221 (dashboard, RBAC pins, route sweep, tenant-scope ratchet).
- Typecheck clean.
- Full suite on this branch: stopped by the OS for low memory after 272 of 357 test files, all passing; NOT a
  complete run. Last complete run of the base (release/counter-batch 3c8e48f): 4240 passed, 0 failed.
- Browser (dev server, disposable e2e database, demo seed, real sign-in form; temporary spec deleted after use), 8/8:
  - Owner at 1440 / 820 / 390 px: owner view present, 4 / 2 / 1 columns, no horizontal scroll; one AOV on screen.
  - Admin sees it; Area manager and outlet Manager do not and keep the operations tiles.
  - API over HTTP: anonymous 401; Owner and Admin 200; Area manager 403; Manager 403 (own and other outlet);
    unknown outlet 404; missing outletId 422. Cross-organization isolation: owner-dashboard-routes / -service tests.
  - Refresh: a failed refresh shows "Refresh failed", keeps the figures and the as-of time; the next refresh clears
    it; a failed first load shows an error, the rest of the page renders, Refresh recovers.
  - axe (WCAG 2.0/2.1 A, AA): no serious or critical violations after the chart fix.

### Findings from verification, resolved (Owner agreed the proposals, 2026-11-22)
- F1 Recipe coverage basis: the covered value counted lines before refunds while H1 net sales subtracts them, so
  refunds inflated coverage above 100% (browser check on demo data: 102.6% "Complete"). Now both sides are before
  refunds: coverage = covered value / today's sales before refunds (gross minus discounts), exposed as h2.soldValue.
  It cannot exceed 100%. Test: a fully costed 100 order with 50 refunded reads exactly 100% (old basis about 190%).
  The existing scenario moves from 535 / 560 = 95.5% to 535 / 580 = 92.2% (still PARTIAL).
- F2 Same-weekday comparison while today is open compared part of today with a whole earlier day. Now, while today
  is open, each earlier same-weekday day (comparison and 4-week average) counts only up to the same time of its
  business day (h1.basis SAME_TIME, shown as "vs same time on ..."); once today is closed, whole days (FULL_DAY).
  Test: today 200 by 13:30 vs last week 100 by 13:30 (+100%) while open; vs the whole 400 (-50%) once closed.
- Route: outletId limited to 64 characters. Dashboard: the "this time yesterday" baseline is no longer queried for
  Owner / Admin (its tiles are hidden for them).

### Further improvements
- Each owner card opens the detail behind it: Net sales -> Reports / Day summary, Recipe coverage -> Recipes,
  Collected vs billed -> Finance / Payments.
- AlertStrip (dashboard alerts): the title keeps a 12rem minimum width, so on a phone the actions wrap under it instead
  of squeezing it into a narrow column (seen at 390 px in the browser check).

### Evidence after these changes
- tests/domain/owner-dashboard-service.test.ts 14/14 (2 new: F1, F2); tests/ui/owner-headlines.test.tsx 11/11 (new
  wording and links); typecheck clean.
- Full suite completed without repeating passed work: the stopped run passed 272 files; the remaining 91 files plus the
  12 files covering code changed since were run separately: 102 files passed, 1 skipped, 0 failed (799 tests passed,
  2 skipped). Together: every test file of the branch has passed.

## Paper test: PASSED (2026-11-22)
Status: **PASSED.** The Owner printed KOT, proforma bill and tax invoice on the EPSON TM-T88V with the
release/counter-batch exe and reported the output as excellent (recorded in docs/printing-owner-2026-11-22.md,
commit e20e6d4).

## Where this work lives (worktree note, 2026-11-22)
- Authoritative: `C:\Users\cheta\Documents\restora-worktrees\signin-timing`, branch `feat/owner-dashboard-1a`,
  HEAD e20e6d4 (= release/counter-batch 3c8e48f + dc8fb54, 6cc71ad, b472e85, 4854d03, e20e6d4). Slice 1B / 1C are
  uncommitted changes in this worktree.
- `restora-worktrees/owner-dashboard` (branch `claude/dazzling-bell-c3n8xz`, HEAD b06e7ab) is where Slice 1A was
  started from origin/main. Its two commits were re-applied onto release/counter-batch as dc8fb54 / 6cc71ad (see
  "Moved onto the shipping UI line"). It is clean, has no 1B / 1C work, and was not changed.

## Desktop build with the Slice 1A owner view (2026-11-22)
Built from feat/owner-dashboard-1a at e20e6d4 into `dist-desktop-owner/` (isolated from dist-desktop-batch):
44/44 packaged-app checks, Google sign-in on, secret scan clean.
Setup SHA-256 0c72d4b38b4d53e423ee127d81a48ea66a59ad46d2ea7554ee66f010e2ecdc26,
Portable SHA-256 ba0fd1e9c1d6f2e4f1a7f3bab2b20719b18433aeca5d2b8cb43835a3ad5b742c.

## Slice 1B and 1C: specification NOT recovered (2026-11-22)
Searched: this file and all repository docs (every worktree), git history on all branches, every local Claude Code
transcript, and the Owner's claude.ai artifacts. The Owner Product Specification (SD-1 to SD-64, Phase 1 sections
2-7) that Slice 1A cites was never committed; the session that had it ran in the cloud and is not on this PC.

What is known (confirmed evidence, not a specification):
- The original status recorded "Slice 1B schema and UI, Slice 1C schema and UI": both add a schema change and a UI.
- Slice 1A's rules leave a hook for an operating calendar: `PastDay.plannedClosure` ("Planned closure from the
  operating calendar") and the zero-sales exclusion "before the calendar exists (SD-10 stage one)". No calendar or
  closure model exists.
- `PastDay.incompleteData` ("Known incomplete data for the day") has no source.
- No sales-target model exists; "dashboard targets" appears only in the Owner's 2026-11-22 brief.

Missing, needed from the Owner: the SD items and Phase 1 sections for 1B and 1C (purpose, data, permissions, UI,
acceptance criteria), or approval of the proposal below.

### ENGINEERING PROPOSAL, APPROVED by the Owner on 2026-11-22 (NOT the original specification)
The Owner approved building 1B = operating calendar and 1C = daily sales targets as proposed below. They remain an
engineering proposal: if the original SD items surface, they take precedence and this work is reconciled to them.
- 1B Operating calendar (SD-10 stage two), strongest evidence: per-outlet planned closures (date, reason) in a new
  additive table; managed by Owner / Admin / outlet Manager (outlet.manage), audited, validated (no duplicates,
  business-date format, not in a closed day's past without a reason); the owner view then excludes planned closures
  from the 4-week average and says "closed (reason)" instead of "not closed" for the comparison day.
- 1C Daily sales targets, weakest evidence (only the Owner's brief): per-outlet target by weekday with optional
  date overrides; Owner / Admin set them (dashboard.owner), audited; the owner view shows net sales against the
  target to the same time of day while the day is open, and against the full target once it is closed.
- Alternative 1C (evidence: the unused incompleteData flag): marking a business day's data as incomplete (for
  example a POS outage) so that day is left out of comparisons with its reason.

## Slice 1B — operating calendar (built 2026-11-22, uncommitted; approved engineering proposal)
- Schema: new table `OutletClosure` (organizationId, outletId, businessDate, reason, createdById, createdAt), unique
  (outletId, businessDate). Migration `20261122130000_owner_calendar_targets` (SQLite + PostgreSQL, additive only:
  two new tables and indexes, no existing table or row touched). EXPECTED_MIGRATION and the hosted-migrate pins moved.
- Service `src/server/services/operatingCalendar.ts`: list (outlet.manage or dashboard.owner), add a day or a range of
  up to 62 days (outlet.manage), remove (outlet.manage). Safe to retry: a day already closed is reported, never
  duplicated. Audited: CREATE with the dates and reason, VOID with what was removed.
- Deviation from the proposal (stricter): a day on which the outlet has a settled order is refused outright, with the
  dates named, instead of "allowed with a reason". A planned closure on a trading day would contradict the sales.
- API: `GET/POST /api/master/closures`, `DELETE /api/master/closures/:id`.
- Owner view: a planned closure is excluded from the 4-week average as "Planned closure: <reason>"; when last week's
  same day was a planned closure the comparison says so (state PLANNED_CLOSURE) and it is not counted as missing data;
  today's planned closure is stated with a link to the calendar.
- Screen: Settings → Operating calendar (`/settings/closures`), upcoming and earlier lists, add (range, reason),
  remove with confirmation. Read-only for an owner-view user without outlet.manage.

## Slice 1C — daily sales targets (built 2026-11-22, uncommitted; approved engineering proposal)
- Schema: new table `OutletSalesTarget` (organizationId, outletId, key "dow:0..6" | "date:YYYY-MM-DD", amount
  MONEY(14,2) on PostgreSQL, updatedById, timestamps), unique (outletId, key). Same migration as 1B.
- Service `src/server/services/salesTargets.ts`: read and save need dashboard.owner (Owner, Admin; not Area manager,
  Manager or Cashier). Positive, at most 2 decimals; null removes; a date override wins over the weekday. Saving the
  same values writes nothing; each real change is audited (UPDATE, before / after of the changed keys only).
- API: `GET/PATCH /api/master/sales-targets`.
- Pure rules `targetProgress` and `targetPace` in `src/domain/dashboardHeadlines.ts`; owner view field `target` (NONE,
  or SET with target, achieved = H1 net sales, pct, remaining, met, source DATE/WEEKDAY, pace).
- Same time of day, as in the approved proposal (an earlier draft of this build left it out; corrected): while today
  is open, `pace.expectedByNow` = the day's target x the share of a whole day's net sales that earlier same weekdays had
  made by this time of day (sum of same-time sales / sum of full-day sales, kept within 0..1). Only real days count,
  with the 4-week average's rules: closed, not a planned closure, with sales. Fewer than 3 such days ->
  INSUFFICIENT_DATA and no expected figure ("not enough history (n of 3 ...)"). Once today is closed -> FINAL: the
  whole target applies. The pace is derived from recorded sales; it is labelled "Expected by now", never a forecast
  of the day's total.
- Screens: Settings → Sales targets (`/settings/sales-targets`): seven weekday fields (Monday first), date targets
  list, add / remove a date target. Owner view: a target strip under the four cards with an accessible progress bar and,
  while open, an "Expected by now ... ahead / behind" line with a marker on the bar; with no target it only offers a
  link to set one (no figure invented).

### Focused evidence (exit 0 each; output in the session)
Latest result per file (a file rerun after a change is listed with its later result):
- tests/domain/operating-calendar.test.ts + tests/domain/dashboard-headlines.test.ts: 49 passed.
- tests/ui/operating-calendar-ui.test.tsx (5, incl. remove with confirmation -> one DELETE) + tests/ui/owner-headlines.test.tsx: 16 passed.
- tests/domain/sales-targets.test.ts (incl. pace rules and pace from real earlier days): 14 passed.
- tests/ui/sales-targets-ui.test.tsx (incl. pace line and marker): 7 passed.
- tests/ui/owner-headlines.test.tsx (incl. planned closure today with no sales; 1A + 1B + 1C from one response): 13 passed.
- tests/api/owner-calendar-targets-routes.test.ts: 401 / 403 / 404 / 422 and cross-organization, both slices: passed (with the 24 above).
- tests/ui/owner-settings-access.test.ts (new; 11 real roles x both pages): 12 passed.
- tests/domain/owner-business-day-boundary.test.ts (new; day starting 04:00): 3 passed.
- tests/security/tenant-scope-static.test.ts after annotating the one upsert-by-unique-key: 2 passed.
- tests/security, tests/ui/logic, route-gating, hosted-migrate, route-perimeter: 144 passed.
- tests/db/decimal-precision.test.ts: failed on its pinned Decimal count (148) because OutletSalesTarget.amount is a new
  MONEY field; pin moved to 149 (the rule, every Decimal classified with an explicit precision, unchanged); then passed.
  desktop-prisma-boundary, hosted-package, hosted-prisma-config: passed.
- Migration check: all 46 SQLite migrations applied to a scratch database, `prisma migrate diff` against the schema:
  "No difference detected" (exit 0). PostgreSQL migration generated by `prisma migrate diff`; not applied to a live
  PostgreSQL here (none available outside the protected test VM).
- `npx tsc --noEmit`: no errors.
- Full suite: one earlier run was started too early and stopped at 79 of 368 files (all 79 passed, no summary, no exit
  code; log kept at restora-worktrees/owner-1bc-full-suite-INTERRUPTED-2026-11-22.log). It is not counted as evidence.

## Remote owner access (separate architectural milestone, not part of 1B / 1C)
The desktop app keeps its sales in its local SQLite database. Cloud Sync only pulls online orders down to a linked
desktop; nothing pushes desktop sales up (docs/cloud-sync-status.md). The phone apps are off in the desktop edition
because a phone cannot reach the desktop's 127.0.0.1 server. A remote owner phone therefore cannot show desktop
figures today. Needed: (1) a desktop-to-cloud push, at least of daily owner figures (read-only, idempotent,
per-device credential, tenant-scoped); (2) the hosted restaurant live in production; (3) an owner phone screen (an
installable web app first; a store app later if needed). Until then the owner view is on the desktop Dashboard.

## Release qualification (2026-11-22)
Full record outside the repository: `C:\Users\cheta\Documents\RESTORA-Qualification\owner-dashboard-2026-11-22\QUALIFICATION_REPORT.md`
(logs, screenshots, scripts). Qualified tree fingerprint `19dfbd155a2abf35` (HEAD e20e6d4 + the 1B/1C changes).
- Full suite once: 369 files passed, 1 skipped; 4,398 tests passed, 13 skipped; 0 failed; exit 0. `tsc --noEmit` exit 0.
- Running app (production build, demo users): owner/admin sign-in, the four headline cards, closures (add, repeat add,
  remove with confirmation, history, trading day refused), weekday targets, date override, pace line, 390 px layout,
  Manager / Cashier refused on pages and API: PASS. Comparison and pace **with numbers** were not reached on screen (no
  closed days in the demo data); they are covered by tests on SQLite and PostgreSQL.
- SQLite (desktop migrator): 143/143 existing tables identical after the upgrade; the previous build refuses the
  upgraded database; the pre-migration backup verifies and recovers to an identical database.
- PostgreSQL 16.14 (disposable cluster): 14/14 migration checks (no existing row changed, types, indexes, triggers, no
  drift, idempotent re-deploy); Owner Dashboard tests on PostgreSQL 79/79.
- Desktop build `1.0.0-rc.6.owner.20261122.19dfbd15` (Setup SHA-256 1834381d…b499b70a): packaged verifier 44/44;
  owner features in the packaged exe 15/15. Clean-machine install, physical print with this build and restore through
  the app menu: NOT VERIFIED.
- **Owner decision (2026-11-22): closures are changed by remove and add for this release; no edit action.** The audit
  history stays complete: each removal writes VOID with the removed date and reason, each add writes CREATE, and the
  audit log is append-only by database trigger.
- Known minor items, not fixed in this release: the closures screen splits "Coming up / Earlier" by calendar date, not
  business date (00:00–04:00 display only); the shared "Not available" page nests a second `<main>` (pre-existing).

## Not yet done
- AOV mismatch: `salesSummary.aov` in `analytics.ts` is tax-inclusive and before-refund; the dashboard uses the new pure function instead. The existing report is left unchanged (no silent change).
- Slice 1A: done and committed on feat/owner-dashboard-1a; it ships with the next exe build.
- Slice 1B and 1C: built as the approved engineering proposal (above) and committed after the Owner's review of the
  release qualification (below). Not pushed. Not installed at Coders' Cafe.
- The original SD specification for 1B / 1C is still missing; reconcile if it is found.
