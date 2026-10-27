/**
 * Verified SQLite backups for the desktop app.
 *
 * A backup is a `VACUUM INTO` snapshot — transactionally consistent even while
 * the Aharos server is writing (WAL) — written to a temp name, then VERIFIED by
 * opening it separately (`PRAGMA integrity_check`, migration history readable),
 * hashed, and only then renamed into place next to a JSON manifest. A backup that
 * fails verification is deleted and reported as a failure, never kept.
 *
 * Rotation only removes AUTOMATIC backups; pre-migration, pre-restore and manual
 * backups are kept until someone deletes them.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { SqlClient } from "./migrator";
import { renameDurably, writeFileDurably } from "./durable";

export type BackupReason = "auto" | "manual" | "pre-migration" | "pre-restore";
export const BACKUP_REASONS: readonly BackupReason[] = ["auto", "manual", "pre-migration", "pre-restore"];

export type BackupManifest = {
  file: string;
  reason: BackupReason;
  createdAt: string;
  appVersion: string;
  sizeBytes: number;
  sha256: string;
  migrations: string[];
  integrity: "ok";
};

/**
 * Why a ROUTINE (automatic / manual) backup must not run now, or null. Only a database at this version's
 * migration state is backed up routinely: never one that is half-migrated, written by a newer version, or not
 * an Aharos database. Pre-migration and pre-restore backups exist for exactly those moments and skip this.
 */
export function routineBackupBlocker(st: { state: string; pending: string[]; problems: string[] }): string | null {
  if (st.problems.length) return `Backups are paused: ${st.problems[0]}`;
  if (st.state !== "managed") return `Backups are paused: the database is ${st.state === "empty" ? "not set up yet" : "not an Aharos database"}`;
  if (st.pending.length) return `Backups are paused: ${st.pending.length} database update(s) not applied yet; restart RESTORA`;
  return null;
}

export type VerifyResult ={ ok: true; migrations: string[]; organizations: number } | { ok: false; error: string };

/** Opens a SqlClient for a database file; the caller provides PrismaClient so this stays testable. */
export type ClientFactory = (dbFile: string) => SqlClient & { $disconnect(): Promise<void> };

export function sqliteUrl(file: string): string {
  const p = path.resolve(file).replace(/\\/g, "/");
  // '?' starts Prisma URL parameters and '#' a fragment: such a path cannot be addressed safely.
  if (/[?#]/.test(p)) throw new Error("Database path must not contain '?' or '#'");
  return `file:${p}`;
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    fs.createReadStream(file).on("data", (c) => hash.update(c)).on("end", () => resolve()).on("error", reject);
  });
  return hash.digest("hex");
}

/** Open a database file read-only-in-practice and check it is a sound Aharos database. */
export async function verifyDatabaseFile(open: ClientFactory, file: string): Promise<VerifyResult> {
  if (!fs.existsSync(file)) return { ok: false, error: "File not found" };
  const db = open(file);
  try {
    const integrity = await db.$queryRawUnsafe<{ integrity_check: string }[]>("PRAGMA integrity_check");
    const first = integrity[0]?.integrity_check;
    if (first !== "ok") return { ok: false, error: `Integrity check failed: ${String(first ?? "no result").slice(0, 200)}` };
    const tables = await db.$queryRawUnsafe<{ name: string }[]>("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('_prisma_migrations','Organization')");
    if (tables.length !== 2) return { ok: false, error: "Not an Aharos database (migration history or core tables missing)" };
    const rows = await db.$queryRawUnsafe<{ migration_name: string }[]>(
      'SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name'
    );
    const orgs = await db.$queryRawUnsafe<{ n: bigint | number }[]>('SELECT COUNT(*) AS n FROM "Organization"');
    return { ok: true, migrations: rows.map((r) => r.migration_name), organizations: Number(orgs[0]?.n ?? 0) };
  } catch (e) {
    return { ok: false, error: `Unreadable database: ${(e as Error).message.split("\n").filter(Boolean).slice(-1)[0] ?? "unknown"}` };
  } finally {
    await db.$disconnect().catch(() => undefined);
  }
}

