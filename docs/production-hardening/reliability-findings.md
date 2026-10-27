# Reliability — Batch 2 (2026-10-27, second hardening pass)

## 2.1 QR-order latency and timeouts — VERIFIED (no change needed)

The historical ~23 s guest order against a ~20 s client timeout was already fixed (`073c98a`, `2fb5ae2`, in this
branch's history). Current code, read and re-tested:
- `src/features/guest/orderSubmit.ts`: one idempotent request per cart (the key survives a refresh,
  `session.ts`); 45 s per attempt; a timeout / 5xx / network error is "unknown", never "failed"; the same request is
  replayed after 2 s, 5 s, 10 s to learn the outcome; the guest is told the connection is slow after 8 s and gets a
  safe "check again" if it stays unknown.
- Server timing: both routers set timing headers and log slow requests with the request id
  (`src/server/api/router.ts`, `guestRouter.ts`), so a slow placement can be traced to its request.
- `npx vitest run tests/sync/desktop-sync.test.ts tests/sync/cloud-sync-api.test.ts tests/ui/guest-order-submit.test.ts`
  → 3 files, **68 passed**.
- Not done: no production-region or infrastructure change (out of scope); real-network latency needs the deployed
  stack.

## 2.2 Offline synchronization — VERIFIED by the existing suite; no new defect found

Design (`src/server/sync/runner.ts`, `mirror.ts`): durable outbox (`SyncOperation`) with stable operation ids the cloud
applies once (APPLIED / ALREADY / SUPERSEDED / CONFLICT); feed cursor rewound 30 s plus running orders re-offered (late
commits are not skipped); conflicts kept for a person; 401 stops all traffic (AUTH_REQUIRED); the desktop never decides
a payment. The 68 tests above cover repeated polls, lost feed position, restart, late commit behind the cursor, lost
response (no second acceptance / KOT), offline queueing in order, both sides accepting at once, cloud cancellation vs a
queued acceptance, revoked device, tenant scoping. Delivery is at-least-once with idempotent apply, not exactly-once.

## 2.3 Backup and restore durability — CONFIRMED BUG fixed

- **A backup whose manifest could not be written (disk full) left an orphan database copy** that no list shows and
  rotation never removes; every retry on a full disk left another whole copy, making the disk fuller.
  `createVerifiedBackup` now removes the renamed copy when its manifest fails; `copyBackupToSecondary` does the same on
  the backup drive, unless an earlier copy of that backup already has its manifest. (`desktop/runtime/backup.ts`)
- Tests (`tests/desktop/durable.test.ts`, fault injection on throwaway files): ENOSPC on the manifest → nothing left,
  next attempt fine; VACUUM failing → nothing left, earlier backups kept; full backup drive → nothing left on the drive,
  local backup stands. The first one **fails on the old code** (checked by restoring the previous file:
  `expected [ 'aharos-…-manual.db' ] to deeply equal []`) and passes on the new.
- `npx vitest run tests/desktop/durable.test.ts tests/desktop/backup.test.ts tests/desktop/upgrade-restore.test.ts tests/desktop/backup-schedule.test.ts`
  → 4 files, **42 passed**; after the second-copy test: durable.test.ts **9 passed**.
- Windows limits (unchanged, see Phase E): a directory cannot be flushed on Windows (NTFS journals the rename);
  `FlushFileBuffers` cannot defeat a drive that lies about its write cache. No power-cut experiment was run on this
  machine (hardware acceptance, Batch 5).

## 2.4 Desktop startup and stability — fixed what could be confirmed statically; runtime NOT VERIFIED

- **A crashed window page left a blank till.** No `render-process-gone` handler existed. Now the page is logged and
  reloaded, at most 3 times in 5 minutes (`mayReloadAfterCrash`, `desktop/main/policy.ts`); past that the person is
  told to restart RESTORA. Unit-tested (`tests/desktop/shell-policy.test.ts` → 20 passed, 1 skipped).
- **Unhandled promise rejections in the main process were never logged** (only a console warning). Now written to the
  RESTORA log file.
- `main.ts` bundled with esbuild as the desktop build does (ok) and type-checked (scoped `tsc` exit 0). Electron was not
  launched here (8 GB laptop rule); first-launch timings are already written to `logs/startup.jsonl` by the app.

## 2.5 Performance — nothing changed

No N+1, missing index or redundant polling was found with code evidence in the paths touched by this pass, and no
measurement could be taken here without running the app. The earlier storefront performance pass (2026-10-13) holds.
Measurement on the stronger machine: the `startup.jsonl` timings, `Server-Timing` headers, and the existing
`scripts/ops/contention-bench.mjs` / load-test scripts.
