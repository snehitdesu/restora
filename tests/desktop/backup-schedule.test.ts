/**
 * Automatic backups while RESTORA stays open (desktop/main/backupSchedule.ts): due
 * times, retry after a failure, sleep / closed overnight (one backup, never a burst),
 * no overlap with a manual backup or a restore, and the status file the server reads.
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyOutcome, BackupLock, BackupScheduler, intervalHours, readStatusFile, writeStatusFile, type BackupOutcome, type BackupStatusFile } from "../../desktop/main/backupSchedule";

const H = 3600_000;
const T0 = Date.parse("2026-10-26T09:00:00Z");

/** A scheduler on a hand-driven clock and timer list; `backup` succeeds or fails as told. */
function harness(opts: { lastSuccessAt?: number; fail?: boolean; canRun?: () => boolean; intervalH?: number; msPerClockRead?: number } = {}) {
  let now = T0;
  let status: BackupStatusFile = { version: 1, updatedAt: new Date(T0).toISOString(), intervalHours: 4, backupDir: "B", ...(opts.lastSuccessAt ? { lastSuccessAt: new Date(opts.lastSuccessAt).toISOString() } : {}) };
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const runs: number[] = [];
  const dueReports: string[] = [];
  const state = { fail: opts.fail ?? false, release: null as null | (() => void), block: false };
  const lock = new BackupLock();
  const s = new BackupScheduler({
    intervalMs: (opts.intervalH ?? 4) * H,
    lock,
    canRun: opts.canRun ?? (() => true),
    status: () => status,
    onNextDue: (at) => {
      dueReports.push(at.toISOString());
      status = { ...status, nextDueAt: at.toISOString() };
    },
    backup: async (): Promise<BackupOutcome> => {
      runs.push(now);
      if (state.block) await new Promise<void>((r) => (state.release = r));
      const o: BackupOutcome = state.fail ? { ok: false, error: "disk full", reason: "auto" } : { ok: true, file: `f${runs.length}.db`, sizeBytes: 10, reason: "auto", secondary: null };
      status = applyOutcome(status, o, new Date(now), null);
      return o;
    },
    // msPerClockRead: a real clock moves between two reads (the status file is read in between).
    now: () => (now += opts.msPerClockRead ?? 0),
    timers: {
      setTimeout: (fn, ms) => {
        const id = nextId++;
        timers.push({ at: now + ms, fn, id });
        return id;
      },
      clearTimeout: (id) => {
        const i = timers.findIndex((t) => t.id === id);
        if (i >= 0) timers.splice(i, 1);
      },
    },
  });
  /** Move the clock to `to`, firing due timers in order (each tick is awaited). */
  const advanceTo = async (to: number) => {
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > to) break;
      timers.shift();
      now = t.at;
      t.fn();
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    now = to;
  };
  /** Suspend: the clock moves, no timer fires. */
  const jump = (ms: number) => (now += ms);
  return { s, lock, jump, runs, dueReports, state, advanceTo, status: () => status, setStatus: (x: BackupStatusFile) => (status = x), now: () => now };
}

