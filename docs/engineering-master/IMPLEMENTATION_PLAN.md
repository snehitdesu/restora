# IMPLEMENTATION_PLAN

Executed this pass, not a backlog of hope.

## Done

1. Inspect isolated worktree; baseline tsc; E-02/E-03/E-04.
2. WS07 design (terminal-bound PIN, user-bound bcrypt, lockout, one-shot discount approval, password step-up untouched).
3. Schema + both-engine migrations (additive).
4. Server (`staffPin.ts`, session fields, discountGuardTx, staff access-loss hooks, pin router, rate limits, audit actions).
5. Tests S-01…S-17 (`staff-pin.test.ts`); fix two test assertions.
6. UI: `PinLockScreen`, `/lock`, POS Lock, DiscountDialog approval, SecurityPanel PIN, Staff PIN dialog, Settings → Terminals.
7. `tests/ui/pin-lock.test.tsx`; `docs/staff-pin-login.md`; security.md row.
8. Route perimeter + clock-skew tests; revoke-on-absolute-expiry.
9. Engineering-master pack.
10. Security root-cause of the six `npm audit --omit=dev` advisories (PostCSS/Next, Zod, Prisma/`deepmerge-ts`).
11. In-major remediations: `overrides` `postcss@8.5.32` + `deepmerge-ts@8.0.2`; array `.max()` on previously unbounded request schemas; `ZOD4_MIGRATION.md`. Audit 6 → 1 (Zod 3 residual). No Next 16 / Zod 4 / Prisma 7. No `audit fix --force`.
12. Evidence re-runs E-05 (157), E-06 (31 + SQLite `migrate diff` empty), E-07 (83).
13. `assertJsonBounds` before Zod. `EXPECTED_MIGRATION` aligned to the staff-PIN migration. E-08 (173), E-10 (122/1 skip), override load (E-15), headed unenrolled `/lock` (E-16).

## Commit plan (2026-10-31, reviewed again)

No commit has been created. HEAD is still `8b4e7f9`. The approved author name and email are blank, so they are not an identity. Do not invent one, copy `snehitdesu`, or retry `git commit` until both are supplied. Then use `git -c user.name=… -c user.email=… commit` once per group. Do not `git add -A`. Do not push.

`git diff --cached --check` exited 0. `git check-ignore` does not match `prisma/migrations/20261102100000_staff_pin_terminals/migration.sql` (exit 1). The staged set does not import `jsonBounds` and does not contain a database or a plaintext PIN column (`StaffPin.pinHash` only).

Discount approval in that set does not change the 2026-10-27 limits (cashier 5%, manager 20%, admin / area manager 100%, Owner unlimited, `APPROVED_DISCOUNT_LIMITS`). It only consumes a one-shot PIN approval for `order.discount` when the caller's own limit would refuse the change. Refunds and voids stay on password step-up. That scope is already D-12. The modifier `.max(20)` hunk shares `orders.ts` and stays in this commit.

| Commit | Paths | Why this boundary |
|---|---|---|
| 1. Staff PIN | The files already staged (35 paths) | Coherent without the unstaged bounds work. Readiness expects the staff-PIN migration in this set. |
| 2. JSON bounds and overrides | Unstaged `.gitignore`, `package.json`, `package-lock.json`, login, `authBody`, guest router, router, growth route, inventory route, aggregator, payment, UPI emulator, POS mock, finance, messaging, `pos.ts`, production, recipe, plus untracked `src/server/api/jsonBounds.ts` and `tests/api/json-bounds.test.ts` | Importers do not compile if `jsonBounds.ts` is omitted. They do not require the PIN feature. |
| 3. Engineering record | Untracked `docs/engineering-master/` | After 1 and 2, or in the same sitting once authorship exists. |

## Next (priority, still this mission if a later session continues)

1. Create the three commits above once an author name and email are explicitly approved.
2. Headed enrolled-till PIN (procedure below). Unenrolled `/lock` is E-16.
3. E-13 load or production-build measurement only with approval. The statement-count file may run alone.
4. Zod 4 only with owner approval (`ZOD4_MIGRATION.md`).
5. Do not merge.

## Headed enrolled PIN

Previous Cursor browser refusal, exact: a click on “Sign in with your password” was rejected with “The browser click action attempts to interact with an external sign-in link, which is outside the authorized local security remediation and testing mission.”

A later local Playwright run was also refused: “Author identity is not yet provided and automated browser acceptance is blocked by instructions to prepare manual steps instead.” That command was not retried. The lock-screen link itself is same-origin `/login`, not an external identity provider.

