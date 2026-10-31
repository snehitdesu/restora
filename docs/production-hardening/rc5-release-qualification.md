# RESTORA RC.5 — release qualification (Phase 4)

Status (2026-10-30): **RC.5 is NOT READY: NO-GO.** See "2026-10-30 completion pass" for the current state and
blockers. Original record from 2026-10-28 follows: recorded 2026-10-28 on Prashanth's laptop; nothing pushed, merged,
deployed, published or re-versioned (still `1.0.0-rc.4`). `%APPDATA%\Aharos` (RC.1, in use) verified byte-identical to
its 2026-10-28 13:24 baseline after the run (10/10 files, none written after the gates started).

Evidence location:
- The session scratchpad named below (`scratchpad/…`) is temporary. Every log and script from it was copied to
  `C:\Users\cheta\RestoraTestVM\evidence\2026-10-28-node22\`, keeping the same sub-folder names: `gates-node22`,
  `remediation`, `clock`, `task4`, `final-node22`, plus `task-f3f4` and `f3f4-rerun`.
- The disposable PostgreSQL password is redacted in the copies.
- The Node 22 and PostgreSQL binaries used are in `C:\Users\cheta\RestoraTestVM\tools\runtime\`.

## 4.5 Automated regression on Node 22 (CI parity)

| | |
|---|---|
| Commit | `743f0a23c02163b984649e970c38e4e1c86595bc` (`fix/windows-release-gates`), clean tree except two untracked docs |
| Node / npm | v22.23.4 (official zip, SHA-256 `cbc74b5e…ce5f20` = nodejs.org `SHASUMS256.txt`) / 10.9.9 |
| Runner | `scratchpad/run-gates-node22.sh` (commands taken from `.github/workflows/ci.yml` and `release-readiness.md` §5.1) |
| Window | 13:47:42 → 16:15:53 IST (**2 h 28 min**) |
| Databases | SQLite files under `prisma/` (gitignored, per-process / per-suite); PostgreSQL 16.14 fresh cluster in the scratchpad, port 55433, five disposable databases; stopped at the end (G99b) |
| Logs | `scratchpad/gates-node22/` (`gates.tsv`, `progress.log`, one log per gate, `resources.csv`) |

| Gate | Command (short) | Exit | Time | Result |
|---|---|---|---|---|
| G01 | `npm ci` | 0 | 196 s | PASS |
| G02 | `prisma validate && prisma generate` | 0 | 22 s | PASS |
| G03 | SQLite `migrate deploy` + `migrate status` (fresh file) | 0 | 22 s | PASS |
| G04 | SQLite drift `migrate diff … --exit-code` | **1** | 8 s | **INVALID RUN**: P3006 "table Organization already exists" in the shadow database. The runner did not delete a stale `prisma/ci-shadow.db` from an earlier run (it deleted only the deploy database). Not evidence either way; rerun with a fresh shadow file |
| G05 | `npm run typecheck` | 0 | 17 s | PASS |
| G06 | `npm run lint` | 0 | 30 s | PASS |
| G07 | `npm test` (full SQLite) | **1** | 1,359 s | **INVALID RUN**: "Worker exited unexpectedly" (Tinypool) during the 14:15 memory-pressure event (1.9 GB free; Claude Code reaped its background shells); one jsdom test ran 316 s against a 20 s limit. No totals produced. Rerun required |
| G08 | `npm run build` | 0 | 455 s | PASS |
| G09a–c | `initdb`, `CREATE DATABASE` ×5 (single-user mode), `pg_ctl start` | 0 | 13 s | PASS |
| G10 | `npm run db:pg:deploy` + `migrate status` | 0 | 23 s | PASS |
| G11 | PG drift, committed history vs schema | 0 | 11 s | PASS (no difference) |
| G12 | PG drift, deployed database vs schema | 0 | 10 s | PASS (no difference) |
| G13 | PG client + typecheck + lint | 0 | 163 s | PASS |
| G14 | PG security / money / concurrency (CI file list) | 0 | 275 s | **PASS: 29 files, 633 passed, 11 skipped** |
| G15 | PG this-pass files (7) | 0 | 137 s | **PASS: 119 passed** |
| G16 | PG full suite, fresh `aharos_test` | **1** | 3,028 s | **FAIL: 2,821 passed, 4 failed, 91 skipped (2,916); 233 files passed, 4 failed, 5 skipped**. See below |
| G17 | restore SQLite client | 0 | 8 s | PASS |
| G18a | `npm run e2e` (build + 141 browser specs, SQLite) | **1** | 1,400 s | **FAIL: 140 passed, 1 failed** (PAYMENT-004a, below) |
| G18b | `npm run e2e:investor` | 0 | 53 s | **PASS: 4 passed** |
| G18c | `npm run e2e:acceptance` | 0 | 55 s | **PASS: 7 passed** |
| G19a | `npm run desktop:build` | 0 | 109 s | PASS |
| G19b | `npm run desktop:e2e` (Electron, unpacked, temp `AHAROS_DATA_DIR`) | 0 | 145 s | **PASS: 12 passed** |
| G20a | `electron-builder --dir --publish never` | 0 | 45 s | PASS |
| G20b | `npm run desktop:verify` | 0 | 90 s | **PASS: 42/42 packaged-app checks** |
| G18d | Browser E2E on PostgreSQL (`ci.yml` job `web-e2e-postgres`; **never run on Windows before**) | **1** | 1,188 s | **FAIL: 139 passed, 2 failed** (PAYMENT-004a, SF-002) |
| G99 | restore SQLite client; stop scratch PostgreSQL | 0 | 4 s | done |

Skipped tests are not counted as passes (the 11 / 91 are the engine-specific sections, as in earlier runs).

### Failures: analysis so far (no code changed)

| # | Test | Engine | Classification | Evidence | Next step |
|---|---|---|---|---|---|
| F1 | e2e `PAYMENT-004a` lost response on payment creation | SQLite **and** PostgreSQL | **Test defect (locator), product behaviour correct.** After the lost response the dialog shows **two** `role="alert"` elements: the safety warning "A payment was started but not confirmed… Do not charge the guest again" and "Network error — check the connection and try again". The test asserts `dlg.getByRole("alert")` (`e2e/payment.spec.ts:106`), which Playwright's strict mode refuses when both are present. Whether the warning has rendered by then depends on timing (the dialog reloads the order after a failed create, `PaymentDialog.tsx:174`), which is why it passed on Node 24 (Run 2) | Playwright error text lists both elements; `e2e/.results/payment-…-66f1b-…/` | Proposed fix: filter the assertion to the network-error alert (same pattern as T7). The test's money assertions (one payment, no second charge) are untouched. **Not applied; needs approval** |
| F2 | e2e `SF-002` price change + sold out in the guest cart | PostgreSQL only | **Unexplained FAIL.** The page charges the server price (₹45; total ₹47.25) and blocks checkout for the sold-out item (correct), but the notice "The café changed the price of Masala Chai" is not shown | `e2e/.results/storefront-…-e9c5c-…/error-context.md` page snapshot | Investigate the price-change detection on PostgreSQL (Decimal serialization of the remembered vs current price is the first suspect). Guest QR ordering is **not served** by the desktop edition, so this affects the hosted path, not the desktop pilot |
| F3 | `finance-p4` vendor advances reduce net payable | PostgreSQL | **Unexplained FAIL**: `expected 0 to be 150` (`tests/domain/finance-p4.test.ts:379`) | G16 log | Rerun alone on a fresh database; if it passes, look for data left by another file (as T2); if it fails, a defect |
| F4 | `reorder` C5b demand covered only by drafts is listed | PostgreSQL | **Unexplained FAIL**: item expected hidden was listed | G16 log | Same as F3 |
| F5 | `bill-printing` no receipt printer → clear refusal | PostgreSQL | Probable load timeout (960 s) during the memory event | G16 log | Rerun alone |
| F6 | `recipes` draft-only item surfaced as unmapped | PostgreSQL | Probable load timeout (877 s) during the memory event | G16 log | Rerun alone |

### Remediation reruns (approved 2026-10-28, Node 22, same commit `743f0a2` + the PAYMENT-004a test edit)

Logs: `scratchpad/remediation/` (`remediation.tsv`, one log per step). One job at a time; disposable databases only;
`%APPDATA%\Aharos` re-verified identical (10/10) afterwards. Before these runs, the previous session's PostgreSQL
(PID 5128, port 55432, `…/cfc421d9…/scratchpad/pgdata`, no client connections) was stopped with `pg_ctl -m fast stop`
(exit 0).

| Step | Command | Exit | Time | Result |
|---|---|---|---|---|
| R2 SQLite drift | `prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma --shadow-database-url file:<scratchpad>/drift-shadow-<ts>.db --exit-code` | 0 | 69 s | **PASS: "No difference detected"**. G04's failure was the stale shadow file |
| R3 full SQLite suite, alone | `DATABASE_URL=file:./ci-build.db npm test -- --reporter=dot --maxWorkers=4 --minWorkers=1` (worker cap only to fit memory; nothing skipped or relaxed) | **1** | 1,030 s | **FAIL: 2,901 passed, 4 failed, 11 skipped (2,916); 238 files passed, 4 failed**. Lowest free RAM 3.17 GB; 7 short paging bursts (above 500 page-ins/s) |
| S-kot-lifecycle-timestamps | `npx vitest run tests/domain/kot-lifecycle-timestamps.test.ts` | 0 | 12 s | 15 passed |
| S-inventory-procurement | `npx vitest run tests/domain/inventory-procurement.test.ts` | 0 | 12 s | 25 passed |
| S-split-billing | `npx vitest run tests/domain/split-billing.test.ts` | 0 | 15 s | 28 passed |
| S-reauth-client | `npx vitest run tests/auth/reauth-client.test.ts` | 0 | 13 s | 9 passed |
| P-finance-p4 | `TEST_DATABASE_URL=<pg>/rf_1 npx vitest run tests/domain/finance-p4.test.ts` (fresh database) | 0 | 13 s | 19 passed |
| P-reorder | same, `rf_2`, `tests/domain/reorder.test.ts` | 0 | 10 s | 41 passed |
| P-bill-printing | same, `rf_3`, `tests/domain/bill-printing.test.ts` | 0 | 10 s | 6 passed |
| P-recipes | same, `rf_4`, `tests/domain/recipes.test.ts` | 0 | 11 s | 9 passed |
| E-pg | `next build` (PostgreSQL client) + `E2E_DATABASE_URL=<pg>/rf_e2e npx playwright test e2e/payment.spec.ts` | 0 | 252 s | **11 passed, PAYMENT-004a included** |
| E-sqlite | `npm run build` + `npx playwright test e2e/payment.spec.ts` | 0 | 121 s | **11 passed, PAYMENT-004a included** |
| Z | restore SQLite client; stop scratch PostgreSQL | 0 | 14 s | done |

### Failure classification (after the reruns)

| # | Test | Where it failed | Isolated rerun | Classification | Root cause / evidence | Action |
|---|---|---|---|---|---|---|
| F1 | e2e PAYMENT-004a | G18a, G18d | PASS on both engines | **Test defect, FIXED** | Ambiguous `getByRole("alert")`: the dialog correctly shows two alerts (network error **and** "payment started but not confirmed — do not charge again"); strict mode refused | `e2e/payment.spec.ts:106` now targets `getByRole("alert").filter({ hasText: "Network error" })`. Every money assertion is unchanged: one create request, Charge disabled, "Do not charge the guest again", one SUCCESS payment of ₹168 |
| F2 | e2e SF-002 (guest QR price change) | G18d (PostgreSQL) | not rerun | **Test race; no product defect** | Playwright trace (monotonic ms): the manager's chai price POST at 1085226.2, the guest page's **first** `/quote` at 1085227.0 (0.8 ms later), answered at 1085359.4 with ₹45. That quote repriced the cart (and saved ₹45 to `sessionStorage`) **before** `g.reload()`, so after the reload there is no difference to announce. The test waits for `cart-total` = ₹336, but that element shows the **client estimate** while no quote exists (`GuestCartScreen.tsx:43`), so the wait does not prove the server priced the cart. Server price was charged and the sold-out item blocked throughout. Minor UX note: the "prices updated" notice is in-memory and does not survive a reload | **Proposed (not applied):** in SF-002, wait for the first `/quote` response (for example `page.waitForResponse(r => r.url().endsWith("/quote") && r.ok())` around the "View cart" click) before changing the price. No assertion is removed |
| F3 | finance-p4 vendor advances | G16 (PostgreSQL full suite, shared database) | PASS (19/19, fresh database) | **Contamination / ordering in the shared full-suite run (probable; mechanism not proven)** | Failed in 33 ms (not a timeout) with advances 0 instead of 150; passes alone | Re-run inside the next full PostgreSQL suite; if it recurs, instrument `vendorAging` for rows from other files |
| F4 | reorder C5b | G16 | PASS (41/41, fresh database) | Same as F3 (probable; mechanism not proven) | Failed in 55 ms; passes alone | Same as F3 |
| F5 | bill-printing | G16 | PASS (6/6) | **Resource** | 960 s hang during the 14:15 memory event | None beyond a calmer full run |
| F6 | recipes | G16 | PASS (9/9) | **Resource** | 877 s hang during the memory event | None beyond a calmer full run |
| F7 | reauth-client purchase bill cancel | R3 | PASS (9/9) | **Resource** | 136 s against a 20 s limit | — |
| F8 | split-billing E1 | R3 | PASS (28/28) | **Resource** | 20 s timeout | — |
| F9 | kot-lifecycle-timestamps | R3 | PASS (15/15) | **Intermittent; probable real low-severity defect (clock-source mismatch), not reproduced in isolation** | `createdAt` 1793187232933 > `acceptedAt` 1793187232932. `Kot.createdAt` is `@default(now())` (Prisma query engine), `acceptedAt` is set from the JavaScript clock (`KOT_STAMP`, `kot.ts:89`); the two can disagree by about 1 ms | Decide: stamp both from one clock (pass `createdAt` explicitly, or read the database clock for the transitions). Impact: about 1 ms in kitchen timings; ordering checks |
| F10 | inventory-procurement unmapped-sale | R3 | PASS (25/25) | **Same class as F9 (probable)** | `RecipeVersion.effectiveFrom` is `@default(now())` (engine clock); `getActiveVersionForMenuItem` defaults `at = new Date()` (JavaScript clock) (`recipe.ts:73`), so a version created about 1 ms "in the future" is not yet active. The sub-recipe check already guards this with `Math.max(Date.now(), effectiveFrom)` (`recipe.ts:467`); the unmapped-sale path (`unmapped.ts:79`) does not | Proposed minimal fix (not applied): the same `Math.max` guard, or set `effectiveFrom` explicitly from the JavaScript clock at creation. Real-world trigger needs mapping within about 1 ms of creating the version; low severity |

**Net:** no confirmed payment, refund, discount, authorization or tenant-isolation defect. One test defect fixed (F1);
one test race documented with a proposed fix (F2); one probable low-severity clock defect class (F9, F10) needing an
owner decision; two unproven full-suite contaminations (F3, F4); five resource timeouts. **A clean full PostgreSQL
suite and a clean full SQLite suite on Node 22 have still not been achieved**, so 4.5 stays **NOT PASSED**.

### Approved fixes and re-diagnosis (owner's continuation approval, 2026-10-28 evening)

**F2 / SF-002: root cause confirmed; test fixed (no product change).** `useServerQuote` (`src/features/guest/storefront.tsx:226-259`)
compares each quote line with the cart's remembered price and, on a difference, re-prices the line **and** sets
`repriced`, which shows "The café changed the price of …". So the product announces a change correctly, including in the
race. The test was racy: it waited for `cart-total` = ₹336, which the page also shows for its own estimate before any
quote. The first quote could then be sent after the manager's price change (the trace shows 0.8 ms after). The page
re-priced and announced it **before** `g.reload()`, and the reload cleared the in-memory notice. Fix
(`e2e/storefront.spec.ts`): after ₹336, wait for "Prices and GST confirmed by the café just now." (rendered only when
a server quote exists, `GuestCartScreen.tsx:186-187`) and re-check ₹336. The price change therefore happens after the
server has priced the cart at the old price, which is the scenario the test describes. No assertion was removed. Price
validation, sold-out blocking and checkout pricing code are untouched.

**F9 / F10: root cause confirmed — clock-source mismatch (not time zone, serialization or database engine).**
- Prisma's `@default(now())` is filled by the Prisma query engine (native code, the precise OS clock).
- Node's `Date.now()` on Windows runs **behind** that clock.
- Probe (`scratchpad/clock/clock-probe.cjs`, scratch copy of a migrated SQLite database, Node 22, 3,000 creates): in
  **2,992 / 3,000** the engine's `createdAt` was later than a `Date.now()` read *after* the create returned, by up
  to **7 ms**; never earlier than a read before it.
- Separately, `Date.now()` measured 4.8–22.9 ms behind `performance.timeOrigin + performance.now()`. The Windows timer
  resolution is 8 ms (coarsest 15.6 ms).
- So any code that compares a database-default stamp with a JavaScript `new Date()` can see time go backwards by a few
  milliseconds. Both engines are affected, because Prisma generates the value in both.

Fix (minimal, both sites authorised):
- `src/server/services/kot.ts` `createKOTsForOrder`: `createdAt` and `printedAt` take one `new Date()`, the clock
  `updateKOTStatus` already uses for `acceptedAt` / `startedAt` / `readyAt` / `servedAt`.
- `src/server/services/recipe.ts` `createRecipe` / `createRecipeVersion`: `effectiveFrom` defaults to `new Date()`, the
  clock `getActiveVersion` compares it with. An explicit `effectiveFrom` is still honoured.
- No schema change, no migration, no rewrite of stored rows. Field meanings are unchanged: "created when the ticket was
  made" and "effective from when the version was created".

Regression tests: these hold the JavaScript clock 5 s behind the engine with `vi.useFakeTimers({ toFake: ["Date"] })`
(pattern already used in `tests/auth/owner-recovery.test.ts`), so they fail deterministically without the fix on any OS:
- `kot-lifecycle-timestamps`: "createdAt comes from the clock the lifecycle stamps use…"
- `recipes`: "a version approved straight after it is created is already in effect…"

Proof (SQLite, Node 22, logs in `scratchpad/task4/`):

| Run | Exit | Result |
|---|---|---|
| Without the fix (fix stashed) | 1 | **2 failed** (exactly the two new tests), 24 passed |
| With the fix | 0 | 51 passed (`kot-lifecycle-timestamps`, `recipes`, `inventory-procurement`) |

**F3 / F4: re-diagnosed as the same clock mismatch (not contamination), from code reading plus the probe above.**
- F3: `VendorPayment.paidAt` is `@default(now())`, and `vendorAging` filters `paidAt <= asOf` with `asOf = new Date()`
  (`vendorFinance.ts:46,54`). A payment recorded a few ms earlier is "in the future" and left out, which explains
  `expected 0 to be 150`.
- F4: the test's draft PO gets an engine `createdAt`, and `computeReorder` filters `createdAt <= asOf`
  (`reorder.ts:325-333`).
- These read-side sites were **not** in the approved scope and are **not changed**. A complete fix needs a decision:
  - (a) stamp `@default(now())` columns from the JavaScript clock where they are written, site by site; or
  - (b) one Prisma client extension that fills `now()` defaults from the JavaScript clock for top-level creates.
    Nested creates would still need (a).
  - Impact: a record written within ~20 ms of an "as of now" read is missing from that read. Nothing is lost or
    mis-stored, and human-paced use does not hit it. Severity low, but it makes the full suites flaky on Windows.

### F3 / F4 fixed: option (a), approved by the owner on 2026-10-28

**Exact mismatch in each failing test:**
- **F3** (`finance-p4` "advances … reduce the net payable"):
  - `payVendor` let the engine fill `VendorPayment.paidAt` (`@default(now())`).
  - The next `vendorAging` call took `asOf = new Date()` and filtered `paidAt <= asOf` (`vendorFinance.ts:54`).
  - The engine stamp was a few ms after `asOf`, so the ₹150 advance was left out: `expected +0 to be 150`.
- **F4** (`reorder` C5b):
  - The test's `po()` helper creates the draft PO directly through Prisma, so the engine fills `createdAt`.
  - `computeReorder` then counts open documents with `createdAt <= asOf` (`reorder.ts:325-333`), where `asOf` is a
    JavaScript `new Date()`.
  - The PO was "created after asOf", not counted, and the material came back as an uncovered row:
    `expected { …(39) } to be undefined`.

**Fix (write sites only; no read query, schema, migration, global Prisma behaviour or stored row changed):**
- `src/server/services/procurement.ts` stamps these from the JavaScript clock `new Date()`:
  - `payVendor`: `paidAt`.
  - `createIndentInTx`, `createPurchaseOrderInTx` and `createGRN`: `createdAt`.
- These are the only product write sites of the four columns those two reads compare. `raiseReorderPurchaseOrders` and
  `raiseReorderIndent` create through the `…InTx` functions, so they are covered too.
- `tests/domain/reorder.test.ts`: the `po()` / `indent()` / `grn()` fixtures stamp `createdAt` the same way, as the
  services now do. No assertion changed.
- Amounts, aging buckets, net payable, reorder quantities, draft-cover rules, tenant / outlet scoping
  (`authorizedOutletIds`, `organizationId` filters) and permission checks are untouched.
- The stale-screen 409 (C6–C7) still holds: a PO raised later gets a later JavaScript stamp.

**Regression tests** (fake `Date` held 5 s behind the engine, as for F9 / F10):
- `finance-p4`: "an advance is in the aging read straight after it is recorded".
- `reorder` C5c: "a PO, indent or draft GRN just created by the services already counts as incoming". It goes
  through `createPurchaseOrder`, `createIndent` and `createGRN`.

| Run (SQLite, Node 22; logs in `C:\Users\cheta\RestoraTestVM\evidence\2026-10-28-node22\task-f3f4\`) | Exit | Result |
|---|---|---|
| Without the fix (`procurement.ts` stashed, new tests present) | 1 | **2 failed**, exactly C5c and the new advance test (`expected 1793202074460 to be less than or equal to 1793202069447`; `expected { …(39) } to be undefined`); 60 passed |
| With the fix (`finance-p4`, `reorder`, `inventory-procurement`) | 0 | 87 passed |

### Final Node 22 regression after the fixes (2026-10-28, 19:20–20:58 IST)

Node v22.23.4, npm 10.9.9. The code was `743f0a2` plus the uncommitted fixes above (6 files, +58 / −6). Every gate
ran sequentially with one runner, against fresh scratch databases: PostgreSQL on 127.0.0.1:55433 under
`timezone=Asia/Kolkata`. Logs: `RestoraTestVM\evidence\2026-10-28-node22\final-node22\`.

| Gate | Exit | Result |
|---|---|---|
| G01 `npm ci` | 0 | 179 s |
| G02 prisma validate + generate | 0 | |
| G03 SQLite migrate deploy + status | 0 | |
| G04 SQLite drift (migrations vs schema, fresh shadow) | 0 | "No difference detected." |
| G05 typecheck | 0 | |
| G06 lint | 0 | "✔ No ESLint warnings or errors" |
| G07 SQLite full suite (`--maxWorkers=3`) | **1** | Files 1 failed / 241 passed (242). Tests **1 failed / 2,906 passed / 11 skipped** (2,918). The failure is **F3** (`finance-p4` vendor advances, `expected +0 to be 150`) |
| G08 web build | 0 | |
| G10 PG migrate deploy + status | 0 | |
| G11 / G12 PG drift (history; deployed DB) | 0 / 0 | no difference |
| G13 PG client typecheck + lint | 0 | |
| G14 PG security set | 0 | 633 passed / 11 skipped (644), 29 files + 1 skipped |
| G15 PG this-pass set (refunds, discounts, split, payment hardening, RFQ, reservations) | 0 | 119 passed (119) |
| G16 PG full suite (`--maxWorkers=3`) | **1** | Files 1 failed / 236 passed / 5 skipped (242). Tests **1 failed / 2,826 passed / 91 skipped** (2,918). The failure is **F4** (`reorder` C5b, draft-covered demand) |
| G18a web E2E (SQLite) | 0 | **141 passed**, including SF-002 and PAYMENT-004a |
| G18b investor E2E | 0 | 4 passed |
| G18c acceptance E2E | 0 | 7 passed |
| G18d web E2E (PostgreSQL) | 0 | **141 passed** |
| G19a desktop build | 0 | |
| G19b desktop E2E | 0 | 12 passed |
| G20a desktop pack (`--dir --publish never`) | 0 | |
| G20b packaged-app verify | 0 | 42 / 42 checks |
| G99 restore SQLite client; stop PG | 0 / 0 | port 55433 closed afterwards |

Skips:
- PostgreSQL has 80 more skips than SQLite (91 against 11).
  - 60 of them come from the 5 files skipped whole on PostgreSQL: `desktop-sync` 38, `upgrade-restore` 8,
    `bootstrap` 8, `first-run` 3, `test-database-isolation` 3. These are SQLite / desktop suites, and all of them run
    in G07.
  - The other 20 are engine-gated tests inside files that do run.
- This change added no skip. The diff touches no skip or `.only`.

Reading:
- **F1, F2/SF-002, F5–F10 did not recur.** F9 and F10 are fixed. SF-002 and PAYMENT-004a now pass in both E2E runs.
- **The only failures are F3 (SQLite) and F4 (PG).** Each fails in one engine and passes in the other, which matches
  the intermittent clock-mismatch diagnosis above.
- So 4.5 is still **NOT PASSED**. It needs the F3/F4 decision (option a or b), then one more clean full run of both
  suites.
- **Desktop packaging and E2E: PASS. Web E2E on both engines: PASS. Typecheck, lint and drift: PASS.**

Protected data:
- After the run, all 10 files in `protected-appdata-baseline-20261028-132439.csv` (`%APPDATA%\Aharos`: config,
  database, backups) were byte-for-byte identical.
- No file under `%APPDATA%\Aharos` has a write time later than the baseline.

Resources: 158 samples; lowest free RAM 4.00 GB (20:33, desktop build); peak commit 17.43 GB; no crash.

### Rerun after the F3 / F4 fix (2026-10-28, 21:12–23:13 IST): 4.5 PASSED

- Same gates and order as above, Node v22.23.4, one runner.
- Code: `743f0a2` plus all the uncommitted fixes (9 files, +116 / −16; no skip or `.only` added).
- PostgreSQL: a new disposable cluster, initialised for this run in `RestoraTestVM\scratch-db\pgdata-f3f4` (port
  55433, Asia/Kolkata), stopped at the end.
- Logs: `RestoraTestVM\evidence\2026-10-28-node22\f3f4-rerun\`. Script: `RestoraTestVM\tools\run-f3f4-rerun-node22.sh`.

| Gate | Exit | Result |
|---|---|---|
| G01–G06 npm ci, prisma validate / generate, SQLite migrate, SQLite drift, typecheck, lint | 0 | drift "No difference detected."; "✔ No ESLint warnings or errors" |
| G07 SQLite full suite | 0 | **242 / 242 files; 2,909 passed, 0 failed, 11 skipped (2,920)** |
| G08 web build | 0 | |
| G09a–G13 PG initdb, create databases, start, migrate, drift (history and deployed), PG-client typecheck + lint | 0 | both drifts "No difference detected." |
| G14 PG security set | 0 | 633 passed, 11 skipped (644) |
| G15 PG refunds / discounts / split / payment hardening / RFQ / reservations | 0 | 119 passed |
| G16 PG full suite | 0 | **237 files passed + 5 skipped; 2,829 passed, 0 failed, 91 skipped (2,920)** |
| G18a / G18d web E2E, SQLite / PostgreSQL | 0 / 0 | 141 passed / 141 passed |
| G18b investor / G18c acceptance E2E | 0 / 0 | 4 passed / 7 passed |
| G19a desktop build / G19b desktop E2E | 0 / 0 | 12 passed |
| G20a desktop pack / G20b packaged-app verify | 0 / 0 | 42 / 42 checks |
| G99 restore SQLite client / stop PG | 0 / 0 | port 55433 closed |

Notes:
- The total went from 2,918 to 2,920: the two new F3 / F4 regression tests. The skip counts are unchanged from the
  previous run (11 SQLite, 91 PG, explained above).
- **This is the first fully clean Node 22 run on this laptop.** Both full suites, both web E2E engines, the desktop
  E2E and the packaged-app checks all passed, and every failure F1–F10 is closed or fixed.
- Resources: 217 samples. Lowest free RAM was 1.85 GB at 21:16 (during `npm ci` / typecheck, with Cursor and Word
  open), and there was no crash or timeout.
- Protected data: `%APPDATA%\Aharos` was checked after the run. All 10 baseline files are identical, and no file has a
  write time after the baseline.

Status of 4.5: **PASSED** for the working tree described above. It must be committed as reviewed local commits, and
the RC.5 build made from that commit (see the owner handoff).

### Resources during the run

Sampled every 30 s from 15:33 (84 samples); the earlier part was measured by hand.

| Measure | Value |
|---|---|
| Lowest free RAM | **1.9 GB at about 14:15** (manual; coincides with G07's worker crash and the reaping of the background shells); 4.99 GB at 15:56:59 in the sampled window |
| Peak commit charge | 18.5 / 20.4 GB at about 13:25 (manual, before the run, with Chrome / Cursor open); 16.28 GB in the sampled window |
| Sustained paging | none in the sampled window (no sample above 500 page-ins/s) |
| Disk C: free | 369.9 GB → 368.6 GB at the end |

## 2026-10-30 completion pass: committed HEAD `8b4e7f9`

### Phase 2: gates rerun on the committed code

- **What was checked.** The commits after `743f0a2` (`7430107`, `45948c2`, `4c7c40b`, `8b4e7f9`) change 9 code and test
  files, +116 / −16. That is the same footprint as the tree that passed on 2026-10-28.
  - Fixes reviewed in the diff: `kot.ts` (`createdAt` / `printedAt`); `recipe.ts` (`effectiveFrom` ×2);
    `procurement.ts` (`paidAt`, and `createdAt` for indent, PO and GRN).
  - There is no global Prisma clock workaround.
  - Four regression tests pin the JavaScript clock 5 s behind the engine.
  - No assertion was removed or loosened. No `.skip` or `.only` was added.
- **How it ran.** Script `RestoraTestVM\tools\run-head-8b4e7f9-node22.sh`. It is identical to
  `run-f3f4-rerun-node22.sh` except for the log folder and the disposable PostgreSQL data folder.
- **Run details.** Node v22.23.4; 14:27 → 16:16 IST. Logs are in `RestoraTestVM\evidence\2026-10-30-head-8b4e7f9\`.

| Gate | Exit | Result |
|---|---|---|
| G01–G06 npm ci, prisma validate / generate, SQLite migrate, SQLite drift, typecheck, lint | 0 | drift "No difference detected." |
| G07 SQLite full suite | 0 | **242 / 242 files; 2,909 passed, 0 failed, 11 skipped (2,920)** |
| G08 web build | 0 | |
| G09a–G13 PG cluster, migrate, drift (history and deployed), PG-client typecheck + lint | 0 | both drifts "No difference detected." |
| G14 PG security / money / concurrency set | 0 | 633 passed, 11 skipped (644); 29 files + 1 skipped |
| G15 PG refunds / discounts / split / payment hardening / RFQ / reservations | 0 | 119 passed (119) |
| G16 PG full suite | 0 | **237 files passed + 5 skipped; 2,829 passed, 0 failed, 91 skipped (2,920)** |
| G18a / G18b / G18c web E2E (SQLite), investor, acceptance | 0 / 0 / 0 | 141 passed / 4 passed / 7 passed |
| G19a / G19b desktop build, desktop E2E | 0 / 0 | 12 passed |
| G20a / G20b desktop pack, packaged-app verify | 0 / 0 | 42 / 42 checks |
| **G18d web E2E (PostgreSQL)** | **1** | **140 passed, 1 failed**: QUALITY-001 phone 390×844, `/procurement/prices`, "Minified React error #418 (args: HTML)" |
| G99 restore SQLite client; stop PG | 0 / 0 | |

**Skips.** The counts are unchanged from 2026-10-28 and all have the same explanation as before:
- SQLite (11): engine-gated tests.
- PostgreSQL (91):
  - 60 come from 5 SQLite / desktop files that are skipped whole on PostgreSQL and run in G07.
  - 20 are engine-gated tests inside files that do run.
  - The remaining 11 equal SQLite's 11 in number (91 − 80). That they are the same tests was not checked one by one.
- No new skip was added.

**G18d failure: classification.**
- This is the known, unresolved, intermittent hydration error #418. See `docs/hydration-418-investigation.md` and
  release blocker #11.
- It shows the same signature as that record:
  - only in the QUALITY-001 console-error sweep;
  - "args: HTML" (an element-structure mismatch);
  - reproduced earlier only under a slow client plus a busy server;
  - in those reproductions, the server HTML was byte-identical between failing and clean loads.
- `/procurement/prices` is a page not seen with it before. The class is the same.
- It is **not caused by this change set**: no UI, page or component file changed since `743f0a2`.
- The same commit passed G18a (SQLite) with 141 / 141. On 2026-10-28 the same code passed G18d with 141 / 141.
- The failure artifacts are kept, with SHA-256 sums, in `evidence\2026-10-30-head-8b4e7f9\G18d-failure\`
  (`trace.zip`, screenshot, `error-context.md`).

**Targeted rerun** (`tools\rerun-g18d-quality-pg.sh`). It runs `quality-sweep.spec.ts` only, with `--repeat-each=3`,
on a new empty database on the same cluster. No code or test was changed.
- Attempt 1 ran no tests. The harness correctly refused the used `aharos_e2e` database ("needs a fresh, empty,
  disposable database"). Its log is kept in `g18d-rerun-attempt1-db-not-empty\`.
- Attempt 2 (new empty database `aharos_e2e_r1`): exit 0.
  - **62 passed, 0 failed** (47.6 min): 5 setup tests + 19 quality tests × 3.
  - QUALITY-001 phone 390×844, which includes `/procurement/prices`, passed **3 / 3**.
  - There was no #418 error.
  - Logs: `g18d-rerun\`.
  - **Reading:** the failure is intermittent. It does not reproduce on a quiet server, which matches the investigation
    record ("needs a slow client *and* a busy server"). This narrows nothing about the root cause.

Protected data: after the run, 10 / 10 files are identical to the baseline, and no file under `%APPDATA%\Aharos` has
been written since 14:00.

**Phase 2 status: NOT PASSED as a clean run.**
- 28 of 29 gates passed.
- The one failure is the pre-existing #418 risk, not a regression.
- Closing it needs one of two things:
  - a root cause and fix, following the plan in the investigation record; or
  - the owner's explicit acceptance of blocker #11 as an engineering risk.
- It must not be marked "fixed".

### Phase 3: authentic RC.4 artifacts

**BLOCKED, MISSING.**
- All of `C:\` was searched (the only drive, 213,367 candidate files). There is no RC.4-named file and no file
  matching any of the three manifest sizes.
- `verify-rc4.ps1` reports 3 × MISSING, `RESULT: REJECTED`.
- The files to bring from the RC.4 build machine (Windows 11 Pro 26300), copied offline:
  - `RESTORA-Setup-1.0.0-rc.4.exe` (138,196,598 B, `1d54e273…bd8a70`);
  - `RESTORA-Portable-1.0.0-rc.4.exe` (137,983,998 B, `f0ea9067…35fc2f`);
  - `RESTORA-Setup-1.0.0-rc.4.exe.blockmap` (145,316 B, `c47ffdd3…8e8dde`);
  - plus `SHA256SUMS.txt` and `artifacts\rc4-verification\`.
- The procedure is in `windows-install-upgrade-report.md` §3.0.

### Phase 5: physical hardware

**BLOCKED.** The printer is installed in Windows but not connected:
- Windows queue `EPSON TM-T88V Receipt`, driver `EPSON TM-T88V Receipt5`, port `ESDPRT001` (Epson USB).
- Status `NotAvailable` on 2026-10-30.
- No physical test was run, and none is claimed.

**Cash drawer: product gap, not a test failure.**
- `kickCashDrawer` (`src/server/services/printing.ts:422`) only uses printers whose transport is not `WINDOWS`.
- `docs/physical-printer-test.md` already says there is no raw USB ESC/POS driver.
- So a drawer cabled to this USB TM-T88V **cannot be opened by RESTORA**. Owner decision:
  - (a) use a network (Ethernet) ESC/POS printer for the drawer; or
  - (b) build the planned "escpos" USB driver (`desktop/main/hardware.ts:12`), as a scoped change with its own tests.

**Where the physical tests can run.**
- They cannot run in the test VM, because the VM's isolation forbids USB passthrough.
- They need an RC.5 build started on the host with `AHAROS_DATA_DIR` set to a scratch folder. That needs separate
  approval because it runs next to the live RC.1 install.
- The steps and expected results are in `docs/physical-printer-test.md`:
  - A.4–A.8 (check, test slip, real bill with GST lines, duplicate-send refusal, audited reprint, "Print failed" when
    unplugged, Retry);
  - B.1–B.3 (Windows / browser printing).

### Phase 6: distribution and security (code review, 2026-10-30)

| Area | Result |
|---|---|
| Renderer isolation | `app.enableSandbox()`; `sandbox`, `contextIsolation`, `webSecurity` on; `nodeIntegration` (also in workers) off; `allowRunningInsecureContent` off; DevTools only unpacked. Asserted by desktop E2E (`desktop.spec.ts:377`), which passed in G19b |
| Navigation / permissions | All permission requests and checks denied; `window.open` denied; `<webview>` blocked; `will-navigate` / `will-redirect` limited to the app origin; renderer requests limited to the local server and the app's own static files |
| IPC | 3 app calls (`info`, `printers`, `testPrint`) and 3 setup calls. Each checks the sender's frame / origin (`fromApp` / `fromSetup`); the printer name is validated against the OS list. The re-auth reply is only a hint: the server decides restore and backup-settings authorization |
| Electron fuses | RunAsNode, NODE_OPTIONS and `--inspect` off; cookie encryption (DPAPI); ASAR-only loading with integrity validation. Verified on the packed exe by `desktop:verify` (42 / 42) |
| Web security headers / CSP | Built from `src/server/config/securityHeaders.mjs` for every route; `/api/*` is `no-store`. Known low finding (unchanged): `script-src 'unsafe-inline'` |
| Auto-update | None (`publish: null`); upgrades are a manual install over the existing copy. Nothing to activate |
| Code signing / publisher | **Unsigned.** No certificate; signing only happens when `CSC_LINK` is provided. Expected: SmartScreen "Windows protected your PC / Unknown publisher" on the installer. **Not yet observed in the VM** (Checkpoint A) |
| Installer integrity | No RC.5 installer has been built (Checkpoint B). RC.4 hashes are pinned in the committed manifest; the RC.4 files are not present |

**Owner decision 2026-10-31:** VM troubleshooting and installed-app qualification are **DEFERRED**. They will be done
in a later session or on a separate disposable Windows laptop. The deferral does not count as a pass. No test, build,
installer or VM work has been started since.

**Mandatory blockers for an official RC.5 release.** Items 1, 3 and 5 are deferred; all six remain open.
1. Checkpoint A (DEFERRED): no usable isolated VM or disposable machine yet. The guest's evaluation licence shows as
   expired, and the guest shuts itself down.
2. The authentic RC.4 artifacts are missing.
3. Checkpoint B (DEFERRED): clean install, RC.4 → RC.5 upgrade, backup / restore on an installed copy, uninstall
   and interruption have not run.
4. G18d #418: a fix, or the owner's explicit risk acceptance, is needed.
5. Physical printing and cash-drawer acceptance (DEFERRED) have not been verified.
6. Owner decision on code signing: an unsigned installer is acceptable only as a documented risk for a single-site
   pilot that is installed by hand.

## Other Phase 4 sections

- **4.1 Hardware:** BLOCKED (HARDWARE UNAVAILABLE).
- **4.2 Electron security:** code review done (see the Phase 3 report and the owner handoff). Low findings: main-window
  CSP allows `script-src 'unsafe-inline'` (documented Next.js trade-off; the renderer's request filter blocks other
  origins); owner email written to `main.log` at first run.
- **4.3 Installer:** no RC.5 installer built; unsigned (no certificate); Defender / SmartScreen / uninstall pending in the VM.
- **4.4 "Received — confirm":** resolves the existing PENDING counter payment (`verifyPayment` on the same id), never
  creates a charge, refuses overpayment in the settling transaction, compare-and-set, audited with the actor; never
  available for gateway payments. Trust boundary: the cashier's attestation. Minor: the audit row does not mark a
  confirmation made after a lost response.
