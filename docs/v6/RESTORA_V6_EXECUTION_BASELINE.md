# RESTORA V6 execution baseline

Recorded 2026-11-14 at 01:51 IST, at the start of the "ultimate autonomous engineering execution" prompt. These are
**observations made in this session**, unless a line is marked *historical*.

## Repository

| Item | Observed |
|---|---|
| Worktree (authorized development worktree) | `C:\Users\cheta\Documents\restora-worktrees\mega-engineering` |
| Protected checkout (not touched) | `C:\Users\cheta\Documents\restora` at `26aad68` [`fix/windows-release-gates`] |
| Branch | `feat/password-recovery` |
| HEAD | `c326db8` docs(v6): Better Auth assessment (6b gate A) |
| Commits ahead of `origin/feat/password-recovery` | 12, all local (no push authorized) |
| Historical V6 commits | `fb89305` (Stage 0/1 docs), `1a682d4` (inc 1 business day), `24659fe` (3b/3c spec), `90eec0f` (inc 2 tokens), `42b810b` (inc 3 KOT counter), `955eff3` (6b queued), `c326db8` (6b gate A). All present |
| Uncommitted work | Increment 3b: 9 modified files (`schema.prisma`, `escpos.ts`, `readiness.ts`, `integrationHooks.ts`, `kot.ts`, `orderOps.ts`, `orders.ts`, `printing.ts`, KOT spec) and 6 new (`domain/kotPrint.ts`, migration `20261114100000_kot_round` for both providers, `tests/db/kot-print.test.ts`, `tests/integrations/kot-print.test.ts`, `tests/support/printFixtures.ts`). Reviewed in this session: coherent, no stray edits |
| Git identity | Not configured in the worktree; commits use `GIT_AUTHOR_*`/`GIT_COMMITTER_*` copied from the previous commit |

## Runtime

| Item | Version |
|---|---|
| Node / npm | 24.22.1 / 11.19.1 |
| Next.js / React | 15.5.28 / 19.0.8 |
| Prisma | ^6.2.1 (SQLite schema `prisma/schema.prisma`; PostgreSQL migrations `prisma/postgres/migrations`) |
| Electron | 44.5.1 |
| Vitest / Playwright / TypeScript | ^2.1.8 / ^1.63.0 / ^5.7.3 |
| Password hashing | bcryptjs ^2.4.3 |
| Better Auth | **not installed** |

## Databases and migrations

- SQLite: 47 entries in `prisma/migrations`; PostgreSQL: 37 in `prisma/postgres/migrations` (the PostgreSQL line starts later).
- Latest migration (both): `20261114100000_kot_round` (uncommitted, 3b). `EXPECTED_MIGRATION` in `src/server/ops/readiness.ts` points at it.
- PostgreSQL: no system install. Tests use the RestoraTestVM `pg-native` binaries **read-only**, with a disposable data directory in the job temp folder that is deleted afterwards (`/tmp/tmp.K7RTOGJFBA/pg-run.v2.sh`). The VM folder itself is never modified.

## Tests

- 248 vitest files under `tests/`, 48 Playwright specs under `e2e/`.
- Full SQLite suite ~15–25 min, PostgreSQL subset (172 files) ~15 min, production build + Playwright ~30 min.

## Increment 3b verification found in the job temp folder (ran 2026-11-14 00:47–01:45, before this session)

| Check | Result |
|---|---|
| `npx tsc --noEmit -p .` | exit 0 (empty log) |
| Pure 3b tests | 24/24 passed |
| DB 3b tests (SQLite) | 13/13 passed |
| Full SQLite suite | 291 files passed, 1 skipped; **3,570 passed**, 13 skipped, 0 failed |
| PostgreSQL 16 (172 files) | 171 passed, 1 skipped; **2,473 passed**, 54 skipped, 0 failed; server shut down cleanly |
| `npm run build` | exit 0 |
| Playwright | **running** at baseline time (started 01:45; at test 70 when observed) |

## Resources

- Free RAM at baseline: **2.86 GB** (floor for heavy runs: 4 GB). The Playwright run above holds ~1 GB.
- Other node processes: desktop-commander MCP servers and Cursor helpers (not touched).

## Known open defects at baseline (historical, carried from the tracker)

- ACC-D4: intermittent React #418 on `/staff/roster` in the PostgreSQL browser run (increment 9).
- OBS-V6-01: commit-time serialization conflicts that `runInTx` retries successfully are logged as `db_error`.
- SEC-V6-01: `scope.ts` claims RLS that does not exist (increment 4).
- B-11: Cashier holds `finance.view` (increment 5).

## External / environment limits

- No printer hardware; no provider credentials (Razorpay, SBI, Zomato, Swiggy, messaging); no clean Windows VM in use;
  no code-signing certificate; `gh` CLI not installed. See `RESTORA_V6_EXTERNAL_DEPENDENCIES.md`.
