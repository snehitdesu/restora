# Zod 3 → 4 migration plan

**Status:** Planned. **Not started.** Do not execute without owner approval.

**Why this exists:** `npm audit --omit=dev` reports GHSA-mrhx-c7xc-m3w5 / CVE-2026-54404 (high) against `zod@3.25.76`. The advisory range is `<4.6.6`. There is **no patched 3.x release**. The only upstream fix is Zod 4.6.6+. `npm audit fix --force` would install `zod@4.6.7` and break this app.

**Current pin:** `zod: ^3.24.1` resolving to **3.25.76** (latest 3.x as of 2026-10-30). Next.js 15.5.28, Prisma 6.19.3, React 19, Electron 44 all consume Zod 3 APIs from this tree.

## What the advisory actually is

Zod 4 before 4.6.6 (and all of Zod 3) can accumulate one issue object per failing element of a large array (`$ZodArray` / `handleArrayResult`) with no cap. A JSON body that is a huge array of invalid items can exhaust memory during `.parse()`. This is a **denial of service**, not RCE, not auth bypass, not tenant-isolation bypass, not payment-integrity bypass.

## Why we are not upgrading in this pass

Zod 4 is a **breaking major**:

- Import path and error-shape changes (`ZodError.issues` formatting, `.error.flatten()`, branded types).
- `z.record`, `z.nativeEnum` / enum APIs, defaulting, and coerced numbers behave differently.
- Next.js 15 App Router, this repo's `createRouter` / `createGuestRouter` 422 mapping, and hundreds of service schemas are written against Zod 3.
- Prisma 6 does not depend on Zod 4; a mixed 3+4 tree is possible but doubles the surface.

Owner approval is required before any major-version upgrade (mission constraint).

## Temporary mitigations in tree (this pass)

These do **not** make `npm audit` report 0 for this GHSA. They bound the practical exploit.

| Control | Where | Limit |
|---|---|---|
| Request body cap | `src/server/api/router.ts` | 1_000_000 bytes (authenticated) |
| Request body cap | `src/server/api/guestRouter.ts` | 32_000 bytes (guest QR) |
| Auth required | Most unbounded-array schemas | Attacker needs a session (or HMAC for webhooks) |
| Array `.max(...)` | Guest cart 30; modifiers 20; recipe/production/PO lines 200; stock-count 2000; finance actuals 20; consent 3; aggregator items 200 | Schema-level caps. Zod 3 still walks an array before `.max()`. |
| Structural walk before Zod | `src/server/api/jsonBounds.ts` `assertJsonBounds` | Refuses any array longer than 2,000, depth over 32, or more than 50,000 nodes **before** `.parse()`. Wired into `createRouter`, `createGuestRouter`, `readAuthJson`, login, and the POS / aggregator / payment / UPI-emulator webhook parsers. `tests/api/json-bounds.test.ts`. |

**Not a mitigation:** suppressing the advisory, `npm audit fix --force`, or `overrides` of `zod` to 4.x.

## Exposure by surface

| Surface | Exploitability | Notes |
|---|---|---|
| Guest QR ordering | Low | 32 KB body + cart `.max(30)` + modifier `.max(20)`. Rate-limited by IP. |
| Hosted authenticated API | Low–medium DoS of that process | 1 MB body. Needs a valid session. Tenant isolation unchanged. |
| Desktop / Electron | Same as hosted, local process | Staff-only. Not a remote unauthenticated path. |
| Payments / Razorpay webhook | Low | HMAC on raw body first; list `.max(100)`; notes array `.max(50)`. |
| Aggregator / POS ingest | Low | HMAC then item `.max(200)`. |
| Auth / PIN / RBAC | Not this bug | No array-of-issues path on login/PIN. |
| Tenant isolation | Not this bug | Parse failure is 422 before service code. |

**Release-blocking?** **No** for hosted/guest request paths given the body caps. Residual: a logged-in staff member (or a stolen session) can still spend CPU/RAM on a 1 MB invalid array. Tracked as R-10.

## Affected code (inventory for the upgrade)

All `import { z } from "zod"` under `src/` and `tests/`. High-churn call sites:

- `src/server/api/router.ts` and `guestRouter.ts` — 422 mapping of `ZodError`.
- `src/server/services/*.ts` — request schemas (orders, finance, inventory, recipes, procurement, RFQ, guestOrdering, consent, …).
- `src/integrations/{payment,aggregator,pos,messaging}`.
- `src/app/api/**/route.ts` thin parsers.
- Tests that assert `ZodError` issue paths or messages.

Do **not** treat this list as complete; a migration branch must `rg 'from "zod"'` again.

## API changes to expect (Zod 4)

Confirm against the Zod 4 changelog at upgrade time. Known classes:

1. Error format / `error.issues` / `flatten()`.
2. Defaults and `.optional()` / `.nullable()` interaction.
3. `z.record` key/value typing.
4. Coerced numbers vs strict numbers (`z.coerce.number()` used in `listQuery`).
5. `enum` helpers vs Prisma-generated `*.zod`.
6. `z.lazy` (guest cart).
7. `z.unknown()` arrays that are immediately re-parsed (recipe lines, consent).

## Test coverage required before merge of a Zod 4 branch

- `npx tsc --noEmit`
- `npx next lint`
- Auth: `tests/auth/staff-pin.test.ts`, `session-security`, `auth-matrix`, `tests/api/route-perimeter.test.ts`, `tests/api/security.test.ts`
- Money: payment-balance, payment-hardening, discount-policy, finance, webhooks, razorpay, upi
- Guest QR: guest-ordering / qr route tests
- Inventory / recipes / RFQ / production
- One vitest at a time; never `prisma generate` while vitest holds the Windows SQLite DLL

Do not run the full 2,920-test suite concurrently with Prashanth's RC.5 qualification.

## Risks

- Silent validation-behavior change (a payload that 200'd on Zod 3 422s on Zod 4, or the reverse).
- Next.js or a transitive still bundling Zod 3 → two copies.
- Electron packaged server must ship the same Zod as hosted.

## Rollback

Revert the Zod 4 bump + lockfile on the migration branch. Body caps and `.max()` stay; they are valid on Zod 3.

## Rollback / stay-on-3 owner

Security. Product owner approves the major bump. Until then, R-10 remains an accepted residual, not a silent suppress.

## Recommended trigger

A dedicated `engineering/zod4` branch after Next 15.5 LTS is still current **or** when Next 16 is an approved upgrade (separate plan). Do not couple Zod 4 with PostCSS / Prisma 7 / Next 16 in one PR.
