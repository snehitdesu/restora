# PERFORMANCE_BASELINES

**No fabricated numbers.** This pass did not run `scripts/ops/load-test.mjs`, contention-bench, or k6.

Existing documentation: `docs/performance-and-load-test.md` (from earlier work, not re-executed here).

WS07 additions that affect cost:

- PIN verify: one bcrypt compare per attempt (cost 10), plus a dummy compare when no PIN exists (constant-ish timing).
- Lockout counters: one `StaffPin` row update per failure.
- Terminal `lastSeenAt` throttled to 60 s (same idea as session activity).
- PIN profile list: users with a PIN at that outlet (small).

No claim that the till is "fast enough" without a measured shift.

## E-13 plan (not executed as a load test)

Machine observed 2026-10-31: about 5.3 GB free of 15.4 GB. Do not start a second vitest, `next build`, Electron pack, or k6 while another session is using the machine.

| Check | What it measures | Bound | Needs approval |
|---|---|---|---|
| `tests/perf/guest-order-statements.test.ts` | Prisma operation count for 1-line and 3-line guest orders (budget ≤ 30, then ≤ +5 per extra line) | One vitest file, disposable SQLite | Ran 2026-10-31 14:17: **2 passed / 2**, exit 0 (E-13a). Not a latency or capacity result. |
| `scripts/ops/load-test.mjs` | Request concurrency against a running server | Staging DB, sustained load | Yes |
| Headless Chromium TTFB/LCP from `docs/performance-and-load-test.md` | Guest page paint | Production `next build` + `next start` | Yes |
| PIN bcrypt cost 10 | One compare per attempt | Already described; no new timing run | A micro-benchmark would need approval if it loops thousands of compares |

Success for the statement budget: the existing assertions pass. That does not update the 2026-10-20 latency table and is not a capacity claim.
