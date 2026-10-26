# RC.3 audit findings A-F: classification, safest fix, acceptance (2026-10-26)

Scope: the six critical findings of the read-only audit (`research/restaurant-pos-competitive-analysis/16-...`),
re-read in the source of `673ceef` (rc.3). **Nothing was changed in code.** Fixes below are recommendations; each is
narrow, and none should be started without the owner's go-ahead.

Classification key: **Confirmed defect** (behaviour contradicts what the owner needs) · **Confirmed missing feature** ·
**Configuration issue** · **Needs manual testing** (cannot be decided without the café's hardware) · **Not a release
blocker**.

| # | Finding | Classification | Release blocker? |
|---|---|---|---|
| A | Backups run only at app start | **Confirmed defect** (reliability gap by design) | No, if the interim owner procedure is signed (P0 B7) |
| B | Backup failures are invisible | **Confirmed defect** | No, same condition as A |
| C | No off-PC backup | **Confirmed missing feature** + **configuration issue** (an owner procedure can cover it) | No for a supervised soft launch; yes before "unattended" |
| D | One print agent serves every Windows printer in turn | **Needs manual testing**; design risk, not a proven defect | No for a single-printer café; test before a second printer |
| E | No combo functionality | **Confirmed missing feature** | No (flat-priced combos work); decision needed |
| F | Kitchen cancellation / void limits | **Confirmed missing feature** (cancel slip) + by-design policy (no cashier line void) | No (kitchen void + manager works and is tested) |

## A. Backups run only at start-up: confirmed defect

Evidence (`desktop/main/main.ts` ~L324-343): after the server is ready, a backup is taken only when
`Date.now() - config.lastAutoBackupAt > 12 h`. There is no timer and no backup on quit (`before-quit` stops the print
agent and the server only). A PC left on for a week gets one automatic backup, at the start of that week. Manual **Back Up
Now** exists in the menu and shows a dialog; pre-migration and pre-restore backups are automatic. Rotation keeps the
newest 14 *automatic* backups and never deletes manual / pre-migration ones (`rotateAutoBackups`).
What it does **not** do: corrupt anything. Backups that are taken are verified (`integrity_check`, deleted if bad).

Interim (P0 B7): the owner quits and restarts RESTORA daily and checks today's file in Menu → Open Backups Folder.

**Safest fix:** a timer in the main process (about every 6 h while running) that calls the same `tool.call("backup",
{ reason: "auto" })` path through the existing one-command-at-a-time DbTool helper (the manual backup uses `withTool`),
plus one backup on a clean quit. Do not touch the backup writer. Because rotation counts files, 4 a day would shrink 14
files to 3.5 days: change retention to "newest per day for 14 days" or raise the count, with a test.
**Acceptance:** app left open 30 h → at least 4 verified automatic backups; no backup overlaps a manual backup or a
restore; rotation never deletes a manual, pre-migration or pre-restore backup; a quit produces a verified backup;
`desktop/runtime` backup tests and the desktop E2E "restart: automatic backup is verified" still pass.

## B. Backup failure visibility: confirmed defect

Evidence: the automatic backup's `.catch` only calls `log.error(...)` (`main.ts`). `checkBackupFreshness`
(`src/server/ops/worker.ts`) needs `BACKUP_STATUS_FILE`; the desktop never sets it (no `BACKUP_STATUS_FILE` in
`desktop/main/*`), so the ops check returns "unconfigured" and raises nothing. A failed *manual* backup does show an
error dialog; a failed *automatic* one is silent.

**Safest fix:** after every automatic or manual attempt the main process writes the status file the server already knows
how to read (`{ lastSuccessAt, lastFailureAt, lastError, lastFile }`, the existing `BackupStatus` type) into the data
folder and passes its path as `BACKUP_STATUS_FILE` in the server environment; show the existing alert / a red banner to
Owners and Managers when the last attempt failed or is older than 26 h (`BACKUP_MAX_AGE_HOURS` default). No schema
change.
**Acceptance:** force a failure (read-only backups folder on a test copy) → banner for an Owner within one worker pass;
a cashier does not see it; the next success clears it; a status file the server cannot parse yields "unknown", never
"ok".

## C. Off-PC backup: confirmed missing feature, interim by procedure

Evidence: backups are written to `%APPDATA%\Aharos\backups` (`desktop/main/config.ts`), the same disk as the live
database. A disk failure, theft, or a Windows reinstall takes the data and every backup with it. RESTORA offers no
second destination.

**Interim (configuration / procedure):** weekly, the owner copies the newest `.db` (and its `.json`) from Open Backups
Folder to a USB stick or a cloud drive, and keeps one older copy. Acceptance for the procedure: the owner shows a backup
dated today and an off-PC copy no older than 7 days (P0-6 in the roadmap).
**Safest fix:** an optional second destination folder (a USB drive or a OneDrive / Google Drive folder), written after a
verified local backup and re-verified (`integrity_check` on the copy). Failure to write the copy is reported as in B,
never blocks billing. No cloud credentials stored by RESTORA.
**Acceptance:** with a second destination set, each verified backup appears there with a passing `integrity_check`; an
unplugged USB drive raises the banner and does not stop the local backup.

## D. Printer queue between stations: needs manual testing (design risk, not a proven defect)

Evidence (`desktop/main/printAgent.ts`): one agent claims up to 5 due jobs (`claimWindowsJobs`, FIFO) and prints them
one at a time for **all** Windows printers. `print()` waits up to `PRINT_ANSWER_TIMEOUT_MS` = 60 s
(`desktop/main/hardware.ts`) and then reports a non-retryable failure ("may still print"). So a *hung* driver on one
station can delay the other stations' tickets by up to 60 s per job. Separately, the maintenance worker fails jobs
stuck in PRINTING for `OUTBOX_STUCK_SECONDS` (default 300 s); five consecutive 60 s timeouts reach that line, and the
likely result is a wrong final label ("outcome unknown"), not a duplicate print.
Mitigations that exist: Windows normally accepts a job into its spool immediately even when the printer is
switched off or unplugged, so the usual failure ("offline") does not occupy the agent; the agent's own tests and the
desktop E2E (unplugged → retried → spooled once) pass with Electron's print calls replaced by a recorder.
Not verified: how a real Epson driver behaves when hung or paper-out. That is why this is "needs manual testing".

**Safest fix (only if the café has more than one Windows printer, or the test shows stalls):** group the claimed jobs by
printer name, run one lane per printer concurrently and keep jobs in one lane sequential; lower the claim size per
printer. No change to the outcome rules (SPOOLED, never PRINTED).
**Acceptance:** with printer A made to hang, printer B's ticket still prints within 3 s; one ticket per job
(no duplicate); a job in A's lane that times out is labelled "may still print"; `windows-printing`, `print-agent` and the
desktop "USB printer" test still pass. **Manual test on site:** switch the printer off, send 3 KOTs, switch on: exactly 3
tickets, in order (`docs/handover/epson-usb-printer-setup.md` §8).

## E. Combos: confirmed missing feature

Evidence: no combo / bundle table in `prisma/schema.prisma`. The four seeded combos are flat-priced single items
with no recipe; the supplied sheet lists five (`coders-cafe-menu-gap-list-2026-10-26.md`). A flat combo prints one KOT
line with the combo's name, deducts no component stock (no recipe), and cannot split a cola or fries to another
station.

**Not a release blocker** if the café accepts: combos sell at their fixed price, stock for their components is
corrected by the stock count, and the kitchen reads the combo name. **Decision for the owner.**
**Safest fix (a feature, not a patch):** a `Combo` made of component lines (item + variant + quantity) with one price;
the order stores the combo as a parent line with child lines; KOT shows the children under the parent, per station;
stock uses each child's recipe; tax is apportioned across the children by price. Reuse the existing modifier / recipe
engines; no change to settled orders.
**Acceptance:** "All Chicken Box" priced once, three child lines on the KOT, stock for each component deducted once, a
kitchen void of one child follows the F rules, GST adds up to the bill to the paisa, a refund of the combo refunds the
combo price.

## F. Kitchen cancellation and void: missing cancel slip (confirmed) + policy (by design)

Evidence:

1. **No cashier line void after a ticket is sent.** `removeItem` refuses a line that is on a KOT (`orders.ts` L612
   "already sent to the kitchen; it cannot be removed here"); quantity cannot change (L443). By design: the owner's
   2026-10-25 rule is that a kitchen-voided line leaves the bill only with a manager's approval
   (`docs/kitchen-void-billing.md`; tested by `kitchen-void-billing`, `pos-voided-item`).
2. **Void exists only as a KDS action.** `TicketCard.tsx` offers Void to someone holding `kot.update` on the kitchen
   page (a page of the app; a dedicated kitchen *screen* is not required, but a signed-in person who can use it is).
3. **No cancellation slip.** The printed KOT filters out cancelled items (`printing.ts` L263); nothing prints
   "CANCELLED" to the station. With printed tickets and no screen, the kitchen is told only by voice.
4. No void reason codes and no per-line discount (roadmap P1-2 / P1-3).

**Safest fix:** a manager-approved void of one sent line with a reason code, writing a CANCELLED KOT that is printed to
that station only (and shown on the KDS), using the existing `removeVoidedItem` waste rules. **Acceptance:** as in
`docs/petpooja-gap-matrix.md` row 1, plus the station prints "CANCELLED <item> x<qty> Table <n>" exactly once, a
second tap prints nothing, a cashier cannot do it, stock follows the existing waste choice.
**Launch workaround:** train the flow (kitchen taps Void → manager removes from bill with a reason); tell the kitchen by
voice until the slip exists.
