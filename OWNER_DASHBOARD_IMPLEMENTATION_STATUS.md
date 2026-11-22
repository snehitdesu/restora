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

## Not yet done
- AOV mismatch: `salesSummary.aov` in `analytics.ts` is tax-inclusive and before-refund; the dashboard uses the new pure function instead. The existing report is left unchanged (no silent change).
- Slice 1A UI on /dashboard (headline cards, loading / error / incomplete / empty states, as-of time, Refresh,
  mobile layout, accessibility) and its UI tests.
- Full suite on feat/owner-dashboard-1a, then commit.
- Slice 1B and 1C: not started.
