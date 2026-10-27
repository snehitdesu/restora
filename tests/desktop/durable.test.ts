/**
 * desktop/runtime/durable.ts and its use: a backup, its second copy and a restored database are on the disk (flushed)
 * before they take their final names, and a manifest is never left half written.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { applyMigrations, loadMigrations } from "../../desktop/runtime/migrator";
import { copyBackupToSecondary, createVerifiedBackup, listBackups, removeStalePartials, sqliteUrl, verifyDatabaseFile, type ClientFactory } from "../../desktop/runtime/backup";
import { swapInDatabase } from "../../desktop/runtime/restore";
import { flushFile, renameDurably, writeFileDurably } from "../../desktop/runtime/durable";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aharos-durable-"));
const clients: PrismaClient[] = [];
const open: ClientFactory = (file) => {
  const c = new PrismaClient({ datasources: { db: { url: `${sqliteUrl(file)}?connection_limit=1` } }, log: ["error"] });
  clients.push(c);
  return c;
};
const pg = process.env.TEST_DATABASE_URL?.startsWith("postgres");
let db: PrismaClient;

/** Every fsync and rename, in order, with the path each touched (fsync by descriptor: the path it was opened with). */
function recordDiskOps() {
  const ops: string[] = [];
  const fdPath = new Map<number, string>();
  const openSync = fs.openSync;
  vi.spyOn(fs, "openSync").mockImplementation(((p: fs.PathLike, ...rest: unknown[]) => {
    const fd = (openSync as (...a: unknown[]) => number)(p, ...rest);
    fdPath.set(fd, path.basename(String(p)));
    return fd;
  }) as typeof fs.openSync);
  const fsyncSync = fs.fsyncSync;
  vi.spyOn(fs, "fsyncSync").mockImplementation((fd: number) => {
    ops.push(`fsync ${fdPath.get(fd)}`);
    return fsyncSync(fd);
  });
  const renameSync = fs.renameSync;
  vi.spyOn(fs, "renameSync").mockImplementation((from: fs.PathLike, to: fs.PathLike) => {
    ops.push(`rename ${path.basename(String(from))} -> ${path.basename(String(to))}`);
    return renameSync(from, to);
  });
  return ops;
}

