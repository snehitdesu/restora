# RESTORA V6 implementation plan

The order follows the prompt's stages, adjusted only where the code makes it necessary. The adjustments:

- **Stage 4 is brought forward** to start alongside Stages 2 and 3. Its work is half-built and uncommitted, so it is at
  risk while it stays uncommitted.
- **D-1 (business day) is handled first**, because it changes the token migration before that migration is committed.

## Increment backlog (in execution order)

| # | Increment | Stage | Priority | Done when |
|---|---|---|---|---|
| 1 | Business day: `businessDayStartsAt` default 00:00 (D-1); `domain/time` and `token` share one function; `businessDay.ts` honours the field | 2 / 4 | P0 | Domain tests pass on both providers |
| 2 | Token feature completion: POS, search, tracking, reports, sync wire; tests (section 4 of the test strategy); rewrite the TOK-GAP tests; `ORDER_TOKEN_NUMBERING_SPECIFICATION.md` | 4 | P1 | P0 token criteria L2 + L3 + L4 |
| 3 | KOT counter concurrency on PostgreSQL, including SERIALIZABLE round-sends. If retries are excessive, move the counter increment to a separate short transaction for KOT only (KOT numbers may then have gaps on rollback, which is acceptable for KOT; tokens stay transactional) | 4 | P0 | 20 + 20 concurrent, no failures |
| 4 | Fix the `scope.ts` RLS comment; static tenant-scope test | 2 | P0 | Test in the suite |
| 5 | B-11 Cashier least privilege | 3 | P0 | Cashier 403 matrix; till flow green |
| 6 | Hosted first-run / setup routes review; recovery-code redeem browser test | 3 | P0 | Browser test |
| 7 | Payment hardening: concurrent cashiers (PostgreSQL), split rounding property tests | 5 | P0 | Tests |
| 8 | Bill and receipt template editor (spec, models, renderer, A4, admin page, snapshots) | 6 | P1 | Template criteria |
| 9 | ACC-D4 Roster investigation (non-minified PostgreSQL build, loop) | 8 | P1 | Root cause + regression |
| 10 | Forecasting | 7 | P1 | Forecast criteria |
| 11 | UNVERIFIED rows → browser tests (B-21 and the inventory list) | 7 / 8 / 9 / 14 | P1 | Rows promoted |
| 12 | B-17 not-found handling | 14 | P1 | Route sweep |
| 13 | Growth reversal checks (coupon / loyalty / referral on refund) | 9 | P1 | Tests |
| 14 | Durable exports + external cron design (code; activation needs the Owner) | 12 | P1 | Tests with a storage double |
| 15 | Razorpay adapter re-enable behind sandbox (D-2); aggregator pipeline hardening | 10 | P2 | Contract tests; sandbox once keys exist |
| 16 | Desktop Cloud Mode + sync v2 (own design docs first) | 11 | P1 | `DESKTOP_CLOUD_ACCEPTANCE.md` |
| 17 | Hardware checklist refresh | 13 | P2 | Checklist |
| 18 | Final testing, readiness, handover | 16 / 17 | — | Reports |

## Commit policy

- One focused commit per increment, authored with the env-var identity copied from the previous commit (the git
  config is not changed).
- No push, merge or deploy without the Owner's explicit authorization.
- The 5 unpushed commits plus the V6 commits stay local until the Owner authorizes a push.
