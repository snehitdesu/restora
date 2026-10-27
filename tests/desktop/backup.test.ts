/**
 * Verified backups: VACUUM INTO snapshot + integrity check + manifest hash,
 * corruption detection, and rotation that only ever removes automatic backups.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { applyMigrations, inspectMigrations, loadMigrations } from "../../desktop/runtime/migrator";
import { copyBackupToSecondary, createVerifiedBackup, listBackups, removeStalePartials, rotateAutoBackups, routineBackupBlocker, sqliteUrl, verifyBackupFile, type ClientFactory } from "../../desktop/runtime/backup";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aharos-backup-"));
const clients: PrismaClient[] = [];
const open: ClientFactory = (file) => {
  const c = new PrismaClient({ datasources: { db: { url: `${sqliteUrl(file)}?connection_limit=1` } }, log: ["error"] });
  clients.push(c);
  return c;
};
// The desktop app is SQLite-only: these suites drive SQLite files through the
// generated client, which is the PostgreSQL client under `npm run test:pg`.
const pg = process.env.TEST_DATABASE_URL?.startsWith("postgres");
let db: PrismaClient;
const backupDir = path.join(tmp, "backups");

beforeAll(async () => {
  if (pg) return;
  db = open(path.join(tmp, "live.db")) as unknown as PrismaClient;
  await db.$queryRawUnsafe("PRAGMA journal_mode = WAL");
  await applyMigrations(db, loadMigrations(path.join(process.cwd(), "prisma", "migrations")));
  await db.organization.create({ data: { name: "Backup Test Org" } });
}, 120_000); // applying all migrations to a fresh file exceeds the 30 s default on a loaded Windows machine
afterAll(async () => {
  await Promise.all(clients.map((c) => c.$disconnect().catch(() => undefined)));
  // Windows releases a SQLite file handle a moment after $disconnect: retry instead of failing with EPERM.
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}, 60_000);

describe.skipIf(pg)("createVerifiedBackup", () => {
  it("writes a consistent, verified snapshot (including WAL content) with a manifest", async () => {
    const m = await createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9", now: new Date(2026, 9, 3, 12, 0, 0) });
    expect(m.file).toBe("aharos-20261003-120000-manual.db");
    expect(m.integrity).toBe("ok");
    // The complete shipped migration history, by name (not a hard-coded count).
    expect(m.migrations).toEqual(loadMigrations(path.join(process.cwd(), "prisma", "migrations")).map((x) => x.name));
    const v = await verifyBackupFile(open, path.join(backupDir, m.file));
    expect(v).toMatchObject({ ok: true, organizations: 1 });
    expect(fs.readdirSync(backupDir).some((f) => f.endsWith(".partial"))).toBe(false);
  });

  it("never overwrites: same second, same reason → a distinct file", async () => {
    const now = new Date(2026, 9, 3, 12, 0, 0);
    const m = await createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9", now });
    expect(m.file).toBe("aharos-20261003-120000-manual-2.db");
  });

  it("detects a modified backup file (SHA-256 mismatch) and garbage files", async () => {
    const m = await createVerifiedBackup({ db, open, backupDir, reason: "pre-restore", appVersion: "9.9.9" });
    const file = path.join(backupDir, m.file);
    const copy = path.join(tmp, "tampered.db");
    fs.copyFileSync(file, copy);
    fs.copyFileSync(file.replace(/\.db$/, ".json"), copy.replace(/\.db$/, ".json"));
    const buf = fs.readFileSync(copy);
    buf[buf.length - 100] ^= 0xff;
    fs.writeFileSync(copy, buf);
    expect(await verifyBackupFile(open, copy)).toMatchObject({ ok: false, error: expect.stringMatching(/SHA-256/) });

    const junk = path.join(tmp, "junk.db");
    fs.writeFileSync(junk, "this is not a database");
    expect((await verifyBackupFile(open, junk)).ok).toBe(false);
  });
});

describe.skipIf(pg)("rotateAutoBackups", () => {
  it("keeps the newest N automatic backups and never removes other kinds", async () => {
    for (let i = 0; i < 5; i++) await createVerifiedBackup({ db, open, backupDir, reason: "auto", appVersion: "9.9.9", now: new Date(2026, 9, 4, 10, i, 0) });
    const nonAuto = listBackups(backupDir).filter((m) => m.reason !== "auto").length;
    const removed = rotateAutoBackups(backupDir, { recent: 2, days: 0 });
    expect(removed).toEqual(["aharos-20261004-100200-auto.db", "aharos-20261004-100100-auto.db", "aharos-20261004-100000-auto.db"]);
    const left = listBackups(backupDir);
    expect(left.filter((m) => m.reason === "auto").map((m) => m.file)).toEqual(["aharos-20261004-100400-auto.db", "aharos-20261004-100300-auto.db"]);
    expect(left.filter((m) => m.reason !== "auto")).toHaveLength(nonAuto);
  });
});

/** A backup as listBackups sees it (manifest + file), without running VACUUM INTO. */
function fakeBackup(dir: string, reason: "auto" | "manual" | "pre-migration", at: Date) {
  fs.mkdirSync(dir, { recursive: true });
  const p = (n: number) => String(n).padStart(2, "0");
  const file = `aharos-${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}00-${reason}.db`;
  fs.writeFileSync(path.join(dir, file), "x");
  fs.writeFileSync(path.join(dir, file.replace(/\.db$/, ".json")), JSON.stringify({ file, reason, createdAt: at.toISOString(), appVersion: "9", sizeBytes: 1, sha256: "0", migrations: [], integrity: "ok" }));
  return file;
}

