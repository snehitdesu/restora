# SECURITY_FINDINGS

This pass only. Not a substitute for a dedicated security review.

## Perimeter

- Edge `OPEN_API_PREFIXES`: `/api/auth`, `/api/webhooks`, `/api/health`, `/api/qr/`, `/api/cron/`, `/api/sync/`. Everything else needs a session cookie or `Authorization: Bearer`.
- `/api/auth` is **fully open at the edge**. Handlers must authenticate. Verified 401 without a cookie: `security`, `reauth`, `password/change`, `recovery-codes`, `email/verify-request`, `pin/set`, `pin/lock`, `pin/terminals`. Public PIN routes: `GET terminal` (200, `{terminal:null}`), `GET profiles` / `POST switch` (401 without a terminal cookie — uniform "not a till", not user enumeration).
- createRouter `public: true` allow-list: PIN terminal/profiles/switch; sync `pair/complete` and `enroll`. Guest QR mount is anonymous by `createGuestRouter`. A new public route fails `tests/api/route-perimeter.test.ts`.
- `/lock` is **not** in `PROTECTED_PAGES` (no session after Lock). `/login` likewise.
- CSRF: `assertSameOrigin` on every non-GET createRouter call; cookie `SameSite=Lax`.
- Step-up: PIN sessions still need a password for `REAUTH_SCOPES`. Verified S-07 (refund).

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
