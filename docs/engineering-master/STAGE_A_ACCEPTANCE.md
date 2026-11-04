# Stage A security acceptance (A1–A6)

Stage A of the security remediation: RBAC correctness and authorization consistency. Plan approved 2026-11-03
(owner decisions D1–D5, then D-32..D-38 in `DECISION_LOG.md`). This file records what was verified, how, and what is
still open. It is not a release qualification and does not state that RESTORA is production-ready.

## Commits

| Step | Commit | Content |
|---|---|---|
| BUG-01 | `24111b5` | One clock per comparison in the money and stock paths |
| A1–A3 | `d0508c0` | Scope model, valid role assignments, staff split, supplier and customer-data rights |
| A4 | `fc42800` | Route-level authorization declared on every API route, enforced in production |
| A5 (backend) | `7ae58d1` | Owner-only `vendor.approve` / `recipe.approve` / `customer.export`; exact customer lookup; supplier masking |
| A5 (frontend) | `220c2fd` | Screens follow the server; staff scope rules; assignment issues |
| A6 | this commit | Acceptance tests (T1, T4, T5, T6), customer-lookup rate limit, router refusal reasons, docs |

## Role and permission matrix (verified)

The golden matrix `tests/auth/__golden__/effective-permissions.json` pins every role × permission × context
(organization-wide; the sole outlet of a one-outlet organization; outlet A of two at A, at B and with no outlet), computed
by the real `rbac.can()` over real contexts. Totals: Owner 63, Admin 59, Area manager (organization-wide) 58,
Manager 52, Accountant 13, Store 15, Kitchen 10, Cashier 10, Captain 8; every outlet role holds 0 at an outlet it is
not assigned to; assignments of an invalid shape hold 0.

| Permission | Owner | Admin | Area mgr | Manager | Others |
|---|---|---|---|---|---|
| `org.manage`, `customer.export`, `vendor.approve`, `recipe.approve` | ✓ | – | – | – | – |
| `role.manage` | ✓ | ✓ | – | – | – |
| `staff.manage` (accounts, roles, links, deactivation, PIN reset) | ✓ | ✓ | ✓ | – | – |
| `staff.schedule` (roster, shifts, attendance, leave, team list) | ✓ | ✓ | ✓ | ✓ | – |
| `menu.manage`, `outlet.structure`, `expense.configure` (organization-wide only) | ✓ | ✓ | ✓ | – | – |
| `menu.price_override`, `menu.availability` | ✓ | ✓ | ✓ | ✓ | – |
| `master.manage`, `vendor.manage`, `recipe.manage` (shared catalogue: organization-wide role or every active outlet) | ✓ | ✓ | ✓ | one-outlet only | – |

## Acceptance cases

| ID | What | Where | Result |
|---|---|---|---|
| T1 | Golden effective-permission matrix; decisions asserted directly | `tests/auth/effective-permissions.test.ts` | pass |
| T2 | Every route declares permission / signed-in / public; registry check | `tests/api/route-perimeter.test.ts` | pass (482 routes, 0 undeclared) |
| T3 | Every route × no session, 9 roles, another outlet, another organization; report and enforce | `tests/api/route-authz-sweep.test.ts` | pass |
| T4a | One-outlet Manager: units, conversions, categories, materials, suppliers, contacts, links, recipes, drafts, master and recipe imports; audited | `tests/api/stage-a6-acceptance.test.ts`, `tests/auth/stage-a-rbac.test.ts` | pass |
| T4b | One outlet of two refused (with the reason); both allowed; a third outlet refuses on the next request; assignment restores | `stage-a6-acceptance`, `stage-a-rbac` | pass |
| T4c | Supplier activation, blacklist, bank / IFSC / UPI / GSTIN: Owner only; no unmasked detail in any supplier response, purchase document, dues, search or report export; audit records the change, not the value | `stage-a6-acceptance`, `tests/api/stage-a5-policy.test.ts`, `tests/domain/master-data.test.ts`, `tests/domain/core-gaps.test.ts` | pass |
| T4d | Manager: no items, base price, tax, variants, modifiers, categories, organization sold-out; outlet price + availability yes (both needed together); Cashier no; Owner yes | `stage-a6-acceptance`, `stage-a5-policy` | pass |
| T4e | Manager and Accountant: no GSTIN, invoice series, timezone, code, active state, expense categories; Owner yes; refused changes leave nothing; navigation | `stage-a6-acceptance`, `tests/ui/stage-a5-screens.test.tsx` | pass |
| T4f | Manager: every account route refused (create, assign, revoke, deactivate, link, invite, PIN reset / revoke, role matrix); shifts, roster, attendance correction, leave decision, task assignment, team list allowed; Owner administers accounts | `stage-a6-acceptance` | pass |
| T4g | Invalid shapes 422; legacy invalid rows grant nothing; Admin cannot grant Owner; outlet-scoped Area manager cannot grant an organization role | `stage-a6-acceptance`, `stage-a-rbac`, `effective-permissions` | pass |
| T4h | Manager cannot grant Manager / Admin / Owner, promote self, deactivate or PIN-reset the Owner; nobody changes their own access; Cashier reaches no staff route | `stage-a6-acceptance` | pass |
| T4i | Foreign material, supplier, recipe, version, menu item, override and customer ids behave exactly like missing ids (404 / empty), nothing named; outlet-A Manager refused at outlet B | `stage-a6-acceptance` | pass |
| T4j | Role added mid-session works on the next request; removed, refused on the next request | `stage-a6-acceptance`, `tests/auth/auth-matrix.test.ts` | pass |
| T5 | Shell permissions = `effectivePermissions` at the outlet and at organization level for 11 personas; no `orgWide` authorization in the frontend (static guard); the role matrix's grant hints equal what the assignment API accepts (Owner, Admin, Area manager, outlet Area manager × every role × scope) | `effective-permissions`, `stage-a5-screens`, `stage-a6-acceptance` | pass |
| T6 | Deliberate behaviour changes reviewed (below) | — | reviewed |

