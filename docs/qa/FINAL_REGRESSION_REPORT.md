# Final regression report

| | |
|---|---|
| Date | 2026-11-16 (technical-qualification session, second pass) |
| Tree | `engineering/mega` @ `0e847bc` + uncommitted working tree (AUTH-03..08, AUTH-06 guard, T1 keyed rate-limit keys, CI / verify additions) |
| Machine | Development PC, Windows 11, Node 24.20.0, 0.69–0.94 GB free of 7.69 GB, no PostgreSQL / Docker |
| Engine | SQLite (vitest default; `fileParallelism: false`, one database per vitest process) |
| Verdict | **Full SQLite vitest suite green on the current tree: 326 / 326 files, 3,829 passed, 13 skipped, 0 failed** (after one timeout fix, below). ESLint clean. `tsc`, `next build`, PostgreSQL and browser runs **NOT RUN here** (memory / no PostgreSQL) → CI |

## 1. Vitest, by group (each a separate foreground `npx vitest run <dirs> --reporter=dot`, sequential)

Logs: session scratchpad `vt-*.log` (not committed).

| Run | Files | Passed | Skipped | Failed | Exit | Duration |
|---|---|---|---|---|---|---|
| `tests/api` | 46 | 446 | 0 | 0 | 0 | 290 s |
| `tests/config tests/security tests/sync` | 15 | 142 | 0 | 0 | 0 | 64 s |
| `tests/domain` | 111 | 1,327 | 1 | 0 | 0 | 479 s |
| `tests/ui tests/integrations tests/integration` | 71 | 791 | 0 | 0 | 0 | 401 s |
| `tests/acceptance docs e2e perf qa site support src` | 7 | 50 | 0 | 0 | 0 | 70 s |
| `tests/desktop tests/db tests/ops` | 51 (1 file skipped: PostgreSQL-only) | 444 | 12 | 0 | 0 | 447 s |
| `tests/auth` (re-run after the fix) | 25 | 629 | 0 | 0 | 0 | 418 s |
| **Total** | **326** | **3,829** | **13** | **0** | | |

File coverage check: `tests/**/*.test.ts(x)` = 326 files; every file was in one of the runs above. The 13 skips are
the PostgreSQL-only suite and conditional skips that predate this session (same count as the earlier full run:
321 files / 3,790 passed / 13 skipped; +5 files from AUTH-06 / T1 work).

### Failure found and fixed

| Test | Symptom | Root cause | Fix |
|---|---|---|---|
| `tests/auth/session-security.test.ts` › "re-auth requires a session and is rate limited per user" | First `tests/auth` run: `Test timed out in 20000ms` (1 failed / 628 passed) | The test performs 31 deliberate wrong-password re-auths; each is a scrypt verification at AUTH-06 parameters (`ln=15, r=8, p=3`) plus decoy. Alone on this PC it took **17.8 s**; under full-group load it exceeded the 20 s default. Not caused by the T1 HMAC change (microseconds per call) | Explicit 60 s timeout on that test with a comment. Assertions unchanged. File re-run 48/48; group re-run 629/629 |

No test was deleted, skipped or weakened.

## 2. Other checks on this tree

| Check | Command | Result |
|---|---|---|
| ESLint (full) | `npm run lint` (`next lint`, ESLint 8.57.1) | Exit 0, "No ESLint warnings or errors" (deprecation notice for `next lint` only) |
| SQLite drift | `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url <scratch> --exit-code` | Exit 0, "No difference detected" |
| Dependency audit | `npm audit --omit=dev --audit-level=high` | Exit 1: 1 high (`zod` 3.25.76, GHSA-mrhx-c7xc-m3w5). Mitigated; see `docs/release/TECHNICAL_QUALIFICATION_BASELINE.md` §5 |
| Desktop backup rehearsal | `npx tsx scripts/ops/desktop-backup-rehearsal.ts <new scratch folder>` | Exit 0, REHEARSAL PASSED |
| `verify-package.ts` edits | `esbuild` syntax + file-scoped `tsc --noEmit --skipLibCheck --strict` | Exit 0 / exit 0 (not a substitute for the full `tsc`) |

## 3. Not run here

| Item | Reason | Where |
|---|---|---|
| `tsc --noEmit -p .` (full) | Needs ≥ 3 GB free; PC has < 1 GB | CI `sqlite` + `postgres` (16, 17) jobs |
| `next build` | Same | CI `sqlite`, `web-e2e`, `web-e2e-postgres`, `desktop` |
| PostgreSQL 16 / 17 suites | No PostgreSQL; install not authorized | CI `postgres` matrix (17 added this session) |
| Browser E2E | Needs a production build | CI `web-e2e`, `web-e2e-postgres` |
| Packaged desktop | Needs build + package | CI `desktop` (+ NSIS artifact added this session) |
