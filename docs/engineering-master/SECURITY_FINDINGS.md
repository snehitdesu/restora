# SECURITY_FINDINGS

This pass only. Not a substitute for a dedicated security review.

## Perimeter

- Edge `OPEN_API_PREFIXES`: `/api/auth`, `/api/webhooks`, `/api/health`, `/api/qr/`, `/api/cron/`, `/api/sync/`. Everything else needs a session cookie or `Authorization: Bearer`.
- `/api/auth` is **fully open at the edge**. Handlers must authenticate. Verified 401 without a cookie: `security`, `reauth`, `password/change`, `recovery-codes`, `email/verify-request`, `pin/set`, `pin/lock`, `pin/terminals`. Public PIN routes: `GET terminal` (200, `{terminal:null}`), `GET profiles` / `POST switch` (401 without a terminal cookie — uniform "not a till", not user enumeration).
- createRouter `public: true` allow-list: PIN terminal/profiles/switch; sync `pair/complete` and `enroll`. Guest QR mount is anonymous by `createGuestRouter`. A new public route fails `tests/api/route-perimeter.test.ts`.
- `/lock` is **not** in `PROTECTED_PAGES` (no session after Lock). `/login` likewise.
- CSRF: `assertSameOrigin` on every non-GET createRouter call; cookie `SameSite=Lax`.
- Step-up: PIN sessions still need a password for `REAUTH_SCOPES`. Verified S-07 (refund).

## Route-level authorization (Stage A4, 2026-11-03)

Partial remediation step of Stage A; it does not complete the security remediation (later stages are tracked in the Stage A plan).

- **Declaration.** Every createRouter route states exactly one of `permission` (a registry permission, or a list meaning any one of them), `access: "signed-in"` (own data, or the service authorizes each record), or `public: true`. `createRouter` refuses at module load a route with none, two, an unknown permission or an empty list (`assertDeclaredRoutes`); `tests/api/route-perimeter.test.ts` checks the same from source against the 63-permission registry.
- **Inventory (50 route.ts files, 481 routes).** 450 createRouter routes: 424 permission (43 any-of), 21 signed-in, 5 public. 11 guest QR routes (`createGuestRouter`, no session by construction, confined to `/api/qr`). 20 hand-written routes in a closed, typed list in the perimeter test: 8 public (sign-in, recovery, one-time links, health), 6 signed-in, 6 machine credential (metrics, cron ×2, webhooks, print agent).
- **Gate.** After authentication and the outlet-in-organization check, before step-up and the handler: `can(ctx, permission, outlet)` at the outlet the request names (path `outletId`, query/body `outletId`, then `fromOutletId`). Catalogue permissions are evaluated at organization level, as their services do. A refusal is 403 with `details.layer = "route"`; a caller without the permission is no longer asked for a password first.
- **Second layer kept.** Every service `assertCan` is unchanged. The route check is coarser where the outlet comes from a record (`:id`) or for any-of / per-item routes (`analytics/:metric`, `reports/:id`); the service decides the exact outlet and item.
- **Mode.** Production (`NODE_ENV=production`: hosted, and the packaged desktop whose server env is allow-listed and never carries `ROUTE_AUTHZ_MODE`) always enforces. `ROUTE_AUTHZ_MODE=report` (record would-be refusals, change no response) is honoured only in development and test.
- **Evidence.** `tests/api/route-authz-sweep.test.ts` calls every createRouter route over HTTP as: no session; Owner; Admin; Area manager, Manager, Store, Kitchen, Captain, Cashier, Accountant at outlet A1; a Manager of outlet A2; another organization's Owner, each with and without a named outlet, in report then enforce mode. Checks: no session → 401; foreign Owner → 403/404 before the gate; no route refusal of a request its service allowed; every enforced refusal is the router's 403; the Owner is never route-refused; permitted answers unchanged. Limitation: path ids are not real records, so record-level service checks are mostly exercised by the domain suites instead.
- **Behaviour changes.** (1) No password prompt before a permission refusal. (2) A request naming an outlet the caller cannot access is refused even on organization-level reads (it used to return organization data). (3) An empty list returned to a caller with no permission becomes 403 (e.g. Store on `GET /api/sync/outlets`). (4) `GET /api/cloud/operations` (queued cloud actions on orders) now needs `order.view` at the route and in the handler (previously any signed-in user); the Cloud sync screen is `outlet.manage` only, so no screen loses it.

