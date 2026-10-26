/**
 * Automatic backups while RESTORA stays open, and the status file that makes their
 * health visible. Pure Node (no Electron) so it is unit-tested with a fake clock;
 * main.ts supplies the backup itself (the DB tool's `backup` command).
 *
 * Schedule: a backup is due `intervalHours` after the last successful one (4 h by
 * default), and 15 minutes after a failed attempt. The scheduler only LOOKS every
 * few minutes and compares wall-clock times, so a PC that slept, or an app that was
 * closed overnight, gets exactly one backup soon after it wakes or starts, never a
 * burst of missed ones. The first look after start-up waits 30 seconds so the POS
 * loads first.
 *
 * Safety: one backup at a time for the whole app (BackupLock: scheduled, manual, on
 * quit and the restore flow all take it); the scheduler skips while the app is
 * starting, restoring or quitting (`canRun`). The DB tool itself refuses a routine
 * backup of a database that is not at this version's migration state.
 *
 * Status file (<data root>/backup-status.json, passed to the server as
 * BACKUP_STATUS_FILE): written atomically after every attempt and whenever the next
 * due time changes. The server reads it for the Owner / Manager backup screen and
 * banner (src/server/ops/backupHealth.ts); the fields the server already knew
 * (lastSuccessAt, lastFailureAt, lastError, lastFile) keep their meaning.
 */
import fs from "node:fs";

export const DEFAULT_INTERVAL_HOURS = 4;
export const RETRY_AFTER_FAILURE_MS = 15 * 60 * 1000;
export const CHECK_EVERY_MS = 5 * 60 * 1000;
export const FIRST_CHECK_AFTER_MS = 30 * 1000;

export type SecondaryStatus = { dir: string; lastAttemptAt?: string; lastSuccessAt?: string; lastFailureAt?: string; lastError?: string; lastFile?: string };

export type BackupStatusFile = {
  version: 1;
  updatedAt: string;
  intervalHours: number;
  backupDir: string;
  nextDueAt?: string;
  lastAttemptAt?: string;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  lastError?: string;
  lastFile?: string;
  lastSizeBytes?: number;
  lastReason?: string;
  /** Present only when a second backup folder is configured. */
  secondary?: SecondaryStatus;
};

/** The configured interval in hours: whole hours from 1 to 24, otherwise the default. */
export function intervalHours(configured: unknown): number {
  return typeof configured === "number" && Number.isInteger(configured) && configured >= 1 && configured <= 24 ? configured : DEFAULT_INTERVAL_HOURS;
}

export function readStatusFile(file: string): BackupStatusFile | null {
  try {
    const s = JSON.parse(fs.readFileSync(file, "utf8")) as BackupStatusFile;
    return s && s.version === 1 ? s : null;
  } catch {
    return null;
  }
}

/** Atomic write (temp file + rename): the server never reads half a status. */
export function writeStatusFile(file: string, status: BackupStatusFile): void {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(status, null, 2));
  fs.renameSync(tmp, file);
}

export type BackupOutcome =
  | { ok: true; file: string; sizeBytes: number; reason: string; secondary: { ok: true; dir: string; file: string } | { ok: false; dir: string; error: string } | null }
  | { ok: false; error: string; reason: string };

/** The status after one attempt. A failed second copy never marks the local backup failed, and vice versa. */
export function applyOutcome(prev: BackupStatusFile, outcome: BackupOutcome, now: Date, secondaryDir: string | null): BackupStatusFile {
  const at = now.toISOString();
  const next: BackupStatusFile = { ...prev, updatedAt: at, lastAttemptAt: at, lastReason: outcome.reason };
  if (outcome.ok) {
    Object.assign(next, { lastSuccessAt: at, lastFile: outcome.file, lastSizeBytes: outcome.sizeBytes });
  } else {
    Object.assign(next, { lastFailureAt: at, lastError: outcome.error.slice(0, 500) });
  }
  next.secondary = secondaryStatus(prev.secondary, secondaryDir);
  if (outcome.ok && outcome.secondary && next.secondary) {
    next.secondary.lastAttemptAt = at;
    if (outcome.secondary.ok) Object.assign(next.secondary, { lastSuccessAt: at, lastFile: outcome.secondary.file });
    else Object.assign(next.secondary, { lastFailureAt: at, lastError: outcome.secondary.error.slice(0, 500) });
  }
  return next;
}

