/**
 * Backup health for Owners and Managers (RESTORA Desktop).
 *
 * The desktop main process takes the backups and writes their status to the file
 * named by BACKUP_STATUS_FILE (desktop/main/backupSchedule.ts). This module turns
 * that file into what the backup screen and banner show: is today's data safe,
 * when is the next backup, where are the copies, and what to do when something is
 * wrong. A status that cannot be read is "unknown", never "ok".
 *
 * Without BACKUP_STATUS_FILE (the hosted deployment, where the database operator
 * runs backups) the state is "unconfigured" and nothing is shown.
 */
import fs from "node:fs/promises";

/** "pending": a new installation whose first automatic backup is scheduled and not yet due. */
export type BackupState = "ok" | "pending" | "failed" | "overdue" | "unknown" | "unconfigured";
export type SecondaryState = "ok" | "failed" | "stale" | "never" | "not-configured";

export type BackupHealth = {
  state: BackupState;
  lastSuccessAt: string | null;
  lastFile: string | null;
  lastSizeBytes: number | null;
  lastFailureAt: string | null;
  lastError: string | null;
  nextDueAt: string | null;
  intervalHours: number | null;
  backupDir: string | null;
  secondary: { state: SecondaryState; dir: string | null; lastSuccessAt: string | null; lastFailureAt: string | null; lastError: string | null };
  /** One plain sentence for the person who has to act, or null when nothing is needed. */
  actionNeeded: string | null;
};

/** A due backup that has not happened this long after its time is overdue (the scheduler looks every 5 minutes). */
export const OVERDUE_GRACE_MS = 30 * 60 * 1000;
/** With no next due time recorded, a last success older than this is overdue (the server's BACKUP_MAX_AGE_HOURS default). */
export const MAX_AGE_WITHOUT_SCHEDULE_MS = 26 * 60 * 60 * 1000;
/** A second copy older than this is stale: a USB drive is meant to be plugged in at least weekly. */
export const SECONDARY_STALE_MS = 7 * 24 * 60 * 60 * 1000;

type StatusFile = {
  version?: number;
  intervalHours?: number;
  backupDir?: string;
  nextDueAt?: string;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  lastError?: string;
  lastFile?: string;
  lastSizeBytes?: number;
  secondary?: { dir?: string; lastSuccessAt?: string; lastFailureAt?: string; lastError?: string };
};

const time = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);
const str = (v: unknown) => (typeof v === "string" && v ? v : null);

/** Assess a parsed status file (`null` = no file configured, `undefined` = configured but missing or unreadable). */
export function assessBackupHealth(raw: unknown, now = new Date()): BackupHealth {
  const empty: BackupHealth = {
    state: "unknown", lastSuccessAt: null, lastFile: null, lastSizeBytes: null, lastFailureAt: null, lastError: null, nextDueAt: null, intervalHours: null, backupDir: null,
    secondary: { state: "not-configured", dir: null, lastSuccessAt: null, lastFailureAt: null, lastError: null }, actionNeeded: null,
  };
  if (raw === null) return { ...empty, state: "unconfigured" };
  // The hosted backup script (scripts/ops/pg-backup.mjs) writes the same fields without a version.
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || ((raw as StatusFile).version ?? 1) !== 1) {
    return { ...empty, actionNeeded: "RESTORA cannot read its backup status. Choose RESTORA → Back Up Now; if that also fails, call support." };
  }
  const s = raw as StatusFile;
  const ok = time(s.lastSuccessAt);
  const bad = time(s.lastFailureAt);
  const due = time(s.nextDueAt);
  const h: BackupHealth = {
    ...empty,
    lastSuccessAt: str(s.lastSuccessAt), lastFile: str(s.lastFile), lastSizeBytes: typeof s.lastSizeBytes === "number" ? s.lastSizeBytes : null,
    lastFailureAt: str(s.lastFailureAt), lastError: str(s.lastError), nextDueAt: str(s.nextDueAt),
    intervalHours: typeof s.intervalHours === "number" ? s.intervalHours : null, backupDir: str(s.backupDir),
  };

  if (Number.isFinite(bad) && (!Number.isFinite(ok) || bad > ok)) {
    h.state = "failed";
    h.actionNeeded = "The last backup failed. Choose RESTORA → Back Up Now. If it fails again, check that the C: drive has free space, then call support.";
  } else if (!Number.isFinite(ok) && !Number.isFinite(due)) {
    h.actionNeeded = "No backup has been recorded yet. Choose RESTORA → Back Up Now.";
  } else if (Number.isFinite(due) ? now.getTime() > due + OVERDUE_GRACE_MS : now.getTime() - ok > MAX_AGE_WITHOUT_SCHEDULE_MS) {
    h.state = "overdue";
    h.actionNeeded = "Automatic backups have stopped. Choose RESTORA → Back Up Now, then restart RESTORA.";
  } else {
    h.state = Number.isFinite(ok) ? "ok" : "pending";
  }

  const sec = s.secondary;
  if (sec && typeof sec === "object" && str(sec.dir)) {
    const sOk = time(sec.lastSuccessAt);
    const sBad = time(sec.lastFailureAt);
    h.secondary = { state: "ok", dir: str(sec.dir), lastSuccessAt: str(sec.lastSuccessAt), lastFailureAt: str(sec.lastFailureAt), lastError: str(sec.lastError) };
    if (Number.isFinite(sBad) && (!Number.isFinite(sOk) || sBad > sOk)) h.secondary.state = "failed";
    else if (!Number.isFinite(sOk)) h.secondary.state = "never";
    else if (now.getTime() - sOk > SECONDARY_STALE_MS) h.secondary.state = "stale";
    if (h.secondary.state !== "ok" && !h.actionNeeded) {
      h.actionNeeded = h.secondary.state === "failed"
        ? "The copy to the backup drive failed. Plug in the backup drive, then choose RESTORA → Back Up Now."
        : "There is no recent copy on the backup drive. Plug it in, then choose RESTORA → Back Up Now.";
    }
  }
  return h;
}

/** Read BACKUP_STATUS_FILE and assess it. */
export async function backupHealth(now = new Date(), file = process.env.BACKUP_STATUS_FILE): Promise<BackupHealth> {
  if (!file) return assessBackupHealth(null, now);
  let parsed: unknown;
  try {
    parsed = JSON.parse(await fs.readFile(file, "utf8"));
  } catch {
    parsed = undefined;
  }
  return assessBackupHealth(parsed, now);
}