## Owner-only permissions, customer privacy and frontend alignment (Stage A5, 2026-11-03)

Stage A5 frontend permission alignment is complete. Code-level changes only: no schema change, no migration. This is one
step of Stage A; it does not establish production readiness (later stages are tracked in the Stage A plan).

- **Owner-only (enforced in rbac.ts, the services and the routes).** `vendor.approve`, `recipe.approve` and
  `customer.export` (with `org.manage`) are held by the Owner alone: no Admin, Area manager, Manager or other role.
  Supersedes A1–A3, where Admin and an organization-wide Area manager also held `vendor.approve` and `recipe.approve`.
  No other role grant changed. SUPER_ADMIN (platform operator) keeps all permissions as before.
- **Supplier financial details.** Bank account, IFSC and UPI are returned only to a `vendor.approve` holder, in every
  vendor response (list, detail, and the responses to create / edit / status changes, which used to return the raw row
  to anyone who could edit a phone number). Others get "on file" (`••••`, no digits) and `paymentDetailsRestricted`.
  Changing bank / IFSC / UPI / GSTIN, activating, re-activating and lifting a blacklist need `vendor.approve`; the
  masked placeholder sent back by a form counts as "no change". The audit row records bank, IFSC, UPI and GSTIN changes
  as changed (account: last 4 digits), never in full.
- **Customer privacy (D4).** One-guest lookup (`customer.view`) is exact only: `GET /api/customers?phone=` with the
  full number (6–15 digits) or a customer id; at most one result, no cursor, no search, no paging (422 otherwise).
  Listing, paging and substring search of the customer base, segments and the referral list need `customer.export`
  (route and service). Universal search returns a customer to a non-Owner only for an exact full phone number or exact
  e-mail. The CUSTOMERS and LOYALTY reports and their exports were already `customer.export`. The feedback inbox shows
  only the guest's name (no phone). Known residual: an exact number can still be tried one at a time (rate limited).
- **Staff (D2).** Staff accounts and roles stay `staff.manage` / `role.manage` (Owner, Admin, Area manager; not the
  Manager), globally, until role templates are built. The Manager runs scheduling (`staff.schedule`): roster, team
  attendance, leave decisions and the team list for tasks. The screens for those had kept asking `staff.manage` after
  D2 and now ask `staff.schedule`.
- **Role assignment.** `GET /api/staff/roles` describes every permission (label, scope class, sensitivity, condition)
  and, per role, its valid assignment scopes and where the caller may grant it (`grants.buildRoleMatrix`, the same
  rules as `assertCanGrant`). The dialogs offer only valid role / scope pairs and show "This person will be able to…".
  The server still validates every assignment (422 for an invalid shape).
- **Assignment issues.** `GET /api/staff/assignment-issues` (staff or role administration; read-only) lists active
  assignments that grant nothing (an outlet role organization-wide, an Owner / Admin limited to an outlet, an inactive
  outlet), only in the caller's organization and only where the caller could manage them, with the fixes the server
  would accept. Fixes reuse the existing step-up assign / revoke routes. It is the one route A5 adds (declared
  `["staff.manage", "role.manage"]`): the inventory is now 482 routes (451 createRouter: 425 permission, 21 signed-in,
  5 public), and the A4 perimeter test and sweep cover it.