function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export async function createVerifiedBackup(opts: {
  db: SqlClient;
  open: ClientFactory;
  backupDir: string;
  reason: BackupReason;
  appVersion: string;
  now?: Date;
}): Promise<BackupManifest> {
  const now = opts.now ?? new Date();
  fs.mkdirSync(opts.backupDir, { recursive: true });
  let base = `aharos-${stamp(now)}-${opts.reason}`;
  for (let i = 2; fs.existsSync(path.join(opts.backupDir, `${base}.db`)); i++) base = `aharos-${stamp(now)}-${opts.reason}-${i}`;
  const final = path.join(opts.backupDir, `${base}.db`);
  const temp = path.join(opts.backupDir, `${base}.partial`);
  if (fs.existsSync(temp)) fs.rmSync(temp);

  let renamed = false;
  try {
    await opts.db.$executeRawUnsafe("VACUUM INTO ?", path.resolve(temp));
    const verified = await verifyDatabaseFile(opts.open, temp);
    if (!verified.ok) throw new Error(`Backup verification failed: ${verified.error}`);
    const manifest: BackupManifest = {
      file: path.basename(final),
      reason: opts.reason,
      createdAt: now.toISOString(),
      appVersion: opts.appVersion,
      sizeBytes: fs.statSync(temp).size,
      sha256: await sha256File(temp),
      migrations: verified.migrations,
      integrity: "ok",
    };
    // On the disk before it counts: a power cut after this never leaves an empty file or half a manifest (durable.ts).
    renameDurably(temp, final);
    renamed = true;
    writeFileDurably(path.join(opts.backupDir, `${base}.json`), JSON.stringify(manifest, null, 2));
    return manifest;
  } catch (e) {
    for (const f of [temp, `${temp}-journal`, `${temp}-wal`, `${temp}-shm`]) if (fs.existsSync(f)) fs.rmSync(f, { force: true });
    // A copy whose manifest could not be written (disk full) is listed nowhere and never rotated: remove it, or every
    // failed attempt on a full disk would leave another whole database behind.
    if (renamed) fs.rmSync(final, { force: true });
    throw e;
  }
}

