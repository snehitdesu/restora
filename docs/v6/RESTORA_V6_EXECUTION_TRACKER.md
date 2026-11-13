# RESTORA V6 execution tracker

Updated 2026-11-13.

| Stage | Work item | Pri | Status | Code | Tests authored | Tests executed | Browser | Blockers / approvals |
|---|---|---|---|---|---|---|---|---|
| 0 | Environment + interrupted-work recovery | — | Verified | — | — | — | — | — |
| 1 | Inventory, architecture, plans (11 docs in `docs/v6/`) | — | Implemented | — | — | — | — | Owner review of decisions D-1..D-3 |
| 2 | Business day unification (D-1) — increment 1 | P0 | Verified (automated, SQLite + PostgreSQL) | Yes | Yes (2 files, 53 tests) | Yes | No (no screen flow yet) | Owner-approved 2026-11-13; spec `BUSINESS_DAY_SPECIFICATION.md` |
| 2 | Tenant-scope comment fix + static test (SEC-V6-01) | P0 | Ready | — | — | — | — | — |
| 3b | KOT Printing Intelligence & Readability (approved 2026-11-13; spec written, defects KOT-D1..D5 identified) | P1 | Not started (after increment 2 commit) | — | — | — | — | Physical print needs printer hardware (increment 17) |
| 3c | Printer-aware print architecture, 58 mm + 80 mm (approved 2026-11-13; recorded, KOT spec §8) | P1 | Not started. Depends on: increment 2 commit → 3b → 3c; feeds increment 8 (templates) and 17 (hardware) | — | — | — | — | No printer package without approval; physical print needs devices (B-20) |
| 3 | Cashier least privilege (B-11) | P0 | Investigating | — | — | — | — | — |
| 3 | Hosted Owner (B-01) | P0 | Blocked by owner approval | — | — | — | — | Owner runs the bootstrap |
| 4 | Customer token | P1 | In progress (uncommitted code recovered) | Partial | No | No | No | RAM ≥ 4 GB for tests |
| 4 | Per-outlet KOT counter (ACC-D3) | P0 | In progress (uncommitted) | Yes | No | No | — | PostgreSQL run (approved) |
| 6 | Bill / receipt template editor | P1 | Not started | — | — | — | — | — |
| 7 | Forecasting | P1 | Not started | — | — | — | — | — |
| 8 | Roster ACC-D4 | P1 | Not started | — | — | — | — | PostgreSQL build (approved) |
| 10 | Razorpay / SBI / Zomato / Swiggy | P2 | Blocked by external dependency (live); internal work not started | — | — | — | — | Register |
| 11 | Desktop Cloud Mode + sync | P1 | Not started | — | — | — | — | — |
| 12 | Durable exports / jobs / backups | P1 | Not started | — | — | — | — | Storage + scheduler (Owner) |
| 13 | Hardware | P2 | Blocked (hardware) | — | — | — | — | Devices |
| 16 | Fable sessions | — | Blocked (people) | — | — | — | — | Owner runs them |

## Evidence log

| Date | Check | Command | Result |
|---|---|---|---|
| 2026-11-13 | Free RAM before work | `Get-CimInstance Win32_OperatingSystem` | 3.84 GB: below floor; nothing run |
| 2026-11-13 | Increment 1 type check | `npx tsc --noEmit` | exit 0 |
| 2026-11-13 | Increment 1 new tests (SQLite) | `vitest run tests/domain/business-day-calendar.test.ts tests/db/business-day-rules.test.ts tests/db/token-business-day.test.ts` | 37 + 16 + 9 passed |
| 2026-11-13 | Increment 1 regression, 117 affected files (SQLite) | `vitest run <117 files>` | exit 0: 117 files, 1,972 passed, 7 skipped |
| 2026-11-13 | PostgreSQL 16 (disposable, RestoraTestVM binaries read-only) migrations | `migrate deploy`, `migrate status`, `migrate diff --from-migrations` | applied; up to date; "No difference detected" |
| 2026-11-13 | Same 117 files on PostgreSQL | `TEST_DATABASE_URL=… vitest run <117 files>` | exit 1: 115 files passed, 1 skipped (desktop-only), 1,933 tests passed, 45 skipped, **1 failed: TOK-GAP-3**, a GAP test asserting the old shared `kot_number_seq` defect; it fails because the uncommitted per-outlet KOT counter fixes ACC-D3. To be rewritten in the token increment. All business-day tests passed on PostgreSQL |
| 2026-11-13 | KOT printing inspection (work item 3b) | read `kot.ts`, `printing.ts`, `escpos.ts`, `html.ts`, `orders.ts`, `cart.ts` | KOT-D1 no grouping (1 printed line per order line); KOT-D2 no round marking; KOT-D3 no void print after cancel; KOT-D4 layout; KOT-D5 non-ASCII dropped. Rounds already get separate KOTs |
| 2026-11-13 | Scope addition recorded: 58 / 80 mm printer support and printer-aware architecture (3c) | plan, acceptance criteria, inventory, tracker, KOT spec §8 | Recorded only; no code changed. Order confirmed by the user: increment 2 verification and commit → 3b (consolidation + readability) → 3c, each separately reviewable |