- **Scope-aware shell.** The shell carries `orgPermissions` (rbac.can with no outlet: the shared catalogue rule and
  organization administration) beside the selected-outlet `permissions`. Screens that edit organization-level data
  ask `canOrg()`; no screen decides anything from an organization-wide flag (the flag is gone from the client; a test
  fails if one returns). Multi-outlet catalogue restrictions remain: a Manager of one outlet among several does not edit
  materials, units, suppliers or recipes; the one-outlet Manager does.
- **Screens now match the server.** Outlet price / availability ask `menu.price_override` / `menu.availability`
  (they asked `menu.manage`); base price, tax and menu structure stay `menu.manage`. Recipe drafts and discarding a
  draft ask `recipe.manage`; approval and the batch-production switch ask `recipe.approve`; a draft shows "awaiting
  Owner approval". The outlet editor sends only changed fields and never a structural field (code, timezone, GSTIN)
  without `outlet.structure` (a Manager saving the phone number used to fail when the outlet had a GSTIN). Reports
  appear only for a holder of a permission some report needs; Segments only for the Owner.
- **Evidence.** `tests/api/stage-a5-policy.test.ts` (role matrix, enumeration attempts over every route, supplier
  masking in every response, menu and recipe refusals, assignment issues end to end) and
  `tests/ui/stage-a5-screens.test.tsx` (screens rendered for real people: shells built by the server's own context and
  permission code, `tests/ui/harness.tsx` `renderAsRole`).

## Stage A acceptance (Stage A6, 2026-11-03)

Full record: `docs/engineering-master/STAGE_A_ACCEPTANCE.md` (cases T1–T6, results, manual checklist, rollback).

- **Closed in A6.** One-guest customer lookups had no rate limit (the A5 note "subject to rate limits" was wrong: the
  customer routes declared none). Lookups by phone or id, and the exact match in universal search, are now limited per
  user (60 per 10 minutes) for anyone without `customer.export`; a new session does not reset it; the Owner is not
  limited. The router's own 403 now gives the same reason as the service (for example the shared-catalogue rule),
  instead of a bare "Missing permission".
- **Verified, no change needed.** Customer ids: random, organization-scoped (a foreign id answers like a missing one),
  only present in operational records the role already sees; universal search has no partial or wildcard path for a
  non-Owner; feedback lists carry no phone or e-mail; supplier payment details are absent from every supplier response,
  purchase document, vendor dues, search result and report export for the Manager; foreign material, supplier, recipe,
  version, menu item, override and customer ids behave exactly like missing ids; permission changes apply on the next
  request in both directions; the role matrix's grant hints equal what the assignment API accepts.
- **Server-side `isOrgWide` uses reviewed** (A6 static scan): data scoping (outlet filters), extra conditions beside a
  permission (`org.manage` / `menu.manage` + organization-wide, now redundant with the org-admin scope; Sheets pull,
  which also needs `integration.manage`), and entity rules from the plan (export ownership, organization-level anomalies).
  None widens access. No frontend file uses an organization-wide flag.
- **Still open.** PostgreSQL verification of Stage A (no PostgreSQL test database on the development machine); the
  desktop's in-memory rate-limit store resets when the app restarts; an exact phone number can still be tried (slowly);
  Admin and Area manager keep `staff.manage` (D2 removed it from the Manager only); the later stages listed in the
  acceptance record.

## Stage A qualification after A6 (2026-11-03)

Stage A is **partially complete**: PostgreSQL is still unverified (no PostgreSQL test database on the development machine;
minimum safe setup in `STAGE_A_ACCEPTANCE.md`). Role-based screens were inspected by the agent on the real build
(headless Chromium, 10 roles, isolated E2E database); every navigation entry now opens without a refused request
(BUG-18 fixed, usability only). Open items classified there: desktop in-memory rate limits (later stage), customer
lookup by id (approved, D-39/D-40), Admin / Area manager `staff.manage` (approved, D-33).

## SQLi / raw SQL (`$queryRawUnsafe` / `$executeRawUnsafe`)

