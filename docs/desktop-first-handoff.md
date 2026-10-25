# Desktop-first mission: continuation handoff

Last updated: 2026-10-25 (Phases 2-8 pass on this machine; manual and clean-machine items open). Nothing here is
committed: the user approves every commit, push, deploy and publish.

## Where the work is

- Worktree: `C:\Users\ADMIN\Downloads\food\.claude\worktrees\desktop-edition-phase1`
- Branch: `feat/desktop-edition-phase1`, base `9f38b98`; all work uncommitted (~100 changed / new paths).
- Main checkout (`C:\Users\ADMIN\Downloads\food`): untouched. Its 2 modified docs and untracked `backups/` are the user's.
- Phase 0 safety backup: `C:\Users\ADMIN\RESTORA-safety\phase0-2026-10-24` (keep).
- Installed app (`%LOCALAPPDATA%\Programs\Aharos5`, data `%APPDATA%\Aharos`): the user's real data. Never install,
  upgrade, uninstall or restore on this PC. Identity (appId `com.aharos.desktop`, `Aharos.exe`, `%APPDATA%\Aharos`) frozen.

## Phase status

| Phase | Status | Key document |
|---|---|---|
| 2 Desktop separation | PASS | `docs/desktop-architecture.md` §0, `docs/archived-features.md` |
| 3 Website | PASS locally (52/52 E2E); deployment awaits approval | `website/README.md` |
| 4 Install / upgrade | PASS on this machine; clean-machine items BLOCKED | `docs/install-upgrade-verification.md` |
| 5 Workflows | Automated + packaged PASS; manual items open | `docs/acceptance-matrix-coders-cafe.md` |
| 6 Stabilization | No open P0/P1; measurements recorded | `docs/install-upgrade-verification.md` (Measured) |
| 7 Release | Checks pass; preview installer built (not for distribution); real rc.2 needs an approved commit | `docs/desktop-release-candidate-2026-10-25.md` |
| 8 Handover | Handbook + checklist written; nothing signed | `docs/handover/` |

## Defects fixed this session

1. P1 kitchen-voided items stayed on the bill and were consumed (user's rule: manager removes, re-auth, audit, waste
   once). `docs/kitchen-void-billing.md`.
2. P1 first run killed early → install secret undecryptable (key store not persisted, or overwritten by a second
   launch) → app never started. `readOrRecoverSecret` + second launch `app.exit(0)`.
3. P1 first run killed before the first migration → unverifiable pre-migration backup → app never started.
   `upgrade.ts` backs up only when a migration is applied.
4. Website nav linked a non-existent `/login`.

## Verification (final code)

Typecheck and lint clean · SQLite 2605/2605 (11 skipped) · PostgreSQL 2540 (76 desktop-only skipped) · web build +
web E2E 160/160 · desktop E2E 10/10 · `desktop:verify` 42/42 ×3 · website vitest 14/14, E2E 52/52 · preview NSIS +
portable built, hashed, portable launched on a throwaway data folder.

## How to run heavy steps here (8 GB RAM)

Run them in the FOREGROUND with timeouts ≤ 590 s (Claude Code's reaper kills idle background jobs under memory
pressure): SQLite 4 shards (~3 min each), PG `bash $CLAUDE_JOB_DIR/tmp/pg-shard.sh <i> 4 <db>`, web E2E 6 shards
(the quality-sweep accessibility tests take ~7 min: run `--grep QUALITY-002` separately), `npm run desktop:build`,
`npx electron-builder --dir --publish never`, `npm run desktop:verify` (~6 min), `npm run desktop:e2e` (~2 min).

## USB printing (Windows-printer transport) 2026-10-25, rc.3

Decision taken: Windows-printer transport. Printer `transport = WINDOWS` (RESTORA Desktop only), role `BOTH`, paper
58 / 80 mm, opt-in `autoReceipt` (migration `20261027100000_windows_printing`, additive, SQLite + PG). The server
queues the ticket page (`src/integrations/printer/html.ts`) as a QUEUED PrintJob; the Electron main process
(`desktop/main/printAgent.ts`) claims due jobs over loopback (`POST /api/desktop/print-agent`, per-launch bearer token
only the server process gets), prints silently in a sandboxed script-less window (`usePrinterDefaultPageSize`, margins
= printable area) and reports: SPOOLED (Windows took it; never PRINTED), FAILED retryable (printer not listed / Chromium
refused: retried 15 s, 30 s, 60 s, 120 s, max 5 attempts) or FAILED not retryable (no answer in 60 s). Jobs older than
5 minutes are not printed by themselves; a job orphaned mid-print is "outcome unknown", never auto-retried. No drawer
kick over USB (refused in config). Network ESC/POS unchanged. Tests: `windows-printing`, `print-agent`,
`print-agent-route`, `printer-html`, UI printers dialog, desktop E2E "USB printer" (Electron print calls replaced by a
recorder in the main process). Physical Epson: `docs/handover/epson-usb-printer-setup.md` (NOT RUN).

## Next exact actions (need the owner)

Done 2026-10-25 (owner approved): diff reviewed and committed (`59eef25`…`796ea34`, not pushed); `1.0.0-rc.2` built,
verified and hashed (`docs/desktop-release-rc2.md`); upgrade rehearsal on a copy of the real database passed.

1. Push the branch / open a PR, upload rc.2 to a draft GitHub release: only on the owner's word.
2. (kept for reference) website `verified: true` only after step 3.
3. Clean Windows machine: `docs/handover/clean-windows-vm-test-checklist.md`.
4. Café: `docs/handover/coders-cafe-hardware-acceptance.md`, recipe / price sign-off by the chef, staff accounts,
   training, `docs/handover/coders-cafe-handover-checklist.md`.
5. Decide: website deployment target; whether the main app's `src/app/(site)` is removed (changes hosted `/`); whether
   the portable build should get its own data folder (changes upgrade semantics).
