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

## Not yet done
- AOV mismatch: `salesSummary.aov` in `analytics.ts` is tax-inclusive and before-refund; the dashboard uses the new pure function instead. The existing report is left unchanged (no silent change).
- ADMIN permission inheritance (S-2): not implemented.
- V-14 (SD-59 attribution on synthetic data): not run.
- Query service, Slice 1A UI, Slice 1B schema and UI, Slice 1C schema and UI: not started.