### T6: deliberate behaviour changes

| Change | Decision | Test evidence |
|---|---|---|
| One-outlet Manager may import materials, suppliers and recipes | Stage A catalogue scope (A1–A3) | T4a (new); `bulk-import` B4 and `purchasing-routes` keep refusing a Manager of one outlet among two (titles corrected: their organization has two outlets) |
| Multi-outlet Manager loses shared-catalogue writes | Stage A catalogue scope | T4b; `setup-complete-workflow` recipe import |
| Starter menu and menu import stay organization-wide (`menu.manage`) | unchanged | `starter-menu`, `setup-complete-workflow` |
| GSTIN / tax: outlet GSTIN and invoice series need `outlet.structure`; supplier GSTIN changes need `vendor.approve` | A-D4, D-32 | T4c, T4e |
| Manager no longer finds guests by name in search | D-34 | `tests/api/search-route.test.ts`, `tests/domain/search.test.ts`, E2E `SEARCH-001` (updated) / `SEARCH-003` (new) |
| Admin and Area manager lose supplier approval and recipe approval | D-32 (supersedes A1–A3) | T1, `core-gaps`, `backoffice-support` |

## Customer privacy boundaries (verified)

- One-guest lookup (`customer.view`): exact full phone (6–15 digits) or customer id; at most one result; no search,
  paging, partial, empty or wildcard query (422). Universal search returns a customer to a non-Owner only for an exact
  full phone number or exact e-mail.
- Lookups by someone without `customer.export` are rate limited per user (60 per 10 minutes, Stage A6): signing in
  again does not reset it; lookups by id and the exact match in search count too. The Owner is not limited.
