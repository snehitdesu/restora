# Session handoff — 2026-11-17 (final-completion programme; stopped on usage limit)

Nothing committed, pushed, merged or deployed. The 2026-11-02 handoff below is history.

- **Phase 1** (`restora-next`, `phase1/qualification` @ `75a07a0`): full local SQLite regression **326 files, 3,830 passed,
  0 failed, 13 skipped** (guest-journey included). F-10.1 test fix → the proposed 4th commit is now **9 files**. Docs updated (master §10.7).
- **Phase 2** (this worktree, `phase2/engineering` @ `75a07a0`): P2-R21, P2-R20 fixed; P2-R18 reduced; OPS-K1 recall;
  OPS-N1 readable ready-notification; reconciliation-filter test jsdom fix. Focused tests 13 files 220/0/2; ESLint 30 files clean.
- **OPS-M1 (untested):** inventory/procurement errors named material ids → `src/server/services/displayNames.ts` + edits in
  `procurement.ts`, `inventory.ts`, `stockOps.ts`, `wastage.ts`, `reorder.ts`; new `tests/domain/staff-facing-names.test.ts`. NOT RUN, not linted.
- **Running at stop:** full Phase 2 regression in the disposable copy `C:\Users\ADMIN\.claude\jobs\0024855d\tmp\p2copy`
  (taken before OPS-M1). Logs: `C:\Users\ADMIN\Documents\restora-qualification-evidence\2026-11-17\p2-g*.log`.
- **Next:** (1) read `p2-g*.log`; (2) refresh the copy, run `staff-facing-names`, `inventory-procurement`, `purchasing-rules`,
  `advanced-inventory`, `setup-recipes-stock`, `coders-cafe-menu-import` tests + ESLint on the OPS-M1 files; (3) HTTP test for the
  recall route (kitchen 200; captain/cashier/store/accountant 403) via `tests/api/routeSupport.ts`; (4) fill "Session 3 checks"
  in `docs/phase2/PHASE_2_IMPLEMENTATION_LOG.md` and write the other `docs/final/*` docs.
- **Blocked (owner):** see `docs/final/RESTORA_FINAL_BLOCKER_REGISTER.md` R-1…R-9 (CI annotation B-10, tsc/build memory,
  PostgreSQL/Docker/browser/packaged desktop, restored DB copy, hosting decisions, Zod, commit approvals, `npm ci`).
- Verdicts unchanged: Phase 1 NOT COMPLETE (external blockers); Phase 2 IMPLEMENTED, NOT QUALIFIED; production BLOCKED BY EXTERNAL DEPENDENCIES.

---

# (history) Session handoff — 2026-11-02 (updated after the F1 / F2 fixes)

**Gate:** `docs/handover/deployment-gate-2026-11-02.md` (sections 1–14). **Audit:** `docs/handover/coders-cafe-audit-2026-11-02.md`
(data counts, acceptance numbers, findings F1–F6, feature matrix).
**Recommendation:** READY FOR CONTROLLED WINDOWS STAGING once the working tree is committed and CI is green on the new
SHA (build from that SHA); not ready for production.

## State

- Branch `engineering/mega`; HEAD = remote = PR #3 head `3de0d55` (the earlier uncommitted work, the F1 / F2 fixes and the
  CI test fixes are committed and pushed). PR #3 open, not merged. Nothing deployed or published.
- CI run 41420358863 on `3de0d55` (attempt 2): SQLite, PostgreSQL, both web E2E (141/141 + acceptance 7/7), Windows desktop
  PASS; macOS x64 / arm64 FAIL only at the artifact upload (GitHub artifact storage quota full, not touched). One
  intermittent failure of RES-003 (attempt 1) and one of the Windows restore-from-backup test (earlier run) passed on rerun,
  cause unknown: not called flaky, watch for repeats.
- Uncommitted: the rc.6 version bump (`package.json`, lockfile root, two handover docs; release target is rc.5, so revert
  it with `git restore` on those four files unless told otherwise) and the website work below.

## F1 / F2 (fixed in the working tree, verified locally)

- F1: the Menu screen's import now runs the reviewed Coders' Cafe importer (desktop only; preview, refusal on any
  conflict, per-record report). Tests: `tests/api/coders-cafe-menu-import.test.ts` 8/8, catalog UI 53/53.
- F2: tax charged without a GSTIN is kept as unclassified tax (never CGST / SGST) through invoice, credit notes, tax
  summary, reports, accounting export (balanced, own ledger, warning), reconciliation; direct sync waits for the
  accountant's ledger mapping. Tests: `tests/domain/tax-without-gstin.test.ts` 10/10.
- Acceptance on a disposable database: 31/31 (inventory tables in the audit §2). Regression groups, targeted `tsc` and
  `next lint`: gate row 1.2.

## RC.5 download website on Antideploy: LIVE at https://restora-download.antideploy.app (deployment a8455bf4-5888-4864-88bd-9e8b3b7d879b)

