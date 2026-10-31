# SESSION_HANDOFF

Read this before continuing. Then `MASTER_STATUS.md`.

## Checkpoint, 31 Oct 2026 (night, 23:30): read this section first

- Checkout `C:\Users\ADMIN\Documents\restora-next`, branch `engineering/mega`, HEAD `2503fb5`. **Nothing committed or
  pushed this session.** All uncommitted work is intended and verified:
  - Earlier batch (see "late" section below): `package.json` `allowScripts`, BUG-05/06 fixes (`src/integrations/{hmac,pos/mock,payment/index,aggregator/index}.ts`),
    D-29 `PaymentDialog.tsx`, their tests, handover docs, `DELIVERY_ARCHITECTURE.md`.
  - New: BUG-07 / D-31. `tests/support/ownDatabase.ts` (a file that runs the unscoped worker tick gets its own fresh,
    migrated SQLite database via `vi.hoisted`); one `vi.hoisted` line in `tests/domain/{scheduled-jobs,payment-recovery,ops-alerts,desktop-edition-background}.test.ts`
    and `tests/ops/infrastructure.test.ts`; regression `tests/config/own-database.test.ts`. No worker API change, no mocks,
    timeouts and assertions unchanged.
  - Docs: `TEST_EVIDENCE.md` E-29…E-35, `BUG_REGISTER.md` BUG-05/06 FIXED + BUG-07, `DECISION_LOG.md` D-31, `RISK_REGISTER.md` R-12.
- Evidence: E-29 BUG-05/06 regressions 23/23. E-30 the four E-23 files pass with the developer env and with
  `PETPOOJA_WEBHOOK_SECRET=""`. E-31 J5 cause demonstrated (~62 ms per active outlet, replenishment). E-32 UI 36/36, tsc 0,
  lint clean. E-33 full suite before D-31: exit 0, 252 files, 2981 passed / 11 skipped. E-34 seeded control (300 outlets):
  HEAD J5 times out, fixed J5 493 ms. **E-35 final full suite: exit 0, 253 files, 2985 passed / 11 skipped / 0 failed, 1062 s.**
- Commit next (only when asked): explicit paths, `git -c user.name=snehitdesu -c user.email=snehitdesu0755@gmail.com commit`.
  Suggested split: (1) BUG-05/06 fix + tests, (2) D-29 PaymentDialog + test, (3) BUG-07 test isolation, (4) docs.
- Remaining blockers (unchanged): PostgreSQL apply (no psql/postgres/Docker; needs approved install; `ownDatabase` is a
  no-op on PG, untested there), React #418 (build + browser + several GB), packaging (no disposable Windows VM/Sandbox),
  hardware (no receipt/KOT printer or drawer). Open: R-12 replenishment cost per outlet for hosted multi-tenant (not this scope).

## Checkpoint, 31 Oct 2026 (late): superseded by the section above

- Checkout: `C:\Users\ADMIN\Documents\restora-next`, branch `engineering/mega`, HEAD `2503fb5`. (The worktree path in
  the older section below is historical.)
- Uncommitted, all intended: `package.json` `allowScripts` (user's earlier approval); BUG-05 fix across the POS,
  payment and aggregator mocks via `devWebhookSecret` (`src/integrations/hmac.ts`); BUG-06 fix (`hmacMatches` refuses a
  blank key); tests `tests/integrations/{pos-mock-secret,mock-webhook-secrets,hmac-blank-secret}.test.ts`; docs
  `TEST_EVIDENCE.md` E-25…E-28, `BUG_REGISTER.md` BUG-05/06, new `DELIVERY_ARCHITECTURE.md`.
- **Nothing above has run in vitest.** Free memory stayed 0.97–1.2 GB (Cursor ~0.9 GB, Chrome ~0.5 GB, both the
  user's). Demonstrations were esbuild bundles + one `node` process (E-25, E-26, E-28). `tsc` not run on this state.
- No commit yet: commit only after the vitest runs below pass. Identity used by earlier commits:
  `git -c user.name=snehitdesu -c user.email=snehitdesu0755@gmail.com commit`, explicit paths only.
- Preserved original E-23 logs: session scratchpad `ad6459e5-…/scratchpad/original-full-run/` (JSON `3183865a7f5730ee`).
- Next, in order, once free memory ≥ 2 GB:
  1. `node node_modules/vitest/vitest.mjs run tests/integrations/pos-mock-secret.test.ts tests/integrations/mock-webhook-secrets.test.ts tests/integrations/hmac-blank-secret.test.ts`
  2. The four E-23 files, one vitest process each, sequentially: `webhook-tenant`, `webhooks-reconciliation`, `flows`,
     `scheduled-jobs`. Then the same four with `PETPOOJA_WEBHOOK_SECRET` explicitly empty in that process only, to prove
     the environment-loading path (not just the synthetic one) is fixed.
  3. J5 (E-27 hypothesis): `scheduled-jobs.test.ts` alone on a fresh file (expect J5 fast); then a scratch vitest config
     that seeds N extra outlets/materials/pending payments before J5 and times each tick phase. Do not raise timeouts
     or drop assertions; if shared-database growth is proven, scope the test's tick, not the product.
  4. UI: `node node_modules/vitest/vitest.mjs run tests/ui/upi-counter-confirmation.test.tsx tests/ui/split-billing.test.tsx tests/ui/components.test.tsx` (D-29 change to `PaymentDialog.tsx`, untested so far).
  5. `tsc --noEmit` (needs ~3 GB with `--max-old-space-size=3072`), lint, then one sequential full suite.
- Scope since 31 Oct (D-28): single-PC Desktop, counter ordering, cash + staff-verified UPI. Checklist rewritten: `docs/handover/coders-cafe-handover-checklist.md`; KDS step corrected in `coders-cafe-hardware-acceptance.md` (D-30).
- Blocked: PostgreSQL (no psql/postgres/Docker; needs an approved local install), #418 (needs build + browser + busy
  server, several GB), packaging (no disposable Windows VM/Sandbox), hardware (no receipt/KOT printer or drawer here).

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
