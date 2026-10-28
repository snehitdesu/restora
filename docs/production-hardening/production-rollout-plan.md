# RESTORA — production rollout plan (desktop pilot)

Status: **DRAFT (Phase 5A, prepare only).** Executing any part on the restaurant computer is **Checkpoint D** and needs
the owner's written approval. Technical readiness is not authorisation to deploy.

## 1. What is rolled out

- One restaurant, one Windows computer, the **standalone desktop edition**: offline, counter payments only (cash / card
  terminal / UPI attested by the cashier through "Received — confirm").
- Not rolled out: guest QR ordering, online payments, cloud sync, SBI UPI integration, aggregators, mobile apps. The
  desktop edition does not serve these; see `pilot-readiness.md` §7–8.
- Version: RC.5, once named by the owner and built from a reviewed local commit. Never the `upgradetest` build.

## 2. Entry criteria (all PASS, or explicitly accepted in writing by the owner)

| # | Criterion | Evidence | Status 2026-10-28 |
|---|---|---|---|
| E1 | Node 22 regression clean: SQLite and PostgreSQL full suites, web and desktop E2E, typecheck, lint, drift | `rc5-release-qualification.md` §4.5 | PASS 2026-10-28 23:13 (uncommitted tree; to be committed locally) |
| E2 | Clean install, RC.1 → RC.5 all-users upgrade, uninstall / reinstall, crash and power-loss recovery, backup / restore in the VM | `windows-install-upgrade-report.md` | NOT RUN (VM being built) |
| E3 | Rollback A and B rehearsed in the VM | `rollback-runbook.md` §8 | NOT RUN |
| E4 | Receipt printer and cash drawer accepted on the real hardware | Phase 4.1 | BLOCKED (hardware, Checkpoint C) |
| E5 | Signing: certificate, or written acceptance of an unsigned installer (SmartScreen warning) | owner decision | OPEN |
| E6 | Menu, prices, GST, tables, staff and roles verified by the owner and chef | `pilot-readiness.md` §5 | OPEN |
| E7 | Staff trained: counter flow, "Received — confirm" meaning, refunds, day close, backups, what to do when it fails | `operational-acceptance.md` | OPEN |
| E8 | Open defects: none above low, and every low one listed with an owner decision (F3/F4 clock mismatch: fixed 2026-10-28) | qualification report | OPEN |

## 3. Rollout window (one quiet day, before opening)

| Time | Step | Who |
|---|---|---|
| T−1 day | Confirm E1–E8; owner signs Checkpoint D; pick the day; the RC.1 installer and RC.5 installer are hash-checked onto a USB drive | Owner, engineer |
| T−60 min | Rollback runbook §2: day close, manual backup, close app, USB copy of `%APPDATA%\Aharos`, write down hashes and day figures | Manager + engineer |
| T−45 min | Run the RC.5 installer; choose **all users** (to replace RC.1 in place); keep the default folder | Engineer |
| T−40 min | Start RC.5: the upgrade runs (pre-migration backup, migrations). Check that a `pre-migration` backup now exists in `backups\` | Engineer |
| T−35 min | Go / no-go checks (§4) | Manager + engineer |
| T−15 min | Decision: GO, or rollback A (`rollback-runbook.md` §4) | Owner (or named manager) |
| Opening | Normal service with the engineer reachable; paper fallback ready | Staff |

## 4. Go / no-go checks (every one must pass)

1. Help → About shows the RC.5 version; only one RESTORA appears in Settings → Apps.
2. Owner and each staff role can sign in.
3. Yesterday's day-close figures, order count, menu, prices, GST and tables equal the paper record.
4. A test order of ₹1 (or the smallest item), paid in cash, prints the bill and the KOT, then is refunded in full and
   shows in the day report as refunded. Recorded as a test in the notes.
5. "Backup now" succeeds, and the backup verifies.
6. The scheduled backup time is shown, and the second backup folder (if used) is reachable.

## 5. First week

- Day 1–7: manager completes `operational-acceptance.md` daily; engineer reviews `logs\main.log` and the backup list
  each evening (remotely only if the owner allows it, otherwise the next morning on site).
- Rollback is still possible, using rollback B and the business re-entry it needs. After day 7, with the owner's
  sign-off, the RC.1 USB copy is archived (not deleted).
- Any money discrepancy stops the pilot until it is explained.

## 6. Communication

- Before: staff are told the day, the paper fallback, and who decides a rollback.
- After a rollback: what happened, what was re-entered, the next attempt date. No customer messages are sent by the
  system (none are configured in the desktop edition).

## 7. Not in this plan (separate approvals)

Hosted / cloud deployment (Vercel, Neon), QR ordering, online payment providers, credential rotation, QR replacement,
publishing an installer, a GitHub release, and any push or merge.