Deployed 2026-11-02 after the owner's "deploy". Antideploy: succeeded, healthy, automatic security scan completed with no
issues (scan 83dde1a0-50b2-45c8-ab72-fd66d6529294). Verified from outside: pages, labelling ("Unverified test build", known
limits, no "current release"/"verified"/"production-ready" claims), no bucket key in any page or JS chunk, and the public
download: `/download/windows` -> 302, `no-store`, fresh 600 s signed link each time -> 138,371,933 bytes, SHA-256
`b4d93952…c8d94f` (also by certutil). The first deploy (dec443e3…) had two defects found only on the live host and fixed in
the second: the not-published fallback redirected to `https://localhost:3000/...` (now a relative Location, regression test
added) and the footer said "Current release" for an unverified build.
**Incident to tell the owner:** a failing local Playwright run printed a signed link containing the bucket's access key ID
(`nak_live_…`) into the session output (the secret key was not printed; the link expired in 10 minutes). Cause: Next loads
`website/.env`. Fixed: `playwright.config.ts` blanks the bucket variables so tests cannot reach the real bucket. Whether to
rotate the bucket key is the owner's call (console only; not possible through the API as far as known).
Still uncommitted: all `website/` changes, `.antideploy.json` and the rc.6 bump.

State after steps 1-3: Antideploy account `snehitdesu0755@gmail.com`; application `restora-website`
(`3c20882d-d927-43d8-8bcf-f8c372bb6419`, address `restora-download.antideploy.app`, id in `website/.antideploy.json`);
one private bucket `app.files` (ap-southeast-1, path-style; settings in the git-ignored `website/.env`, never print them);
object `releases/1.0.0-rc.5/RESTORA-Setup-1.0.0-rc.5.exe` uploaded and read back through a signed GET: 138,371,933 bytes,
SHA-256 `b4d93952…c8d94f`. Deploy package = 81 files, 3.37 MiB, no `.env`.

Target stays **1.0.0-rc.5**: only the recorded installer `RESTORA-Setup-1.0.0-rc.5.exe`, 138,371,933 bytes, SHA-256
`b4d93952842ef1ebc1e55f12722dd07c3f2291bd9f0f84a9af078c2cc2c8d94f` (on this PC: `.next-desktop\standalone\dist-desktop\`;
the `dist-desktop\` file of the same name, `604cd8f0…`, is a later rebuild and must not be used; the upload script refuses it).
`website/` stays `verified: false`; the download is the labelled **Unverified test build** (owner decision, manifest
`unverifiedTestBuild`), Windows installer only, with its known limits, SHA-256 and `certutil` check.

- Done (uncommitted, `website/` only): signed-link download from a private bucket (`src/site/s3presign.ts`, `release.ts`,
  `/download/[target]` route; Node crypto, no new dependencies), test-build labelling, `scripts/upload-release.ts`,
  `start` script no longer pins `-p 3200` (honours `PORT`), `.gitignore` covers `.env*`, README, tests.
- Checks run (after `npm ci` in `website/`; its `node_modules` had been empty, which caused the three `@axe-core/playwright`
  typecheck errors, a local setup gap and not a code defect): typecheck, lint, unit 18/18, `next build`, Playwright 52/52
  on the production build, bucket-mode redirect smoke test (600 s signed link, `no-store`, no secret in page or link).
  The first E2E download test was updated to the approved behaviour.
- Deploy package: `git ls-files -co --exclude-standard` inside `website/` = 80 files, 3.37 MiB (limit 28 MiB), no `.env`,
  `node_modules`, `.next`, keys; credential scan clean (only AWS's published documentation example key in a test).
- Site needs a server (dynamic `/download`), so it uses the Free plan's one live server app (the account had no other apps).
- The Antideploy token lives only in `~/.antideploy/config.json` (revoke at https://antideploy.com/tokens). Next: after the
  owner's approval, deploy the package (`git ls-files -co --exclude-standard` inside `website/`, tar.gz, POST /api/v1/deploy),
  watch the task, read `summary` / `security`, then verify the live pages and download the file from the public URL and
  check its SHA-256. Nothing from `website/` is committed yet.

## Open decisions

- Owner / accountant: seller GSTIN + legal name, or the treatment of tax charged without a GSTIN (gate 6.6, 14.4).
- Chef approvals (124 dish + 25 batch drafts), stock count of the other materials, packaging prices, pending suppliers
  (gate 7.2–7.4, 14.5, 14.6).
- RC5 downloads: no public host; the recorded RC5 does not contain the Coders' Cafe import or these fixes.

## Constraints still in force

No merge, deploy, release / upload, production migration, live-data change, QR token rotation; SBI UPI out of scope and
disabled; no force-push; commits and pushes only with authorization. Never print database credentials. Do not install
over the RESTORA 1.0.0-rc.5 installation on this PC (`%APPDATA%\Aharos`). About 1 GB free memory: one test group at a
time; full `tsc` / `next build` / `desktop:dist` belong in CI or on a bigger machine.

## Next steps

1. After authorization: commit, push (no force), confirm CI on the new SHA (full suite, PostgreSQL migration +
   drift check + typecheck against the PostgreSQL client, desktop E2E incl. the updated STARTER-001).
2. Build the staging installer from that SHA on a PC with ≥ 8 GB free; record SHA-256.
3. Checklist A–F (F9–F11 added for F1 / F2) on a non-café Windows PC / VM; owner / accountant / chef items; café hardware.
4. Website: choose a public host, approve upload + deploy + Vercel protection change; then rerun the download checks
   against the public URLs.
