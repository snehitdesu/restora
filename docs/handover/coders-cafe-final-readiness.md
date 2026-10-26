# Coders' Cafe: final readiness of RESTORA Desktop (2026-10-26)

**Verdict: not ready for live service.** The software side is verified in source and on the packaged rc.4 build
(`dist-desktop/rc4/`, checksums in `docs/desktop-release-rc4.md`). Every café-side gate (clean machine, Epson paper,
menu, GST, recipes, offline day, training, owner signature) is still open.

Status words: **IMPLEMENTED** (in the source) · **AUTOMATED TESTED** (suites) · **PACKAGED TESTED** (desktop E2E /
desktop:verify on a build) · **MANUALLY VERIFIED** (a person saw it) · **HARDWARE VERIFIED** (real café hardware) ·
**BLOCKED** (cannot be done here; checklist ready).

## 1. Git state

| | Before this work | Now |
|---|---|---|
| Branch / HEAD | `feat/desktop-edition-phase1` @ `673ceef` (rc.3), never pushed | rc.4 source, tests and docs committed on top (source commit, then the release record) |
| Working tree | 8 `scripts/ops/*.mjs` line-ending-only changes; untracked rc.3 records, menu gap list, research, artifacts | rc.3 records and menu gap list committed; the 8 EOL-only files, `research/` and `artifacts/` left untouched and uncommitted |
| Remote | not pushed | not pushed, not merged, nothing published |

## 2. Status by area

| Area | Status | Evidence |
|---|---|---|
| RC.3 test failures (website manifest, roster time zone) | FIXED, AUTOMATED TESTED | `tests/site/website.test.ts`, `tests/ui/staff-ops-screens.test.tsx` (mutation-checked) |
| Scheduled automatic backups, retry, sleep / restart, no overlap, unsafe-state guard | IMPLEMENTED, AUTOMATED TESTED, PACKAGED TESTED | backup-schedule (15), backup (11), desktop E2E "restart", desktop:verify "automatic verified backup after start-up", Phase 0 copy rehearsal |
| Backup failure alerts (Owner / Manager only) | IMPLEMENTED, AUTOMATED TESTED, PACKAGED TESTED | backup-health (16 + 7 UI), desktop E2E (cashier refused) |
| Off-PC backup drive (verified copy, Owner + password) | IMPLEMENTED, AUTOMATED TESTED | backup (copy / unplugged / mismatch / rotation), session-security |
| Restore into a disposable data folder, restart, reconcile | AUTOMATED TESTED | `tests/qa/restaurant-day.test.ts` (every table identical; users, roles, menu, orders, payments, stock, recipes, suppliers, finance, printer settings; password valid) |
| Restore through the app (owner, reauth, undo) | PACKAGED TESTED (unpacked) | desktop E2E "restore from backup" |
| Restore drill by café staff on real hardware | BLOCKED | `backup-and-recovery-procedure.md` |
| SQLite suite | AUTOMATED TESTED: 2,698 passed, 11 skipped, 0 failed | `artifacts/rc4-verification/sqlite-summary.txt` |
| PostgreSQL suite | AUTOMATED TESTED: 2,627 passed, 82 skipped, 0 failed | `artifacts/rc4-verification/pg-summary.txt` |
| Desktop E2E on the rc.4 build | PACKAGED TESTED: 12/12 (fixed build) | `artifacts/rc4-verification/desktop-e2e-3.log` |
| rc.4 installer / portable, checksums, desktop:verify | PACKAGED TESTED: built, desktop:verify 42/42, payload 3,006/3,006 identical, SHA-256 recorded | `docs/desktop-release-rc4.md`, `dist-desktop/rc4/SHA256SUMS.txt` |
| Clean Windows install, upgrade rc.2 → rc.4, uninstall | BLOCKED (no separate PC / VM) | `clean-windows-vm-test-checklist.md` |
| Epson USB receipt and automatic KOT on paper | BLOCKED (no hardware) | `epson-usb-printer-setup.md` §1-8, sign-off §3 |
| Cash drawer | BLOCKED; RESTORA cannot kick a drawer through a USB driver (by design) | owner decision H2 |
| Menu (116 entries) | STAGED, not imported, all PENDING | `menu-staging/coders-cafe-menu-staging.csv` (149 price points) |
| Combos | DESIGN (option A recommended, no schema change) | `combo-design-coders-cafe.md` |
| Recipes, opening stock | BLOCKED on the chef | `menu-staging/chef-*.csv` (estimates kept separate, approval columns blank) |
| GST, service charge, rounding, discounts | BLOCKED on owner / accountant | `owner-decisions-coders-cafe.md` |
| Offline full-day rehearsal | AUTOMATED counterpart only; manual BLOCKED | sign-off §5 |
| Staff training | Guides written; training BLOCKED | `staff-guides/` |

## 3. Defects and findings of this pass

| # | Finding | Outcome |
|---|---|---|
| 1 | Website test demanded the site advertise the unreleased candidate | test corrected; site stays on rc.2; manifest script needs `--version` |
| 2 | Roster test computed Monday in UTC (fails Mon 00:00-05:30 IST) | test uses a fixed clock + 7 boundary cases; product was right |
| 3 | Backups only at start-up; failures silent; no off-PC copy; count-based retention | fixed (section 2) |
| 4 | Own bug found while building: a manual backup left a stale "next due" time (would show "overdue" 30 min later) | fixed before commit; mutation-checked test |
| 5 | Cashiers can give a discount of any size (audited, no limit) | owner decision P1, not changed |
| 6 | Server `myShifts` defaults to the UTC date when a caller omits `from` (no screen does) | noted, not changed |
| 7 | Stale `eslint-disable` for an unloaded rule in `tests/api/group4-routes.test.ts` | removed; full ESLint clean |
| 8 | `next build` needs more than the default ~2 GB Node heap on this PC | build with `NODE_OPTIONS=--max-old-space-size=4096` |
| 9 | Packaged check: a new install (no backup yet) never got a scheduled backup (two clock reads compared) | fixed in `backupSchedule.ts` before release; new test; desktop:verify 42/42; pre-fix package marked superseded |

## 4. Remaining launch blockers

Software: none known on the build PC. Publishing rc.4 (website, download host) waits for the owner's approval.
Café: every BLOCKED row in section 2, then `coders-cafe-acceptance-signoff.md` signed by the owner.

## 5. Installing and testing at Coders' Cafe (when the gates above pass)

1. On a separate Windows PC first: `clean-windows-vm-test-checklist.md` sections A-E with the rc.4 files whose SHA-256
   match `docs/desktop-release-rc4.md`.
2. Owner answers `owner-decisions-coders-cafe.md`; chef signs `menu-staging/chef-*.csv`.
3. At the café: back up the current installation (RESTORA menu → Back Up Now, and copy `%APPDATA%\Aharos\backups` to a
   USB drive), then install rc.4 over it (data is kept; a pre-migration backup is taken automatically).
4. Epson: `epson-usb-printer-setup.md` §1-8. Backup drive: `backup-and-recovery-procedure.md` "Weekly".
5. Import the approved menu on a copy first; check 10 items on the POS against the price list.
6. Offline rehearsal (sign-off §5) with test orders; training with `staff-guides/`.
7. Owner signs `coders-cafe-acceptance-signoff.md`.