/** The second folder's status for the configured folder: history is kept only while the folder stays the same. */
export function secondaryStatus(prev: SecondaryStatus | undefined, dir: string | null): SecondaryStatus | undefined {
  if (!dir) return undefined;
  return prev && prev.dir === dir ? { ...prev } : { dir };
}

/** One backup at a time across the app. */
export class BackupLock {
  private tail: Promise<void> = Promise.resolve();
  private held = false;

  get busy(): boolean {
    return this.held;
  }

  /** Wait for any running backup, then run `fn`. */
  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      this.held = true;
      try {
        return await fn();
      } finally {
        this.held = false;
      }
    });
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Run `fn` only if no backup is running; otherwise null (the scheduler tries again later). */
  async tryRun<T>(fn: () => Promise<T>): Promise<T | null> {
    if (this.held) return null;
    return this.run(fn);
  }
}

type Timers = { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(t: unknown): void };

export type SchedulerOptions = {
  intervalMs: number;
  /** One backup; resolves with the outcome (never throws for an ordinary failure). */
  backup: () => Promise<BackupOutcome>;
  lock: BackupLock;
  /** False while the app is starting, restoring or quitting. */
  canRun: () => boolean;
  /** Status file content (read before every decision, so a manual backup also moves the schedule). */
  status: () => BackupStatusFile;
  /** Called with the new next due time, so the status file always shows it. */
  onNextDue: (at: Date) => void;
  now?: () => number;
  timers?: Timers;
  checkEveryMs?: number;
  firstCheckAfterMs?: number;
  retryAfterFailureMs?: number;
};

export class BackupScheduler {
  private timer: unknown = null;
  private stopped = true;
  private readonly now: () => number;
  private readonly timers: Timers;

  constructor(private readonly o: SchedulerOptions) {
    this.now = o.now ?? Date.now;
    this.timers = o.timers ?? { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (t) => clearTimeout(t as NodeJS.Timeout) };
  }

  /**
   * When the next automatic backup is due (epoch ms); `now` when nothing has happened yet. Pass the `now` the
   * caller compares against: a second clock read would be later and make "due now" look like the future.
   */
  dueAt(now = this.now()): number {
    const s = this.o.status();
    const ok = s.lastSuccessAt ? Date.parse(s.lastSuccessAt) : NaN;
    const bad = s.lastFailureAt ? Date.parse(s.lastFailureAt) : NaN;
    const retry = this.o.retryAfterFailureMs ?? RETRY_AFTER_FAILURE_MS;
    if (Number.isFinite(bad) && (!Number.isFinite(ok) || bad > ok)) return bad + retry;
    return Number.isFinite(ok) ? ok + this.o.intervalMs : now;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    const first = this.o.firstCheckAfterMs ?? FIRST_CHECK_AFTER_MS;
    const now = this.now();
    this.reported = Math.max(this.dueAt(now), now + first);
    this.o.onNextDue(new Date(this.reported));
    this.schedule(first);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = null;
  }

  /** Look again soon (the PC woke from sleep): `afterMs` lets the disk and USB drives come back first. */
  wake(afterMs = FIRST_CHECK_AFTER_MS): void {
    if (this.stopped) return;
    this.schedule(afterMs);
  }

  /** One look: runs a backup when due and nothing else is running. Exposed for tests. */
  async tick(): Promise<"ran" | "not-due" | "busy" | "paused"> {
    if (!this.o.canRun()) return "paused";
    const now = this.now();
    if (now < this.dueAt(now)) {
      this.reportDue(); // a manual backup may have moved it
      return "not-due";
    }
    const outcome = await this.o.lock.tryRun(() => this.o.backup());
    if (outcome === null) return "busy";
    this.reportDue();
    return "ran";
  }

  private reported = NaN;
  private reportDue() {
    const due = this.dueAt();
    if (due === this.reported) return;
    this.reported = due;
    this.o.onNextDue(new Date(due));
  }

  private schedule(ms: number) {
    if (this.timer !== null) this.timers.clearTimeout(this.timer);
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      void this.tick()
        .catch(() => undefined)
        .finally(() => {
          if (!this.stopped && this.timer === null) this.schedule(this.o.checkEveryMs ?? CHECK_EVERY_MS);
        });
    }, ms);
  }
}
