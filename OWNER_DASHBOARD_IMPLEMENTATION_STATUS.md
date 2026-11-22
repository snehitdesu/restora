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

## Not yet done
- AOV mismatch: `salesSummary.aov` in `analytics.ts` is tax-inclusive and before-refund; the dashboard uses the new pure function instead. The existing report is left unchanged (no silent change).
- Slice 1A: done and committed on feat/owner-dashboard-1a; it ships with the next exe build.
- Slice 1B and 1C: not started.