A fresh server is now waiting for manual acceptance (E-20): `http://127.0.0.1:4017`, database `prisma/pin-accept.db` inside this worktree. No observations have been reported yet.

### Manual observations (E-21, user-performed)

The user completed a guided pass and reported: enrollment, wrong-PIN rejection, correct-PIN unlocking, staff switching with the order kept, and disabled-staff removal worked. After revoking Test Till 1, `/lock` showed “This device is not set up as a till” and offered password sign-in.

Not reported, and therefore not treated as passed: lockout after repeated wrong PINs, visiting a protected route while locked, and revoke ending a session that was still open in another browser.

`prisma/pin-accept.db` is kept. The acceptance server is stopped.

1. Owner signs in with a password. Expected: a session cookie, no PIN involved.
2. Owner confirms the password again for terminal settings (step-up `settings.manage`) and enrolls this browser. Expected: an httpOnly terminal cookie; the terminal list shows the new name; the database stores a hash, not the raw token.
3. Each synthetic staff member sets a PIN from Account → Security after their own password. Expected: weak PINs refused; audit rows contain length, not the PIN.
4. Lock the till. Expected: the session cookie is cleared; `/pos` redirects to `/login`; `/lock` lists names and roles, not email addresses.
5. Enter a wrong PIN once. Expected: one uniform refusal, no echo of the PIN.
6. Enter the cashier's PIN. Expected: `/pos` shows that cashier's name.
7. Create or open an order, lock, then unlock as the manager. Expected: the same order is still open.
8. Deactivate the cashier, return to `/lock`. Expected: that name is gone.
9. Revoke the terminal and reload `/lock`. Expected: “This device is not set up as a till.”
10. Read audit actions. Expected: `PIN_SET`, `PIN_LOGIN`, `PIN_FAILED` as applicable, and no PIN, hash, or recovery secret in the text.

Server scenarios already covered by `tests/auth/staff-pin.test.ts` (S-01–S-14, S-16, S-17) and jsdom `tests/ui/pin-lock.test.tsx` are not a substitute for steps 4–7 in a real browser.

## PostgreSQL (blocked until tools exist)

Checked once on 2026-10-31: `psql` is not on PATH. Do not install from this batch.

When an owner approves installation, the scope is PostgreSQL 16 on this machine only, data directory `C:\Users\cheta\Documents\restora-worktrees\mega-engineering\.pg-pin-accept` (gitignored), listen `127.0.0.1` on an unused port, database name `restora_pin_accept_20261031_mega`. No production role or password in the repo.

Then, and only then:

```
initdb -D .pg-pin-accept -U pinaccept --auth=trust --encoding=UTF8
pg_ctl -D .pg-pin-accept -o "-h 127.0.0.1 -p <free-port>" start
createdb -h 127.0.0.1 -p <free-port> -U pinaccept restora_pin_accept_20261031_mega
$env:DATABASE_URL = "postgresql://pinaccept@127.0.0.1:<free-port>/restora_pin_accept_20261031_mega"
npx prisma migrate deploy --schema prisma/postgres/schema.prisma
$env:TEST_DATABASE_URL = $env:DATABASE_URL
node node_modules/vitest/vitest.mjs run tests/auth/staff-pin.test.ts
```

Confirm the vitest log says the PostgreSQL migrations ran, not the SQLite file. Afterward regenerate the SQLite client with `node scripts/prisma-generate-for-target.mjs` and `npx prisma validate` is not required. Stop that `pg_ctl` only. Expected evidence: migrate exit 0, staff-PIN tests green, client restored to SQLite.

## Next approval-gated batch (do not run yet)

**Production-build compatibility, not the E-15 load check.** On this worktree only, with no other vitest running: `npx next build`, then confirm the build did not nest `postcss@8.4.31`. Delete `.next` afterwards if it should not remain. Success is a exit 0 build plus the resolved PostCSS version. It does not clear the Zod advisory.

**PostgreSQL, disposable only.** Prerequisite: a local empty database that is not production and not RC.1, plus approval of its URL. `npx prisma migrate deploy --schema prisma/postgres/schema.prisma`, then `tests/auth/staff-pin.test.ts` with that `DATABASE_URL`. Success: migrate exit 0 and the staff-PIN file green. Do not point this at an existing restaurant database.

## Explicitly out of scope unless re-authorized

Production, RC.1 data, Prashanth's RC.5 branch, live UPI, MFA, RLS, LAN terminal mode, PIN Cloud Sync.