describe("rotateAutoBackups: day-aware retention for backups several times a day", () => {
  it("keeps the newest 12, then the newest backup of each of the last 30 days; never other kinds", () => {
    const dir = path.join(tmp, "retention");
    const autos: string[] = [];
    // 40 days x 3 automatic backups (08:00, 14:00, 20:00 local), oldest day first.
    for (let d = 1; d <= 40; d++) for (const h of [8, 14, 20]) autos.push(fakeBackup(dir, "auto", new Date(2026, 6, d, h, 0)));
    const oldManual = fakeBackup(dir, "manual", new Date(2026, 6, 1, 9, 0));
    const oldPreMigration = fakeBackup(dir, "pre-migration", new Date(2026, 6, 2, 9, 0));

    const removed = rotateAutoBackups(dir, { recent: 12, days: 30 });
    const left = new Set(listBackups(dir).map((m) => m.file));
    const newestFirst = [...autos].reverse();
    // The newest 12 (days 37-40, all three each) are kept.
    for (const f of newestFirst.slice(0, 12)) expect(left.has(f), f).toBe(true);
    // Days 11-36: only the 20:00 backup of each day.
    for (let d = 11; d <= 36; d++) {
      expect(left.has(autos[(d - 1) * 3 + 2]), `day ${d} 20:00`).toBe(true);
      expect(left.has(autos[(d - 1) * 3]), `day ${d} 08:00`).toBe(false);
    }
    // Days 1-10: no automatic backup left.
    for (let d = 1; d <= 10; d++) for (let i = 0; i < 3; i++) expect(left.has(autos[(d - 1) * 3 + i])).toBe(false);
    expect(left.has(oldManual) && left.has(oldPreMigration)).toBe(true);
    expect(listBackups(dir).filter((m) => m.reason === "auto")).toHaveLength(12 + 26);
    expect(removed).toHaveLength(120 - 38);
    // Files and manifests go together.
    for (const f of removed) expect(fs.existsSync(path.join(dir, f)) || fs.existsSync(path.join(dir, f.replace(/\.db$/, ".json")))).toBe(false);
    // Running it again removes nothing.
    expect(rotateAutoBackups(dir, { recent: 12, days: 30 })).toEqual([]);
  });
});

describe("removeStalePartials", () => {
  it("removes cut-off .partial files older than an hour and keeps everything else", () => {
    const dir = path.join(tmp, "partials");
    fs.mkdirSync(dir, { recursive: true });
    for (const f of ["old.partial", "old.partial-journal", "fresh.partial", "keep.db", "keep.json"]) fs.writeFileSync(path.join(dir, f), "x");
    const twoHoursAgo = new Date(Date.now() - 2 * 3600_000);
    for (const f of ["old.partial", "old.partial-journal", "keep.db"]) fs.utimesSync(path.join(dir, f), twoHoursAgo, twoHoursAgo);
    expect(removeStalePartials(dir).sort()).toEqual(["old.partial", "old.partial-journal"]);
    expect(fs.readdirSync(dir).sort()).toEqual(["fresh.partial", "keep.db", "keep.json"]);
    expect(removeStalePartials(path.join(tmp, "no-such-folder"))).toEqual([]);
  });
});

