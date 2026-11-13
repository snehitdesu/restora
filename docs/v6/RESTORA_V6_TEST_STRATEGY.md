# RESTORA V6 test strategy

## 1. Suites that exist (2026-11-13 results, `41fc796`)

| Suite | Command | Last result |
|---|---|---|
| Vitest (SQLite) | `npm test` | 3,453 passed / 0 failed / 13 skipped (286 files), ~18 min |
| Vitest (PostgreSQL 16) | `npm run test:pg` with `DATABASE_URL` to a disposable PostgreSQL | 3,354 / 0 / 112 skipped |
| Browser (SQLite, production build) | `npm run e2e` | 158 / 158, ~22.5 min |
| Browser (PostgreSQL build) | same with the PostgreSQL client | 157 / 1 failed (ACC-D4) |
| Acceptance (Coders' Cafe 30 steps) | `npm run e2e:acceptance` | 7 / 7 |
| Desktop E2E | `npm run desktop:build && npm run desktop:e2e` | 15 / 15 |
| Type check / lint | `npx tsc --noEmit`, `next lint` | clean |

## 2. Rules

- **Resources.**
  - Check free RAM (≥ 4 GB) before any build or suite; never kill processes.
  - One heavy suite at a time.
  - Targeted files during development; full suites only at Stage 16.
- **Databases.**
  - Disposable only: per-run SQLite files; PostgreSQL from the approved `RestoraTestVM` binaries (read-only use) with
    the data directory in a temp folder, on `127.0.0.1:55434`, deleted afterwards.
  - After a PostgreSQL run, regenerate the SQLite client (`node scripts/prisma-generate-for-target.mjs`) and rebuild
    `.next` if it was built against PostgreSQL.
- **Evidence.**
  - Record the exact command, exit code, totals, skips and failures in the tracker.
  - Never weaken an assertion to pass.
  - GAP tests that recorded missing features (TOK-GAP-*) are **rewritten into real acceptance tests** when the feature
    lands, not deleted silently.

## 3. New coverage by stage

| Stage | Tests to author |
|---|---|
| 2 | Business-day function across providers (D-1); static tenant-scope guard test; isolation tests for counters |
| 3 | Cashier 403 matrix (finance routes); cashier till-day browser flow still green; golden permissions diff |
| 4 | `tests/domain/token.test.ts` (business date, DST-free zones, boundary, format, parse). `tests/db/order-token.test.ts`: draft gets no token; cancel retires; rounds keep it; split shares it; settle-only gets one; rollback leaves no gap on SQLite; two orgs in parallel; 50 concurrent. `tests/db/kot-concurrency.test.ts` extended with concurrent round-sends. TOK-GAP-1..3 rewritten. Browser: token on POS, KDS and receipt; search "T17" |
| 5 | Concurrent cashiers on one order (PostgreSQL); split rounding property test; duplicate webhook |
| 6 | Renderer snapshot tests for 58 / 80 / A4; malicious text (ESC bytes, HTML); historical reproduction; browser editor flow |
| 7 | Forecast on synthetic history with a known answer; insufficient-data path; override audit |
| 11 | Sync protocol tests (duplicate op, conflict, restart, revocation, backlog) |
| 12 | Job claim across two instances; export survives restart (storage double) |

## 4. Final (Stage 16)

All of section 1, plus the new suites, on a frozen commit. Results are recorded in `PRODUCTION_READINESS_REPORT.md`.