beforeAll(async () => {
  if (pg) return;
  db = open(path.join(tmp, "live.db")) as unknown as PrismaClient;
  await db.$queryRawUnsafe("PRAGMA journal_mode = WAL");
  await applyMigrations(db, loadMigrations(path.join(process.cwd(), "prisma", "migrations")));
  await db.organization.create({ data: { name: "Durable Test Org" } });
});
afterEach(() => { vi.restoreAllMocks(); });
afterAll(async () => {
  await Promise.all(clients.map((c) => c.$disconnect().catch(() => undefined)));
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("durable writes", () => {
  it("writeFileDurably flushes a temporary file, renames it, and leaves nothing else behind", () => {
    const dir = fs.mkdtempSync(path.join(tmp, "w-"));
    const file = path.join(dir, "m.json");
    const ops = recordDiskOps();
    writeFileDurably(file, '{"a":1}');
    expect(fs.readFileSync(file, "utf8")).toBe('{"a":1}');
    expect(fs.readdirSync(dir)).toEqual(["m.json"]);
    expect(ops.slice(0, 2)).toEqual(["fsync m.json.partial", "rename m.json.partial -> m.json"]);
  });

  it("a failed rename removes the temporary file and keeps the previous version", () => {
    const dir = fs.mkdtempSync(path.join(tmp, "f-"));
    const file = path.join(dir, "m.json");
    fs.writeFileSync(file, "old");
    vi.spyOn(fs, "renameSync").mockImplementation(() => { throw Object.assign(new Error("EPERM: locked"), { code: "EPERM" }); });
    expect(() => writeFileDurably(file, "new")).toThrow(/locked/);
    expect(fs.readFileSync(file, "utf8")).toBe("old");
    expect(fs.readdirSync(dir)).toEqual(["m.json"]);
  });

  it("renameDurably and flushFile work on an ordinary file; a missing file is an error, not a silent success", () => {
    const a = path.join(tmp, "a.bin");
    fs.writeFileSync(a, "x");
    flushFile(a);
    renameDurably(a, path.join(tmp, "b.bin"));
    expect(fs.readFileSync(path.join(tmp, "b.bin"), "utf8")).toBe("x");
    expect(() => flushFile(path.join(tmp, "missing.bin"))).toThrow();
  });

  it("an interrupted manifest write leaves a .partial that the stale-partial sweep reclaims, and never a torn manifest", () => {
    const dir = fs.mkdtempSync(path.join(tmp, "s-"));
    fs.writeFileSync(path.join(dir, "aharos-x.json.partial"), '{"file":"aha');
    expect(listBackups(dir)).toEqual([]);
    expect(removeStalePartials(dir, 0, Date.now() + 1000)).toEqual(["aharos-x.json.partial"]);
  });
});

describe.skipIf(pg)("backups and restores reach the disk before they count", () => {
  it("a backup is flushed before it is renamed, and its manifest after it, through a temporary name", async () => {
    const backupDir = path.join(tmp, "backups");
    const ops = recordDiskOps();
    const m = await createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9", now: new Date(2026, 9, 27, 18, 0, 0) });
    const base = m.file.replace(/\.db$/, "");
    const mine = ops.filter((o) => o.includes(base));
    expect(mine).toEqual([
      `fsync ${base}.partial`, `rename ${base}.partial -> ${base}.db`,
      `fsync ${base}.json.partial`, `rename ${base}.json.partial -> ${base}.json`,
    ]);
    expect(listBackups(backupDir).map((b) => b.file)).toEqual([m.file]);

    // The second copy (a USB drive) the same way.
    const second = fs.mkdtempSync(path.join(tmp, "usb-"));
    ops.length = 0;
    await copyBackupToSecondary({ open, backupDir, manifest: m, secondaryDir: second });
    expect(ops.filter((o) => o.includes(base))).toEqual([
      `fsync ${base}.partial`, `rename ${base}.partial -> ${base}.db`,
      `fsync ${base}.json.partial`, `rename ${base}.json.partial -> ${base}.json`,
    ]);
    expect(fs.readdirSync(second).sort()).toEqual([`${base}.db`, `${base}.json`]);
  });

  it("a restore flushes the verified copy before it replaces the live database", async () => {
    const backupDir = path.join(tmp, "backups-r");
    const m = await createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9", now: new Date(2026, 9, 27, 18, 5, 0) });
    const target = path.join(tmp, "restore-target.db");
    fs.copyFileSync(path.join(backupDir, m.file), target);
    const ops = recordDiskOps();
    await swapInDatabase({ dbFile: target, candidate: path.join(backupDir, m.file), fallback: path.join(backupDir, m.file), verify: (f) => verifyDatabaseFile(open, f), migrate: async () => undefined });
    expect(ops.filter((o) => o.includes("restore-target"))).toEqual(["fsync restore-target.db.restore-tmp", "rename restore-target.db.restore-tmp -> restore-target.db"]);
    expect((await verifyDatabaseFile(open, target)).ok).toBe(true);
  });
});

describe.skipIf(pg)("backups under disk faults (hardening 2.3)", () => {
  const enospc = () => Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });

  it("the disk filling up while the manifest is written: the backup fails and leaves no unlisted copy behind", async () => {
    const backupDir = path.join(tmp, "full-manifest");
    const writeFileSync = fs.writeFileSync;
    vi.spyOn(fs, "writeFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (String(file).endsWith(".json.partial")) throw enospc();
      return (writeFileSync as (...a: unknown[]) => void)(file, ...rest);
    }) as typeof fs.writeFileSync);
    await expect(createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9" })).rejects.toThrow(/ENOSPC/);
    vi.restoreAllMocks();
    expect(fs.readdirSync(backupDir)).toEqual([]);
    expect(listBackups(backupDir)).toEqual([]);
    // The next attempt, with space again, works normally.
    const m = await createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9" });
    expect(listBackups(backupDir).map((b) => b.file)).toEqual([m.file]);
  });

  it("a backup copy that cannot be written at all (VACUUM fails) leaves nothing and keeps earlier backups", async () => {
    const backupDir = path.join(tmp, "full-vacuum");
    const first = await createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9" });
    const failing = { $executeRawUnsafe: async () => { throw enospc(); } } as unknown as PrismaClient;
    await expect(createVerifiedBackup({ db: failing, open, backupDir, reason: "manual", appVersion: "9.9.9" })).rejects.toThrow(/ENOSPC/);
    expect(listBackups(backupDir).map((b) => b.file)).toEqual([first.file]);
    expect(fs.readdirSync(backupDir).sort()).toEqual([first.file, first.file.replace(/\.db$/, ".json")].sort());
  });
});

describe.skipIf(pg)("second copy under disk faults (hardening 2.3)", () => {
  it("a full backup drive: the copy fails, leaves no unlisted file on the drive, and the local backup stands", async () => {
    const backupDir = path.join(tmp, "sc-local");
    const drive = path.join(tmp, "sc-drive");
    fs.mkdirSync(drive, { recursive: true });
    const m = await createVerifiedBackup({ db, open, backupDir, reason: "manual", appVersion: "9.9.9" });
    const writeFileSync = fs.writeFileSync;
    vi.spyOn(fs, "writeFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (String(file).startsWith(drive) && String(file).endsWith(".json.partial")) throw Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
      return (writeFileSync as (...a: unknown[]) => void)(file, ...rest);
    }) as typeof fs.writeFileSync);
    await expect(copyBackupToSecondary({ open, backupDir, manifest: m, secondaryDir: drive })).rejects.toThrow(/ENOSPC/);
    vi.restoreAllMocks();
    expect(fs.readdirSync(drive)).toEqual([]);
    expect(listBackups(backupDir).map((b) => b.file)).toEqual([m.file]);
    await copyBackupToSecondary({ open, backupDir, manifest: m, secondaryDir: drive });
    expect(listBackups(drive).map((b) => b.file)).toEqual([m.file]);
  });
});