In `src/` (application):

| Site | Interpolation |
|---|---|
| `src/server/ops/readiness.ts` | Constant SQL, no user input |
| `src/server/db/appendOnly.ts` | PG: bound `$1` array of **constant** trigger names. SQLite: constant `sqlite_master` / `DROP TRIGGER` / `CREATE TRIGGER` from `SQLITE_GUARD_SQL`. Table names from `APPEND_ONLY_TABLES` constant. |

Desktop runtime (`desktop/runtime/migrator.ts`, `backup.ts`, `dbtool.ts`, `upgrade.ts`): PRAGMAs, migration SQL from **committed files**, `VACUUM INTO ?` (bound path). `verify-package.ts` interpolates ids from the DB it just created, not request input.

Tests and scripts use Unsafe freely against disposable DBs — out of production perimeter.

**No user-controlled string concatenated into Unsafe in `src/`.**

## Auth additions (WS07)

- PIN bcrypt cost 10 of `userId:pin`. Never plaintext. Audit without the PIN.
- Uniform failure message. Dummy hash when no PIN row.
- Lockout 5 → 15 min, 10 → disabled. Per-terminal and per-IP rate limits.
- Terminal token SHA-256 at rest, httpOnly, 365 days. Revoke ends PIN sessions on that terminal.
- Approval token one-shot, 120 s, consumed in the acting tx with approver ctx rebuilt.
- **Offline brute force of short PINs from a stolen DB is a known residual risk** (R-01).

## Clock (A-17)

- Absolute session expiry now revokes on first observation (BUG-04 fixed).
- Idle expiry already revoked.
- Expired reauth grant wiped on observation.
- PIN approval expiry is a comparison inside a transaction (BUG-03).

## Deps (E-01) — production-tree audit

### Before (2026-10-30 ~17:17, and reconfirmed this session)

`npm audit --omit=dev` **exit 1**, **6 vulnerabilities (1 moderate, 5 high)**. **Not** `npm audit fix --force` (that would install `next@16.4.3` and `zod@4.6.7`).

The six advisories are **three clusters**, not “PostCSS + Zod” only.

Installed at analysis (lockfile):

| Package | Installed | Direct / transitive |
|---|---|---|
| `next` | 15.5.28 | Direct (exact) |
| `zod` | 3.25.76 | Direct (`^3.24.1`) — latest 3.x |
| `postcss` (dev) | 8.5.28 | Direct **dev** — already ≥ 8.5.23 (patched) |
| `postcss` (nested) | **8.4.31** | Transitive: `next` pins `postcss: 8.4.31` |
| `prisma` | 6.19.3 | `devDependencies` in package.json; lockfile `dev: false` because the desktop migrator ships the CLI — so `--omit=dev` still sees it |
| `@prisma/config` | 6.19.3 | Transitive of `prisma` |
| `deepmerge-ts` | 7.1.5 | Transitive of `@prisma/config` |
| Node | v24.22.1 / npm 11.19.1 | Local worktree |
| Electron | 44.5.1 | Desktop shell |
| `@prisma/client` | 6.19.3 | Direct |
| React | 19.0.8 | Direct |

### Cluster A — PostCSS via Next (4 of 6: 2 high + 2 moderate on nested `postcss`; also attributed to `next`)

Next 15.5.28 still vendors `node_modules/next/node_modules/postcss@8.4.31`. Direct/dev `postcss@8.5.28` was already patched. Vercel blog (2026-10-14) called 15.5.28 the 15.5 maintenance LTS for these upstream issues; the published tarball still nests 8.4.31. PR `vercel/next.js#97336` backports `postcss@8.5.23` to `next-15-5` and is **not** in 15.5.28. Latest 15.5.x **is** 15.5.28 — there is no newer in-major Next that ships the nested bump.

