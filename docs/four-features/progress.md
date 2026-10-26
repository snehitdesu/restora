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