export function listBackups(backupDir: string): BackupManifest[] {
  if (!fs.existsSync(backupDir)) return [];
  return fs
    .readdirSync(backupDir)
    .filter((f) => f.endsWith(".json"))
    .flatMap((f) => {
      try {
        const m = JSON.parse(fs.readFileSync(path.join(backupDir, f), "utf8")) as BackupManifest;
        return m && typeof m.file === "string" && fs.existsSync(path.join(backupDir, m.file)) ? [m] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Which AUTOMATIC backups to keep: the newest `recent` ones (the last day or two at
 * the scheduled interval) plus the newest one of each of the last `days` calendar
 * days (this computer's local date) that has one. A count alone would shrink to a
 * few days of history once backups run several times a day.
 */
export type RetentionPolicy = { recent: number; days: number };
export const AUTO_RETENTION: RetentionPolicy = { recent: 12, days: 30 };

const localDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

/** Apply `policy` to the AUTOMATIC backups in `backupDir`; other reasons are never rotated. Returns removed file names. */
export function rotateAutoBackups(backupDir: string, policy: RetentionPolicy = AUTO_RETENTION): string[] {
  const autos = listBackups(backupDir).filter((m) => m.reason === "auto"); // newest first
  const keep = new Set(autos.slice(0, policy.recent).map((m) => m.file));
  const days = new Set<string>();
  for (const m of autos) {
    const day = localDay(m.createdAt);
    if (days.has(day)) continue;
    if (days.size >= policy.days) break;
    days.add(day);
    keep.add(m.file);
  }
  const removed: string[] = [];
  for (const m of autos) {
    if (keep.has(m.file)) continue;
    fs.rmSync(path.join(backupDir, m.file), { force: true });
    fs.rmSync(path.join(backupDir, m.file.replace(/\.db$/, ".json")), { force: true });
    removed.push(m.file);
  }
  return removed;
}

/**
 * Remove `.partial` files older than `olderThanMs`: left by a backup that was cut off
 * (power loss, Windows shutting down mid-copy). They never count as backups (only
 * `.db` files with a manifest do), this only reclaims the space.
 */
export function removeStalePartials(dir: string, olderThanMs = 60 * 60 * 1000, now = Date.now()): string[] {
  if (!fs.existsSync(dir)) return [];
  const removed: string[] = [];
  for (const f of fs.readdirSync(dir)) {
    if (!/\.partial(-journal|-wal|-shm)?$/.test(f)) continue;
    const full = path.join(dir, f);
    try {
      if (now - fs.statSync(full).mtimeMs > olderThanMs) {
        fs.rmSync(full, { force: true });
        removed.push(f);
      }
    } catch {
      /* gone already, or still being written */
    }
  }
  return removed;
}

/**
 * Copy a verified local backup to a second folder (a USB drive, an external disk or
 * a network share), so a dead disk or a stolen PC does not take every backup with
 * it. The copy is written under a temporary name, then checked twice before it
 * counts: its SHA-256 must equal the manifest's, and the copy itself must open and
 * pass `integrity_check`. Only then is it renamed and given its manifest. The
 * folder must already exist: an unplugged drive is a failure, never a new empty
 * folder on the C: drive. Throws on any failure; the local backup stands either way.
 */
export async function copyBackupToSecondary(opts: { open: ClientFactory; backupDir: string; manifest: BackupManifest; secondaryDir: string; policy?: RetentionPolicy }): Promise<{ file: string; rotated: string[] }> {
  const dir = path.resolve(opts.secondaryDir);
  let isDir = false;
  try {
    isDir = fs.statSync(dir).isDirectory();
  } catch {
    /* missing: drive unplugged or folder removed */
  }
  if (!isDir) throw new Error(`The second backup folder is not available (${dir}). Is the backup drive plugged in?`);
  if (path.resolve(opts.backupDir) === dir) throw new Error("The second backup folder must be different from the main backups folder");

  const { manifest } = opts;
  const final = path.join(dir, manifest.file);
  const temp = path.join(dir, manifest.file.replace(/\.db$/, ".partial"));
  const manifestPath = path.join(dir, manifest.file.replace(/\.db$/, ".json"));
  let renamed = false;
  try {
    fs.rmSync(temp, { force: true });
    fs.copyFileSync(path.join(opts.backupDir, manifest.file), temp);
    const hash = await sha256File(temp);
    if (hash !== manifest.sha256) throw new Error("The copy on the second backup folder does not match the backup (SHA-256 mismatch)");
    const verified = await verifyDatabaseFile(opts.open, temp);
    if (!verified.ok) throw new Error(`The copy on the second backup folder failed verification: ${verified.error}`);
    // A USB drive can be pulled the moment the copy is reported: flushed before it is renamed and counted.
    renameDurably(temp, final);
    renamed = true;
    writeFileDurably(manifestPath, JSON.stringify(manifest, null, 2));
  } catch (e) {
    for (const f of [temp, `${temp}-journal`, `${temp}-wal`, `${temp}-shm`]) fs.rmSync(f, { force: true });
    // A copy left without a manifest is listed nowhere and never rotated (an earlier copy of the same backup keeps its own).
    if (renamed && !fs.existsSync(manifestPath)) fs.rmSync(final, { force: true });
    throw e;
  }
  return { file: manifest.file, rotated: manifest.reason === "auto" ? rotateAutoBackups(dir, opts.policy) : [] };
}

/** Verify a backup file against its manifest hash (when one exists) and its contents. */
export async function verifyBackupFile(open: ClientFactory, file: string): Promise<VerifyResult & { manifest?: BackupManifest }> {
  const manifestPath = file.replace(/\.db$/, ".json");
  let manifest: BackupManifest | undefined;
  if (manifestPath !== file && fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as BackupManifest;
    } catch {
      return { ok: false, error: "Backup manifest is unreadable" };
    }
    if (fs.existsSync(file) && (await sha256File(file)) !== manifest.sha256) return { ok: false, error: "Backup file does not match its manifest (SHA-256 mismatch)" };
  }
  const result = await verifyDatabaseFile(open, file);
  return result.ok ? { ...result, manifest } : result;
}