| GHSA | Severity | Vulnerable range | Patched | Title |
|---|---|---|---|---|
| GHSA-qx2v-qp2m-jg93 | moderate | postcss `<8.5.10` (also flagged on next 9.3.4-canary.0 – 16.3.0-preview.10) | postcss ≥ 8.5.10 | XSS via unescaped `</style>` in stringify |
| GHSA-6g55-p6wh-862q | high | postcss `≤8.5.11` | ≥ 8.5.12 | `sourceMappingURL` file read |
| GHSA-r28c-9q8g-f849 | high | postcss `≤8.5.17` | ≥ 8.5.18 | Path traversal in source maps |
| GHSA-fxqj-rqcc-2cmp | moderate | postcss `≤8.5.22` (incomplete fix of the above) | ≥ 8.5.23 | Incomplete `sourceMappingURL` fix |

**Chain:** `next@15.5.28` → nested `postcss@8.4.31`.

**Exploitability in RESTORA:**

| Surface | Exposure |
|---|---|
| Hosted / desktop **runtime** | Next processes **this repo's** CSS at **build time**. No untrusted CSS stringify / map path on a request. Guest QR, auth, payments, tenant isolation do not run PostCSS. |
| Desktop Electron | Packaged `next start` does not re-compile attacker CSS. |
| Guest QR | No CSS pipeline. |
| Auth / payment / tenant isolation | Not this bug. |

**Safe fix (applied):** npm `overrides.postcss = 8.5.32` (latest 8.5; patched ≥ 8.5.23) plus pin the direct `postcss` devDependency to `8.5.32`. Same major as Tailwind's already-installed 8.5.28. Compatible with Node 24, Next 15.5, Electron 44. **Not** Next 16.

**Rejected:** `npm audit fix --force` → Next 16.4.3. Blind Next 15→16. Waiting for an unpublished 15.5.29.

### Cluster B — Zod (1 of 6: high)

| Field | Value |
|---|---|
| GHSA | GHSA-mrhx-c7xc-m3w5 (CVE-2026-54404) |
| Severity | high |
| Installed | 3.25.76 (latest 3.x) |
| Range | `<4.6.6` |
| Patched | 4.6.6 / current 4.6.7 |
| Direct | yes (`zod` in dependencies) |

**Exploit:** unbounded issue accumulation on oversized arrays (`$ZodArray` / `handleArrayResult`). DoS (memory), not RCE / auth bypass.

**No 3.x patch exists.** Force-fix = Zod 4.6.7 (breaking). See `docs/engineering-master/ZOD4_MIGRATION.md`.

**Exploitability:**

| Surface | Exposure |
|---|---|
| Guest QR | **Low.** 32 KB body + cart `.max(30)` + modifiers `.max(20)` + IP rate limit. |
| Authenticated API | **Low–medium DoS** of that Node process. 1 MB body. Needs a session. |
| Payments | HMAC of the original raw bytes after `JSON.parse` (the parse selects the tenant secret). Zod runs only after the signature matches, and `assertJsonBounds` runs before that Zod parse. Razorpay list `.max(100)`. |
| Desktop | Local staff process; same 1 MB cap. |
| Auth / PIN / tenant isolation | Not this bug (422 before service / RBAC). |

**Applied (not an advisory “fix”):** `.max()` on previously unbounded request schemas, plus `assertJsonBounds` (`src/server/api/jsonBounds.ts`) before Zod on staff, guest, auth, login, POS normalize (including Petpooja), payment and aggregator parsers, and the Resend webhook. Limits: array length 2,000, depth 32, 50,000 nodes. E-14 and E-17. Body caps unchanged. An invalid webhook signature never reaches Zod; `JSON.parse` still runs first so the tenant secret can be chosen. The HMAC input is the unchanged raw body.

**Not applied:** Zod 3→4. Owner approval required.

**Release-blocking?** **No** for request paths given body caps. Residual R-10.

### Cluster C — Prisma CLI / `deepmerge-ts` (1 of 6: high)