describe("BackupScheduler", () => {
  it("first backup of a new install 30 s after start, then every interval while the app stays open", async () => {
    const h = harness();
    h.s.start();
    expect(h.status().nextDueAt).toBe(new Date(T0 + 30_000).toISOString());
    await h.advanceTo(T0 + 30 * H);
    // The 5-minute looks line up with the 4-hour interval: 30 s after start, then exactly every 4 h.
    expect(h.runs.map((r) => r - T0)).toEqual(Array.from({ length: 8 }, (_, i) => 30_000 + i * 4 * H));
    // At least 4 verified backups in 30 hours (the audit's acceptance).
    expect(h.runs.length).toBeGreaterThanOrEqual(4);
  });

  it("new install on a clock that moves while the scheduler looks: the first backup still runs 30 s after start", async () => {
    // rc.4 desktop:verify found this: with no backup yet, "due now" was read after "now" and always looked a
    // millisecond in the future, so a new install never got a scheduled backup.
    const h = harness({ msPerClockRead: 1 });
    h.s.start();
    await h.advanceTo(T0 + 60_000);
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0] - T0).toBeGreaterThanOrEqual(30_000);
    expect(h.runs[0] - T0).toBeLessThan(31_000);
    expect(Date.parse(h.status().nextDueAt!)).toBe(Date.parse(h.status().lastSuccessAt!) + 4 * H);
  });

  it("restart: counts from the last success recorded before the app was closed", async () => {
    const h = harness({ lastSuccessAt: T0 - 1 * H });
    h.s.start();
    expect(h.status().nextDueAt).toBe(new Date(T0 + 3 * H).toISOString());
    await h.advanceTo(T0 + 3 * H - 60_000);
    expect(h.runs).toEqual([]);
    await h.advanceTo(T0 + 3 * H + 5 * 60_000);
    expect(h.runs).toHaveLength(1);
  });

  it("closed overnight: one backup 30 s after the next start, never a burst of missed ones", async () => {
    const h = harness({ lastSuccessAt: T0 - 14 * H });
    h.s.start();
    await h.advanceTo(T0 + 60 * 60_000);
    expect(h.runs).toEqual([T0 + 30_000]);
  });

  it("asleep: the clock moves 30 h with no timer firing; on waking exactly one backup runs", async () => {
    const h = harness({ lastSuccessAt: T0 - 1 * H });
    h.s.start();
    await h.advanceTo(T0 + 10 * 60_000);
    expect(h.runs).toEqual([]);
    h.jump(30 * H); // suspended: pending timers are now long overdue
    h.s.wake(60_000);
    await h.advanceTo(h.now() + 30 * 60_000);
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]).toBe(T0 + 10 * 60_000 + 30 * H + 60_000);
  });

  it("a failed backup is retried after 15 minutes, and a later success puts the schedule back on its interval", async () => {
    const h = harness({ lastSuccessAt: T0 - 5 * H, fail: true });
    h.s.start();
    await h.advanceTo(T0 + 31_000);
    expect(h.runs).toHaveLength(1);
    expect(h.status().lastFailureAt).toBe(new Date(T0 + 30_000).toISOString());
    expect(h.status().nextDueAt).toBe(new Date(T0 + 30_000 + 15 * 60_000).toISOString());
    await h.advanceTo(T0 + 14 * 60_000);
    expect(h.runs).toHaveLength(1);
    h.state.fail = false;
    await h.advanceTo(T0 + 20 * 60_000);
    expect(h.runs).toHaveLength(2);
    expect(h.status().lastSuccessAt).toBe(new Date(h.runs[1]).toISOString());
    expect(h.status().nextDueAt).toBe(new Date(h.runs[1] + 4 * H).toISOString());
  });

  it("never overlaps another backup or a restore: the look is skipped and taken again later", async () => {
    const h = harness({ lastSuccessAt: T0 - 5 * H });
    let release!: () => void;
    const manual = h.lock.run(() => new Promise<void>((r) => (release = r)));
    h.s.start();
    await h.advanceTo(T0 + 31_000);
    expect(h.runs).toEqual([]); // busy: skipped
    release();
    await manual;
    await h.advanceTo(T0 + 31_000 + 5 * 60_000);
    expect(h.runs).toHaveLength(1);
  });

  it("pauses while the app is starting, restoring or quitting", async () => {
    let allowed = false;
    const h = harness({ lastSuccessAt: T0 - 5 * H, canRun: () => allowed });
    h.s.start();
    await h.advanceTo(T0 + 30 * 60_000);
    expect(h.runs).toEqual([]);
    allowed = true;
    await h.advanceTo(T0 + 36 * 60_000);
    expect(h.runs).toHaveLength(1);
  });

  it("a manual backup moves the next due time, so the status never shows a stale one", async () => {
    const h = harness({ lastSuccessAt: T0 - 1 * H });
    h.s.start();
    expect(h.status().nextDueAt).toBe(new Date(T0 + 3 * H).toISOString());
    // A manual backup at T0 + 2 h writes a new success; the next look reports the new due time.
    await h.advanceTo(T0 + 2 * H);
    h.setStatus(applyOutcome(h.status(), { ok: true, file: "m.db", sizeBytes: 1, reason: "manual", secondary: null }, new Date(T0 + 2 * H), null));
    h.s.wake(0);
    await h.advanceTo(T0 + 2 * H + 1);
    expect(h.status().nextDueAt).toBe(new Date(T0 + 6 * H).toISOString());
    await h.advanceTo(T0 + 5 * H);
    expect(h.runs).toEqual([]);
  });

  it("stop() cancels the pending look", async () => {
    const h = harness();
    h.s.start();
    h.s.stop();
    await h.advanceTo(T0 + 10 * H);
    expect(h.runs).toEqual([]);
  });
});