describe.skipIf(pg)("copyBackupToSecondary (backup drive)", () => {
  it("copies, checks the hash and the copy's integrity, then publishes it with its manifest", async () => {
    const usb = path.join(tmp, "usb-ok");
    fs.mkdirSync(usb);
    const m = await createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9" });
    const r = await copyBackupToSecondary({ open, backupDir, manifest: m, secondaryDir: usb });
    expect(r).toEqual({ file: m.file, rotated: [] });
    expect(fs.readdirSync(usb).sort()).toEqual([m.file, m.file.replace(/\.db$/, ".json")].sort());
    const v = await verifyBackupFile(open, path.join(usb, m.file));
    expect(v).toMatchObject({ ok: true, organizations: 1, manifest: { sha256: m.sha256 } });
  });

  it("an unplugged drive is a failure, and no folder is created in its place", async () => {
    const gone = path.join(tmp, "usb-unplugged", "RESTORA");
    const m = listBackups(backupDir)[0];
    await expect(copyBackupToSecondary({ open, backupDir, manifest: m, secondaryDir: gone })).rejects.toThrow(/not available.*plugged in/);
    expect(fs.existsSync(path.dirname(gone))).toBe(false);
    await expect(copyBackupToSecondary({ open, backupDir, manifest: m, secondaryDir: backupDir })).rejects.toThrow(/different from the main backups folder/);
  });

  it("a copy that does not match the backup is rejected and leaves nothing behind", async () => {
    const usb = path.join(tmp, "usb-bad");
    fs.mkdirSync(usb);
    const m = await createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9" });
    // Simulate a bad write: the bytes that reach the drive differ from the verified backup.
    await expect(copyBackupToSecondary({ open, backupDir, manifest: { ...m, sha256: "0".repeat(64) }, secondaryDir: usb })).rejects.toThrow(/SHA-256 mismatch/);
    expect(fs.readdirSync(usb)).toEqual([]);
  });

  it("rotates the automatic copies on the drive with the same policy, never manual ones", async () => {
    const usb = path.join(tmp, "usb-rotate");
    fs.mkdirSync(usb);
    const manual = fakeBackup(usb, "manual", new Date(2026, 0, 1, 9, 0));
    for (let i = 0; i < 3; i++) {
      const m = await createVerifiedBackup({ db, open, backupDir, reason: "auto", appVersion: "9.9.9", now: new Date(2026, 9, 10, 9, i, 0) });
      await copyBackupToSecondary({ open, backupDir, manifest: m, secondaryDir: usb, policy: { recent: 2, days: 0 } });
    }
    expect(listBackups(usb).map((m) => m.file)).toEqual(["aharos-20261010-090200-auto.db", "aharos-20261010-090100-auto.db", manual]);
  });
});

describe.skipIf(pg)("routineBackupBlocker (no routine backup in an unsafe migration state)", () => {
  const all = loadMigrations(path.join(process.cwd(), "prisma", "migrations"));
  it("allows a database at this version's state, and refuses empty, pending, unfinished, newer and foreign ones", async () => {
    expect(routineBackupBlocker(await inspectMigrations(db, all))).toBeNull();

    const empty = open(path.join(tmp, "blk-empty.db"));
    expect(routineBackupBlocker(await inspectMigrations(empty, all))).toMatch(/not set up yet/);

    const behind = open(path.join(tmp, "blk-behind.db"));
    await applyMigrations(behind, all.slice(0, -1));
    expect(routineBackupBlocker(await inspectMigrations(behind, all))).toMatch(/1 database update\(s\) not applied/);

    // A migration started and never finished (power cut mid-upgrade).
    await behind.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, applied_steps_count) VALUES ('x1', 'c', '${all[all.length - 1].name}', CURRENT_TIMESTAMP, 0)`);
    expect(routineBackupBlocker(await inspectMigrations(behind, all))).toMatch(/started but never finished/);

    // Written by a newer RESTORA: this version does not know one of its migrations.
    expect(routineBackupBlocker(await inspectMigrations(db, all.slice(0, -1)))).toMatch(/not known to this Aharos version/);

    const foreign = open(path.join(tmp, "blk-foreign.db"));
    await foreign.$executeRawUnsafe('CREATE TABLE "Something" (id TEXT)');
    expect(routineBackupBlocker(await inspectMigrations(foreign, all))).toMatch(/Backups are paused/);
  });
});
