/**
 * RC.4 -> RC.5 upgrade rehearsal on a COPY of an RC.4 desktop database (never the live one).
 *
 *   npx tsx scripts/ops/rc5-upgrade-rehearsal.ts <rc4-database-copy> <empty-work-dir>
 *
 * Refuses a source or work dir inside %APPDATA%\Aharos (the installed app's data) or a work dir that is not empty. Copies the source
 * into <work-dir>/data/aharos.db, then does what RESTORA Desktop does at start-up (desktop/runtime/upgrade.ts: verified
 * pre-migration backup, forward-only migrations), and checks: integrity and foreign keys, every table's row count
 * unchanged, the new columns' defaults, a second start applying nothing, the backup verifying, the new services reading
 * the upgraded data, and the source file byte-for-byte unchanged. Prints counts and states only (no customer data).
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { inspectMigrations, loadMigrations } from "../../desktop/runtime/migrator";
import { sqliteUrl, verifyBackupFile, type ClientFactory } from "../../desktop/runtime/backup";
import { upgradeDatabase } from "../../desktop/runtime/upgrade";

const [src, work] = process.argv.slice(2);
const fail = (m: string): never => { console.error(`REFUSED: ${m}`); process.exit(2); };
if (!src || !work) fail("usage: rc5-upgrade-rehearsal.ts <rc4-database-copy> <empty-work-dir>");
const live = path.join(process.env.APPDATA ?? "C:/Users/none/AppData/Roaming", "Aharos").toLowerCase();
if (path.resolve(src).toLowerCase().startsWith(live)) fail("the source is inside the installed app's data folder; copy it elsewhere first");
if (path.resolve(work).toLowerCase().startsWith(live)) fail("the work dir is inside the installed app's data folder");
if (fs.existsSync(work) && fs.readdirSync(work).length) fail("the work dir is not empty");
const sha = (f: string) => createHash("sha256").update(fs.readFileSync(f)).digest("hex");

async function main() {
  const report: Record<string, unknown> = {};
  const srcSha = sha(src);
  const dataDir = path.join(work, "data"), backupDir = path.join(work, "backups");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  const db = path.join(dataDir, "aharos.db");
  fs.copyFileSync(src, db);
  report.copyMatchesSource = sha(db) === srcSha;

  const clients: PrismaClient[] = [];
  const open: ClientFactory = (file) => { const c = new PrismaClient({ datasources: { db: { url: `${sqliteUrl(file)}?connection_limit=1` } }, log: ["error"] }); clients.push(c); return c; };
  const client = open(db);
  const migrations = loadMigrations(path.join(process.cwd(), "prisma", "migrations"));
  const tables = (await client.$queryRawUnsafe<Array<{ name: string }>>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name <> '_prisma_migrations' ORDER BY name")).map((t) => t.name);
  const counts = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, Number((await client.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT COUNT(*) AS n FROM "${t}"`))[0].n)])));
  const before = await inspectMigrations(client, migrations);
  report.before = { state: before.state, applied: before.applied.length, pending: before.pending, problems: before.problems, head: before.applied.at(-1) };
  report.integrityBefore = (await client.$queryRawUnsafe<Array<{ integrity_check: string }>>("PRAGMA integrity_check"))[0].integrity_check;
  const rowsBefore = await counts();

  const up = await upgradeDatabase({ db: client, open, migrations, backupDir, appVersion: "1.0.0-rc.5-rehearsal" });
  report.applied = up.applied;
  report.backup = up.backup ? { file: path.basename(up.backup.file ?? ""), reason: up.backup.reason } : null;
  const rowsAfter = await counts();
  report.rowCountsUnchanged = tables.every((t) => rowsBefore[t] === rowsAfter[t]);
  report.newTables = (await client.$queryRawUnsafe<Array<{ name: string }>>("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('Rfq','RfqLine','RfqSupplier','RfqQuote','RfqQuoteLine','RfqAward','ReplenishmentAlert') ORDER BY name")).map((t) => t.name);
  report.integrityAfter = (await client.$queryRawUnsafe<Array<{ integrity_check: string }>>("PRAGMA integrity_check"))[0].integrity_check;
  report.foreignKeyProblems = (await client.$queryRawUnsafe<unknown[]>("PRAGMA foreign_key_check")).length;
  report.reservationDefaults = await client.$queryRawUnsafe("SELECT COUNT(*) AS bookings, SUM(CASE WHEN durationMins = 90 THEN 1 ELSE 0 END) AS held90, SUM(CASE WHEN source IS NULL THEN 1 ELSE 0 END) AS sourceNull FROM Reservation");
  report.outletDefaults = await client.$queryRawUnsafe("SELECT COUNT(*) AS outlets, SUM(CASE WHEN reservationDurationMins = 90 AND reservationGraceMins = 15 THEN 1 ELSE 0 END) AS defaults FROM Outlet");
  report.vendorRulesNull = await client.$queryRawUnsafe("SELECT COUNT(*) AS links, SUM(CASE WHEN minOrderQty IS NULL AND orderMultiple IS NULL THEN 1 ELSE 0 END) AS noRules FROM VendorMaterial");
  const again = await upgradeDatabase({ db: client, open, migrations, backupDir, appVersion: "1.0.0-rc.5-rehearsal" });
  report.secondStart = { applied: again.applied.length, backup: again.backup !== null };
  const after = await inspectMigrations(client, migrations);
  report.after = { state: after.state, applied: after.applied.length, pending: after.pending.length, problems: after.problems };
  if (up.backup?.file) {
    const file = path.isAbsolute(up.backup.file) ? up.backup.file : path.join(backupDir, path.basename(up.backup.file));
    report.backupVerifies = await verifyBackupFile(open, file).then((v) => ({ ...v, manifest: undefined })).catch((e: unknown) => ({ error: String(e) }));
  }
  await Promise.all(clients.map((c) => c.$disconnect()));

  // The new services on the upgraded copy (read-only).
  process.env.DATABASE_URL = sqliteUrl(db);
  const { prisma } = await import("@/server/db/client");
  const { systemContext } = await import("@/server/auth/context");
  const { listReservations } = await import("@/server/services/reservations");
  const { computeReorder } = await import("@/server/services/reorder");
  const { listRfqs } = await import("@/server/services/rfq");
  const { listReplenishmentAlerts } = await import("@/server/services/replenishmentAlerts");
  const outlets = await prisma.outlet.findMany({ select: { id: true, organizationId: true } });
  const services: Array<Record<string, unknown>> = [];
  for (const o of outlets) {
    const ctx = systemContext(o.organizationId, [o.id]);
    const res = await listReservations(prisma, ctx, { outletId: o.id, take: 200 });
    const rec = await computeReorder(prisma, ctx, { outletId: o.id });
    services.push({ reservations: res.items.length, late: res.items.filter((r) => r.late).length, reorderRows: rec.rows.length, critical: rec.summary.critical, rfqs: (await listRfqs(prisma, ctx, { outletId: o.id })).items.length, alerts: (await listReplenishmentAlerts(prisma, ctx, o.id)).length });
  }
  report.servicesPerOutlet = services;
  await prisma.$disconnect();
  report.sourceUnchanged = sha(src) === srcSha;
  console.log(JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? Number(v) : v), 2));
}

main().catch((e) => { console.error("REHEARSAL FAILED:", e); process.exit(1); });
