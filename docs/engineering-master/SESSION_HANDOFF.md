# SESSION_HANDOFF

Read this before continuing. Then `MASTER_STATUS.md`.

## Branch / tree

- Branch: `engineering/mega`
- Worktree: `C:\Users\cheta\Documents\restora-worktrees\mega-engineering`
- Base: `8b4e7f9` (same as RC.5). Do not rebase onto or merge RC.5 without authorization.
- Do not `prisma generate` while vitest is running (Windows DLL lock). One vitest at a time.

## Product change to know about

Shared-till PIN login is **in the tree**:

- Schema/migration `20261102100000_staff_pin_terminals` (SQLite + PG)
- Server `src/server/auth/staffPin.ts`
- API `src/app/api/auth/pin/[[...path]]/route.ts`
- UI `/lock`, POS Lock, DiscountDialog approval, Account → Security PIN, Staff → PIN, Settings → Terminals
- Tests `tests/auth/staff-pin.test.ts`, `tests/ui/pin-lock.test.tsx`, `tests/api/route-perimeter.test.ts`, `tests/auth/clock-skew.test.ts`
- Docs `docs/staff-pin-login.md`

`validateSession` now **revokes** on absolute expiry (clock-skew).

## Security (this session)

- `package.json` `overrides`: `postcss` 8.5.32, `deepmerge-ts` 8.0.2. Next stays 15.5.28, Zod 3.25.76, Prisma 6.19.3.
- `npm audit --omit=dev`: **6 → 1** (Zod GHSA-mrhx-c7xc-m3w5). Plan: `docs/engineering-master/ZOD4_MIGRATION.md`. Residual: R-10.
- `assertJsonBounds` runs before Zod on staff, guest, auth, login, POS normalize (including Petpooja), payment/aggregator parsers, and the Resend webhook (`src/server/api/jsonBounds.ts`). E-17: **35 passed**.
- `prisma/prisma/headed-lock.db` was the E-16 scratch database (Prisma resolves `file:` URLs from the schema directory). Inspected, deleted, not committed. Nested `*.db` is gitignored.
- `EXPECTED_MIGRATION` is `20261102100000_staff_pin_terminals` (readiness was still naming the previous migration).
- Do not `npm audit fix --force`.

## Evidence this batch

E-08 **173 passed**. E-10 **122 passed, 1 skipped** (POSIX path case on Windows). E-14 bounds+pin-lock **49**. E-15 override load. E-16 headed unenrolled `/lock` on `127.0.0.1:3999` against `prisma/headed-lock.db`, then the server was stopped and that file deleted.

## Commits

None. HEAD is still `8b4e7f9`. The author name and email in the latest request are still placeholders, so no commit was attempted. Staged set remains the PIN batch. Plan is in `IMPLEMENTATION_PLAN.md`.

## Manual acceptance

E-21 is a user-performed pass, not an automated test. See `TEST_EVIDENCE.md`. `prisma/pin-accept.db` is kept. The `next dev` server on port 4017 was stopped after those notes. Credentials remain in gitignored `prisma/pin-accept-run.json`; do not paste that file into chat.

## Not done

PostgreSQL apply (`psql` missing; plan in `IMPLEMENTATION_PLAN.md`). Browser repeats of lockout, a locked `/pos` with the cookie still stored, and a second browser after revoke. E-22 covers those three on SQLite through the route handlers. E-13 load/latency, packaged desktop, merge, Zod 4. React #418 remains unresolved; no new reproduction in this worktree.

## Commands that last passed

```
npx vitest run tests/api/json-bounds.test.ts   # with guest, webhook, razorpay, pin-lock: 49
npx vitest run <E-08 files>                    # 173
npx vitest run tests/desktop                   # 122 passed, 1 skipped
npx prisma validate                            # both schemas, dummy DATABASE_URL
```

## Constraints (verbatim)

Do not merge, rebase, force-push, deploy, or modify production. Do not alter protected RC.1 data. Do not run production migrations. Never store plaintext PINs. Do not claim SBI UPI is live. Do not fabricate tests.