| Field | Value |
|---|---|
| GHSA | GHSA-ggr8-5vv4-36mx |
| Severity | high |
| Installed | `deepmerge-ts@7.1.5` via `@prisma/config@6.19.3` via `prisma@6.19.3` |
| Range | `deepmerge-ts <8.0.0` |
| Patched | 8.0.0 / current **8.0.2** |
| Direct | no |

**Chain:** `prisma@6.19.3` → `@prisma/config@6.19.3` → `deepmerge-ts@7.1.5`.

Prisma 6.19.3 is **latest 6.x**. Prisma 7 still had the pin as of prisma/prisma#30295; the bump to `deepmerge-ts@8.0.2` landed in prisma/orm#30189 for **7.x config only**. `@prisma/config` uses basic `deepmerge()` on plain config objects; v8 breaking changes (`Map` merge, `deepmergeInto`) are unused there.

**Exploit:** cycle graphs into `deepmerge()`, not JSON HTTP bodies. Path is **Prisma config file load** (operator / CLI / desktop migrator), not `createRouter`.

**Exploitability:**

| Surface | Exposure |
|---|---|
| Hosted HTTP / guest / auth / payment / tenant isolation | **None.** Not on the request path. |
| Desktop migrator / `prisma migrate` | Operator machine; config files are first-party. |
| Electron runtime serving Next | Does not merge attacker objects with `deepmerge-ts`. |

**Safe fix (applied):** npm `overrides.deepmerge-ts = 8.0.2`. Same approach Prisma took for 7.x config. **Not** Prisma 7.

**Rejected:** Prisma 6→7 (breaking generate/client). Leaving 7.1.5 and calling it “dev-only” while the lockfile marks `prisma` `dev: false`.

### Compatibility of applied overrides

- Node 24.22.1, npm 11.19.1 overrides.
- Next 15.5 stays 15.5.28. PostCSS 8.5 engines: `^10 \|\| ^12 \|\| >=14`.
- Prisma 6.19.3 client/schema unchanged.
- React 19 / Electron 44 unchanged.
- Override implications: PostCSS 8.5.32 is what Next #97336 wants nested; we already ran 8.5.28 for Tailwind. `deepmerge-ts` 8 is the version Prisma's own config PR selected.

### After (this session, E-01b)

`npm install --no-audit --no-fund` then `npm audit --omit=dev`: **exit 1**, **1 vulnerability (1 high)** — Zod GHSA-mrhx-c7xc-m3w5 only.

| Metric | Before | After |
|---|---|---|
| Total | 6 | **1** |
| High | 5 | **1** (zod) |
| Moderate | 1 | **0** |
| PostCSS / next nested 8.4.31 | 4 GHSAs | **cleared** (`postcss@8.5.32`; nested `next/node_modules/postcss` gone) |
| `deepmerge-ts` 7.1.5 | 1 high | **cleared** (`deepmerge-ts@8.0.2`) |
| Zod 3.25.76 | 1 high | **remains** (no 3.x patch) |

Verified load: `npx prisma -v` exit 0 (6.19.3); `npx next --version` 15.5.28; `deepmerge({a:1},{b:2})` works on 8.0.2. `npx tsc --noEmit` exit 0. `npx next lint` “No ESLint warnings or errors”. Targeted vitest: auth/perimeter 74, schema-touching domain 91, POS/aggregator/webhooks 39 — all passed.

### Not applied

- `npm audit fix --force`
- Next 16, Zod 4, Prisma 7
- Advisory suppression to make audit pass
- Overrides beyond `postcss` and `deepmerge-ts`

Earlier `docs/security.md` (2026-10-09) listed PostCSS / source-map-js / deepmerge-ts in CLI tooling. This pass additionally sees the **zod** advisory and that Prisma CLI is in the production lock.

## Not claimed

MFA, nonce CSP, PG RLS, live gateway HMAC with production keys, packaged Electron fuses re-verified here, Windows code signing.