- Customer ids are random (cuid), organization-scoped (another organization's id answers like a missing one) and appear
  only in operational records the role already sees (orders, reservations, feedback); following them to profiles is
  slowed by the same limit.
- Lists, search, segments, referral lists and the CUSTOMERS / LOYALTY reports and exports: `customer.export` (Owner).
- Feedback lists carry the guest's name only (no phone, no e-mail).

## Supplier financial protection (verified)

Bank account, IFSC and UPI are returned only to `vendor.approve` (Owner) in every supplier response, including write
responses; others get `••••` (no digits) and `paymentDetailsRestricted`. Purchase documents, vendor dues, search and every
report export contain no payment detail for the Manager. Changes are audited as "changed" (account: last 4 digits).

## Verification runs (Stage A6)

| Run | Command | Exit | Result |
|---|---|---|---|
| Focused security tests | `vitest run` (11 Stage A / privacy / T6 files) | 0 | 472 passed |
| Typecheck | `tsc --noEmit -p .` | 0 | clean |
| Lint | `npm run lint` | 0 | no warnings or errors |
| Route perimeter | `vitest run tests/api/route-perimeter.test.ts` | 0 | 11 passed |
| Authorization sweep | `vitest run tests/api/route-authz-sweep.test.ts` | 0 | 69 passed |
| Full suite, SQLite | `vitest run` | 0 | 276 files passed, 1 skipped; 3,341 tests passed, 13 skipped |
| Full suite, PostgreSQL | `npm run test:pg` | not run | **Blocked**: no PostgreSQL test database on this machine (see below) |
| Browser E2E (Chromium, SQLite, isolated `prisma/e2e.db`, local `next build`) | `npx playwright test` | 0 | 143 passed (full suite, clean run after the D-41 spec updates; the first run had 4 failures, all decision-backed, and 5 dependent cases not run) |

Skipped in the SQLite run: 12 PostgreSQL-only tests (`common-qr` 1, `guest-checkout-concurrency` 2,
`decimal-precision` 6, `append-only` 1, `setup-completed-backfill-pg` 2) and 1 POSIX-path test on Windows
(`shell-policy`).

### PostgreSQL: blocked, not equivalent

No `TEST_DATABASE_URL`, no PostgreSQL server, service, `psql` or Docker on this machine. Unverified on PostgreSQL: the
12 PostgreSQL-only tests above, and the whole Stage A suite (tenant isolation, case-insensitive search, the
customer-lookup rate limit with `RATE_LIMIT_STORE=database`, transaction behaviour). SQLite results are not a
substitute. Run `npm run test:pg` against a disposable PostgreSQL database (`docs/postgres.md`) before a release
candidate.

> Historical (Stage A6). Superseded on 2026-11-04: the Stage A suite and the `RATE_LIMIT_STORE=database` customer-lookup
> limit later passed locally on Windows on PostgreSQL. See "PostgreSQL qualification, local Windows" and "Windows desktop
> and database rate limit" below. Simultaneous HTTP lookups at the limit passed later in the final concurrency tests.

## Manual acceptance checklist (owner-reported walkthrough; not independently observed by the agent)

Use a test build against a disposable database (never the live Coders' Cafe database).

| Role | Screen | Expect |
|---|---|---|
| Owner | People › Team | Add staff: Owner/Admin offer only "Organization-wide"; outlet roles only outlets; "This person will be able to…" shows sensitive items and "Cannot:" |
| Owner | People › Team | Access that does not work (if any) listed with "Choose outlet" / "Make organization-wide" |
| Owner | Master data › Vendors › a supplier | Bank details visible; Approve / Re-activate / Lift blacklist present |
| Owner | Menu › an item | Edit, base price, tax, variants, modifiers present |
| Owner | Recipes › a draft | Approve and (sub-recipe) Make in batches present |
| Owner | Customers | Full list with search; Segments in the menu |
| Manager | Navigation | No Team, Setup, Purchasing rules; Roster, Attendance, Leave, Tasks present; Reports present |
| Manager | People › Roster / Attendance / Leave | Week grid with New shift; "This outlet" tabs; can approve others' leave |
| Manager | Master data › Vendors › a supplier | "Restricted to the Owner" explanation; no bank digits; Edit (no bank fields; GSTIN read-only); no Approve / Lift blacklist |
| Manager | Menu › an item | Set price, Sold out here, Stop offering here; no Edit, no variants / modifiers actions |
| Manager | Recipes › a draft | "Draft — awaiting Owner approval"; Edit draft and Discard draft; no Approve, no Make in batches |
| Manager | Customers | "Customer lookup": a partial number is refused; the full number finds one guest; no list |
| Manager | Settings › Outlets › Edit | GSTIN, code and timezone disabled; changing the phone saves |
| Cashier | Navigation / POS | No Team or staff administration; Reports shows only finance reports; Customers is the lookup; POS customer picker finds a guest by full phone |
| Store or Kitchen | Navigation | Only their screens; no supplier, menu or staff administration actions |

## Qualification after A6 (2026-11-03)

**Status: Stage A is partially complete.** Everything below that says "verified" was actually run; PostgreSQL was not.

### PostgreSQL: still blocked

Checked on the development machine: `TEST_DATABASE_URL` unset; no `.env` with one; no PostgreSQL service, install
(`C:\Program Files\PostgreSQL`), `psql` or `pg_ctl`; nothing listening on port 5432; no Docker; WSL present only as
a stub (no distribution installed). Nothing was installed and `npm run test:pg` was not run (it would also regenerate
the Prisma client for PostgreSQL). Minimum safe setup, either:

1. **CI (recommended):** push `engineering/mega` to a branch the existing `.github/workflows/ci.yml` job `postgres`
   runs on. It starts a disposable `postgres:16` service in a non-UTC TimeZone and runs migrate deploy, drift checks,
   typecheck against the PostgreSQL client, the security / concurrency suites and the full suite. Needs the owner's
   authorization to push (not given).
2. **Local:** install PostgreSQL 16 (or Docker Desktop), create a role with `CREATEDB` and a FRESH empty database,
   `export TEST_DATABASE_URL=postgresql://…/aharos_test`, `npm run test:pg`, then `npx prisma generate` to restore the
   SQLite client (`docs/postgres.md`). Never point it at the live Coders' Cafe database or any database with data.

Unverified until then: the 12 PostgreSQL-only tests, the whole Stage A suite on PostgreSQL, `RATE_LIMIT_STORE=database`
for the lookup limit, concurrency, DECIMAL precision and the append-only triggers on PostgreSQL.

> Historical (2026-11-03). Superseded on 2026-11-04: these later passed locally on Windows (sections below), including
> simultaneous HTTP customer lookups at the limit in the final concurrency tests.

### Role-based screen qualification: done by the agent on real screens (not a human tester)

The Chrome extension was not connected, so the screens were driven with Playwright (headless Chromium) against a local
`next start` of the current build on the isolated `prisma/e2e.db` (demo seed; one demo Accountant added to that
throwaway database for the check). Sign-in through the real login page as Owner, Admin, Area manager, Manager (Central),
Manager (Jubilee), Accountant, Cashier, Store, Kitchen and Captain; screenshots and page text reviewed.

- Owner: Team with Add staff / Access / Password link / PIN / Invite / Deactivate; supplier Edit / Deactivate / Blacklist;
  menu Edit / variants / modifiers / outlet price; recipe Make in batches / Archive; customer list; New outlet; reports
  and the customer export (200).
- Admin and Area manager: Team present; supplier edit but no approval (server: `vendor.approve` refused); no recipe
  approval or batch switch; Customers shows the lookup, list and export refused (403).
- Manager (two-outlet demo organization, so no shared-catalogue edits): Team "Not available"; supplier page read-only with
  "restricted to the Owner"; outlet Set price / Sold out here / Stop offering here only; Roster with New shift; outlet
  Edit without Deactivate; Customers lookup. Manager of Central gets 403 on Jubilee orders and the reverse.
- Accountant: finance, purchasing (read), reports and exports; no staff, outlet settings, menu or recipe screens.
- Cashier, Store, Kitchen, Captain: only their screens; staff, supplier approval and customer list refused.
- Refusals read clearly ("Not available — Your role doesn't include access to this screen…"; the catalogue reason).
- **Navigation probe:** every navigation entry each role is shown was opened (Owner 75, Admin 72, Area manager 72,
  Managers 69, Store 33, Accountant 34, Kitchen 29, Cashier 28, Captain 17). Three entries opened onto a refused request
  (BUG-18, fixed): Accountant › Menu engineering (also needs `recipe.view`), Cashier › Vendor payments and Kitchen ›
  Procurement queue (asked for the supplier list without `vendor.view`). After the fix: no entry for any role opens onto
  "Not available" or a 403.
- Role changes on the next request were verified by the automated HTTP tests (T4j), not on screen.

The human checklist above remains for the owner's sign-off (desktop app, the real counter workflow).

### Open findings, classified

| Finding | Classification | Basis |
|---|---|---|
| Desktop rate-limit counts are in memory and reset on app restart | Later-stage requirement | Stage A plan: "failed-login monitoring and persistent rate limits" is a later stage; `RATE_LIMIT_STORE=database` exists for hosted |
| Customer profile by id stays readable with `customer.view`; exact phone numbers can be tried slowly | Approved design | D-39, D-40 |
| Admin and Area manager hold `staff.manage` | Approved design (unchanged A1–A3 grant; D2 concerned the Manager) | D-33; role templates are a later stage |
| Screens asking for data the role cannot read (BUG-18) | Usability concern, fixed | no permission boundary changed |

### Results (this qualification)

| Command | Exit | Result |
|---|---|---|
| `tsc --noEmit -p .` | 0 | clean |
| `npm run lint` | 0 | no warnings or errors |
| `vitest run` (tests/ui + Stage A suites + perimeter + sweep, 59 files) | 1, then 0 | 752 / 753 passed; the one failure was a test with an unrealistic permission set (`purchase.view` without `vendor.view`, which no role has), corrected; `tests/ui/backoffice.test.tsx` then 17 / 17 |
| `npx next build` (local test build) | 0 | — |
| Navigation probe, 10 roles | — | 3 problems before the fix, 0 after |
| `npx playwright test` inventory-procurement, procurement-queue, analytics | 0 | 10 passed |
| `npm run test:pg` | not run | blocked (above) |

## PostgreSQL qualification, local Windows (2026-11-04)

**Passed locally on Windows** on commit `a5c6406` (Stage A code identical to `4a74388`), PostgreSQL 16.14 and
Node.js 22.23.4. Disposable worktree and cluster, 127.0.0.1:55433, fresh databases, never the live Coders' Cafe data.
Same commands as `ci.yml` jobs `postgres` and `web-e2e-postgres`; full stage table, skipped-test list, differences and
cleanup in `RELEASE_QUALIFICATION_A7.md`. Evidence: `C:\Users\cheta\RestoraTestVM\evidence\2026-11-04-qual-pg-a5c6406\`.

| Check | Exit | Result |
|---|---|---|
| `npm run db:pg:deploy`, `migrate status`, both drift checks | 0 | Applied; up to date; no difference |
| Typecheck (PostgreSQL client), lint | 0 | Clean |
| Security / tenant isolation / payments / idempotency / concurrency / Decimal (`ci.yml` file list) | 0 | 723 passed, 14 skipped, 0 failed |
| Full suite on PostgreSQL | 0 | 3,250 passed, 105 skipped (by design on PostgreSQL: SQLite / desktop-engine, SQLite backup and restore; plus 1 POSIX-path test skipped on Windows), 0 failed |
| Production build against PostgreSQL | 0 | Built |
| Browser E2E on PostgreSQL (`npx playwright test`, fresh `aharos_e2e_r1`) | 0 | **143 passed, 0 failed, 0 skipped** |

This covers what "PostgreSQL: still blocked" and "PostgreSQL: blocked, not equivalent" above listed as unverified. The
12 PostgreSQL-only tests and the whole Stage A suite now ran on PostgreSQL. `RATE_LIMIT_STORE=database` was not set in
that run; it was qualified separately (below).

## Windows desktop and database rate limit, local Windows (2026-11-04)

Automated qualification on commit `2d7e64d` (Stage A code identical to `4a74388`). Full tables, coverage and evidence
are in `RELEASE_QUALIFICATION_A7.md`.

| Check | Exit | Result |
|---|---|---|
| `npm run desktop:build` (with secret scan) | 0 | Built; scan clean (no `.env` in the disposable worktree) |
| `npm run desktop:e2e` (temporary data folders, print double) | 0 | **12 passed, 0 failed, 0 skipped**: passed locally on Windows |
| `npx electron-builder --dir --publish never` | 0 | Unpacked app only; no installer, not published |
| `npm run desktop:verify` | 0 | **42 / 42 passed**: passed locally on Windows |
| Live `%APPDATA%\Aharos` and the installed RC.5, before vs after | — | 194 files: 0 added, 0 removed, 0 modified; installed executables identical |
| Customer lookup with `RATE_LIMIT_STORE=database` on PostgreSQL (four targeted files) | 1 | **Not a passing run** (exit 1): 372 passed, 1 failed. The failure is the default-store test, run while the database store was set globally, so its precondition was untrue (an environment / configuration mismatch, not an application defect). The customer-lookup and shared-store tests in this run passed. |
| `tests/api/rate-limit-store.test.ts` alone, both rate-limit variables unset | 0 | **7 / 7 passed** |

What the rate-limit runs verified on PostgreSQL:
- The 61st lookup returned 429.
- Signing in again did not reset it.
- Lookup by ID and search were both limited.
- The Owner was exempt.
- Counters are stored as `policy:sha256`, with no email or IP.
- Store-level concurrency: 40 simultaneous hits counted exactly.

Simultaneous HTTP customer lookups at the limit were not covered by these runs; they passed in the final concurrency
tests (next section).

## Acceptance and final rate-limit tests (2026-11-04)

Covers the desktop acceptance, the owner walkthrough, HA-S4 and the final rate-limit concurrency tests. Full details
are in `RELEASE_QUALIFICATION_A7.md`.

In this section:
- **agent** means the agent drove the app in an isolated scratch environment;
- **owner-reported** means the owner's own result, not observed by the agent.

| Item | Type | Result |
|---|---|---|
| Desktop acceptance (HA-*) | agent + HA-00 Owner visual | 46 PASS, 0 FAIL, 4 NOT TESTED |
| Manual checklist MC-01 to MC-15 | owner-reported | PASS (15 / 15) |
| HA-S4 shared-POS PIN switching | agent, through the UI | PASS (15 checks) |
| Rate-limit concurrency Test A | agent, desktop in-memory | **PASS** |
| Rate-limit concurrency Test B | agent, fresh PostgreSQL | **PASS** |
| HA-H1 Epson TM-T88V, cash drawer | — | NOT TESTED |

Details for each row:
- **Desktop acceptance:**
  - 45 PASS agent-executed, plus HA-00 confirmed by the Owner on screen.
  - The 4 NOT TESTED at the time: HA-S4, HA-F6, HA-F9, HA-H1.
  - First-run script failures and corrected expectations are recorded in
    `C:\Users\cheta\RestoraTestVM\evidence\2026-11-04-human-acceptance\ACCEPTANCE-REPORT.md`.
- **MC-01 to MC-15:**
  - The owner's own report of 2026-11-04; not observed or independently inspected by the agent.
  - MC-02 could show only the empty state.
- **HA-S4:**
  - S4-08b passed on a targeted rerun; B-01 passed on the screenshot.
  - Evidence: `HA-S4-REPORT.md`, `ha-s4-results.json` and `ha-s4b-results.json`, in the same folder.
  - PIN switching by a person on the packaged app at the real counter is still outstanding.
- **Test A:**
  - 70 simultaneous lookups: 60 × HTTP 200, 10 × HTTP 429, 0 other.
  - Retry-After 600 s; no customer data in the refusals.
  - Evidence: `C:\Users\cheta\RestoraTestVM\final-rate-limit-qualification\evidence\test-a-desktop.json`.
- **Test B:**
  - 70 simultaneous lookups: 60 × HTTP 200, 10 × HTTP 429, 0 other.
  - Retry-After 600 s; database counter row count 70; no e-mail or IP in rate-limit keys.
  - Evidence: `test-b-postgres.json`, in the same folder.
- **HA-H1:** pending a supervised session.

Rate-limit policy: 60 lookups per 10 minutes per signed-in user without `customer.export`. It is a fixed window
beginning with the first hit, and refused requests count toward the limit.

**Stage A remains partially complete.** Automated results are not human acceptance. Still outstanding:
- HA-H1: the real Epson TM-T88V printer and the cash drawer (supervised session).
- A restore rehearsal through the native Windows dialogs. The automated backup / restore tests are not a human restore
  drill.
- Installer and test VM qualification, including the offline checks.
- PIN switching by a person on the packaged app at the real counter.
- The GitHub Linux CI run, still blocked by account billing; no job executed, and a local Windows pass is not that run.
- macOS qualification.
- The final Owner sign-off.

## Rollback

- Every step is its own commit; revert in reverse order (A6, A5 frontend, A5 backend, A4, A1–A3). No migration was
  added at any step, so the previous build runs against the same database.
- Runtime switch for the catalogue rule: `RBAC_CATALOGUE_SCOPE=strict` (organization-wide roles only).
- The route gate cannot be switched off in production (`NODE_ENV=production` always enforces), by design; rolling it
  back means reverting A4.
- The customer-lookup limit is a code constant (`RATE_POLICIES.customerLookup`); `RATE_LIMIT_DISABLED=true` turns all
  limits off (not for production).

## Before a release candidate

1. `npm run test:pg` on a disposable PostgreSQL database; investigate any difference from SQLite.
2. The manual checklist above, on a test build, with the Owner and the Manager.
3. Release notes reviewed with the Owner (D2 applies to every Manager; Admin / Area manager lose supplier and recipe
   approval).
4. Desktop build and the Windows VM checklist (`docs/handover/clean-windows-vm-test-checklist.md`); the installed RC.5
   contains none of Stage A.
5. Later stages remain: refund / payment thresholds, vendor payment safeguards, approval centre, stock adjustment and
   count approval, step-up for financial operations, failed-login monitoring and persistent rate limits, email /
   recovery unification, Owner MFA, Google sign-in, passkeys, POS terminal / PIN improvements, role templates.