describe("BackupLock", () => {
  it("runs one backup at a time, in order; tryRun skips while one runs", async () => {
    const lock = new BackupLock();
    const order: string[] = [];
    let release!: () => void;
    const a = lock.run(async () => {
      order.push("a-start");
      await new Promise<void>((r) => (release = r));
      order.push("a-end");
    });
    const b = lock.run(async () => void order.push("b"));
    await Promise.resolve();
    expect(lock.busy).toBe(true);
    expect(await lock.tryRun(async () => "c")).toBeNull();
    release();
    await Promise.all([a, b]);
    expect(order).toEqual(["a-start", "a-end", "b"]);
    expect(await lock.tryRun(async () => "c")).toBe("c");
    // A failing backup releases the lock.
    await expect(lock.run(async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    expect(await lock.tryRun(async () => "d")).toBe("d");
  });
});

describe("status file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aharos-backup-status-"));
  const base: BackupStatusFile = { version: 1, updatedAt: "2026-10-26T00:00:00.000Z", intervalHours: 4, backupDir: "B" };

  it("records a success, then a failure, without forgetting the last success", () => {
    const ok = applyOutcome(base, { ok: true, file: "a.db", sizeBytes: 2048, reason: "auto", secondary: null }, new Date("2026-10-26T04:00:00Z"), null);
    expect(ok).toMatchObject({ lastSuccessAt: "2026-10-26T04:00:00.000Z", lastFile: "a.db", lastSizeBytes: 2048, lastReason: "auto" });
    expect(ok.secondary).toBeUndefined();
    const bad = applyOutcome(ok, { ok: false, error: "SQLITE_FULL: database or disk is full", reason: "auto" }, new Date("2026-10-26T08:00:00Z"), null);
    expect(bad).toMatchObject({ lastSuccessAt: "2026-10-26T04:00:00.000Z", lastFile: "a.db", lastFailureAt: "2026-10-26T08:00:00.000Z", lastError: "SQLITE_FULL: database or disk is full" });
  });

  it("a failed copy to the backup drive is recorded on the drive only; the local backup still counts", () => {
    const s = applyOutcome(base, { ok: true, file: "a.db", sizeBytes: 1, reason: "auto", secondary: { ok: false, dir: "E:\\RESTORA", error: "not available" } }, new Date("2026-10-26T04:00:00Z"), "E:\\RESTORA");
    expect(s.lastSuccessAt).toBe("2026-10-26T04:00:00.000Z");
    expect(s.lastFailureAt).toBeUndefined();
    expect(s.secondary).toEqual({ dir: "E:\\RESTORA", lastAttemptAt: "2026-10-26T04:00:00.000Z", lastFailureAt: "2026-10-26T04:00:00.000Z", lastError: "not available" });
    const s2 = applyOutcome(s, { ok: true, file: "b.db", sizeBytes: 1, reason: "auto", secondary: { ok: true, dir: "E:\\RESTORA", file: "b.db" } }, new Date("2026-10-26T08:00:00Z"), "E:\\RESTORA");
    expect(s2.secondary).toMatchObject({ lastSuccessAt: "2026-10-26T08:00:00.000Z", lastFile: "b.db", lastFailureAt: "2026-10-26T04:00:00.000Z" });
    // Choosing another folder starts its history afresh; removing the folder drops it.
    expect(applyOutcome(s2, { ok: false, error: "x", reason: "auto" }, new Date(), "F:\\Other").secondary).toEqual({ dir: "F:\\Other" });
    expect(applyOutcome(s2, { ok: false, error: "x", reason: "auto" }, new Date(), null).secondary).toBeUndefined();
  });

  it("is written atomically and read back; anything unreadable reads as null", () => {
    const f = path.join(dir, "backup-status.json");
    writeStatusFile(f, { ...base, lastSuccessAt: "2026-10-26T04:00:00.000Z" });
    expect(readStatusFile(f)).toMatchObject({ version: 1, lastSuccessAt: "2026-10-26T04:00:00.000Z" });
    expect(fs.existsSync(`${f}.tmp`)).toBe(false);
    fs.writeFileSync(f, "{ half a fi");
    expect(readStatusFile(f)).toBeNull();
    expect(readStatusFile(path.join(dir, "missing.json"))).toBeNull();
  });

  it("interval: whole hours from 1 to 24, anything else is the 4-hour default", () => {
    expect([intervalHours(undefined), intervalHours(2), intervalHours(24), intervalHours(0), intervalHours(25), intervalHours(1.5), intervalHours("6")]).toEqual([4, 2, 24, 4, 4, 4, 4]);
  });
});
