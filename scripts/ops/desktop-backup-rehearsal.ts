/**
 * RESTORA Desktop backup & restore rehearsal on DISPOSABLE SQLite files.
 *
 *   npx tsx scripts/ops/desktop-backup-rehearsal.ts <empty scratch folder>
 *
 * Creates <folder>/live/aharos.db (first run with the Coders' Cafe data + one paid order), takes a verified backup
 * with the desktop's own createVerifiedBackup, checks a tampered copy and a corrupt restore are refused (target left
 * untouched), restores with swapInDatabase into <folder>/restored/aharos.db and compares row counts, integrity,
 * foreign keys, the owner's password, the paid order and setup state. Refuses a folder that already holds files, so
 * it can never touch a real installation's data. Prints a JSON report; exit 1 on any failure.
 */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

const W = process.argv[2]; // scratch dir
const live = path.join(W, "live", "aharos.db");
const restored = path.join(W, "restored", "aharos.db");
const backups = path.join(W, "backups");
const url = (f: string) => `file:${f.split(String.fromCharCode(92)).join("/")}`;
const cli = require.resolve("prisma/build/index.js");
const migrate = (f: string) => execFileSync(process.execPath, [cli, "migrate", "deploy"], { stdio: "ignore", env: { ...process.env, DATABASE_URL: url(f) } });

async function main() {
  if (!W) throw new Error("Usage: npx tsx scripts/ops/desktop-backup-rehearsal.ts <empty scratch folder>");
  if (fs.existsSync(W) && fs.readdirSync(W).length) throw new Error(`Refusing ${W}: the rehearsal folder must be new or empty`);
  for (const d of ["live", "restored", "backups"]) fs.mkdirSync(path.join(W, d), { recursive: true });
  migrate(live);
  process.env.DATABASE_URL = url(live);
  const { prisma } = await import("@/server/db/client");
  const { runFirstRun } = await import("../../desktop/runtime/firstRun");
  const { buildAccessContext } = await import("@/server/auth/context");
  const { placeOrder } = await import("@/server/services/orders");
  const { createPayment, verifyPayment } = await import("@/server/services/payment");
  const { settleAfterCommit } = await import("@/server/services/afterCommit");
  const { createVerifiedBackup, verifyBackupFile, sqliteUrl } = await import("../../desktop/runtime/backup");
  const { swapInDatabase } = await import("../../desktop/runtime/restore");
  const { verifyPassword } = await import("@/server/auth/password");
  const out: Record<string, unknown> = {};

  const PASSWORD = "Tandoor#Kitchen2026";
  const r = await runFirstRun(prisma, { organizationName: "Coders' Cafe", outletName: "Coders' Cafe", outletCode: "CC01", ownerName: "Rehearsal Owner", ownerEmail: "owner@rehearsal.example", ownerPassword: PASSWORD }, { starterMenu: true });
  out.firstRun = { items: r.starter && "items" in r.starter ? r.starter.items : r.starter, setupCompleted: r.setupCompleted };
  const owner = await prisma.user.findUniqueOrThrow({ where: { email: "owner@rehearsal.example" } });
  const ctx = await buildAccessContext(prisma, owner.id);
  const wedges = await prisma.menuItem.findFirstOrThrow({ where: { organizationId: r.organizationId, name: "Baked Potato Wedges" } });
  const order = await placeOrder(ctx, { outletId: r.outletId, channel: "TAKEAWAY", submit: true, idempotencyKey: "rehearsal-1", items: [{ menuItemId: wedges.id, qty: 2 }] });
  const total = Number((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).total);
  const pay = await createPayment(ctx, order.id, { method: "CASH", amount: total, idempotencyKey: "rehearsal-pay-1" });
  await verifyPayment(ctx, pay.id);
  await settleAfterCommit();

  const MODELS = ["organization", "user", "menuCategory", "menuItem", "recipe", "recipeVersion", "recipeLine", "material", "vendor", "vendorMaterial", "restaurantTable", "order", "orderItem", "payment", "kot", "taxInvoice", "inventoryLedger", "auditLog"] as const;
  const counts = async (db: PrismaClient) => Object.fromEntries(await Promise.all(MODELS.map(async (m) => [m, await (db[m] as unknown as { count(): Promise<number> }).count()])));
  const before = await counts(prisma as unknown as PrismaClient);
  out.orderTotal = total;

  const open = (f: string) => new PrismaClient({ datasources: { db: { url: sqliteUrl(f) } } });
  const manifest = await createVerifiedBackup({ db: prisma, open, backupDir: backups, reason: "manual", appVersion: "1.0.0-rc.5" });
  const backupFile = path.join(backups, manifest.file);
  out.backup = { file: manifest.file, sizeBytes: manifest.sizeBytes, sha256: manifest.sha256.slice(0, 16) + "…", integrity: manifest.integrity, migrations: manifest.migrations.length };
  out.verifyBackup = (await verifyBackupFile(open, backupFile)).ok;

  // Tampered copy must be refused.
  const bad = path.join(W, "tampered.db");
  fs.copyFileSync(backupFile, bad);
  const buf = fs.readFileSync(bad);
  for (let i = 4096; i < 4096 + 512 && i < buf.length; i++) buf[i] = buf[i] ^ 0xff;
  fs.writeFileSync(bad, buf);
  out.tamperedRefused = !(await verifyBackupFile(open, bad).catch(() => ({ ok: false }))).ok;

  // Restore target: an empty migrated database at a different path, with its own pre-restore copy as fallback.
  migrate(restored);
  const fallback = path.join(W, "restored", "pre-restore.db");
  fs.copyFileSync(restored, fallback);
  const verify = async (f: string) => { const v = await verifyBackupFile(open, f).catch((e) => ({ ok: false, error: String(e) })); return { ok: v.ok, error: "error" in v ? (v as { error?: string }).error : undefined }; };

  // Restore failure handling: a corrupt candidate is refused and the target is left exactly as it was.
  const targetBefore = fs.readFileSync(restored);
  out.corruptRestoreRefused = await swapInDatabase({ dbFile: restored, candidate: bad, fallback, verify, migrate: async () => migrate(restored) }).then(() => false, (e) => /failed verification/.test(String(e)));
  out.targetUntouchedAfterRefusal = Buffer.compare(targetBefore, fs.readFileSync(restored)) === 0;

  await swapInDatabase({ dbFile: restored, candidate: backupFile, fallback, verify, migrate: async () => migrate(restored) });
  const rdb = open(restored);
  const after = await counts(rdb);
  out.countsEqual = JSON.stringify(after) === JSON.stringify(before);
  out.counts = after;
  out.integrity = (await rdb.$queryRawUnsafe<Array<{ integrity_check: string }>>("PRAGMA integrity_check"))[0].integrity_check;
  out.foreignKeyProblems = (await rdb.$queryRawUnsafe<unknown[]>("PRAGMA foreign_key_check")).length;
  const rOwner = await rdb.user.findUniqueOrThrow({ where: { email: "owner@rehearsal.example" } });
  out.ownerPasswordVerifies = await verifyPassword(PASSWORD, rOwner.passwordHash);
  const rOrder = await rdb.order.findUniqueOrThrow({ where: { id: order.id }, include: { payments: true } });
  out.restoredOrder = { status: rOrder.status, total: Number(rOrder.total), payments: rOrder.payments.map((p) => `${p.method}:${p.status}`) };
  out.restoredSetupCompleted = (await rdb.organization.findUniqueOrThrow({ where: { id: r.organizationId } })).setupCompleted;
  out.restoredOpeningStockRows = await rdb.inventoryLedger.count({ where: { txnType: "OPENING_BALANCE" } });
  out.restoredSaleConsumptionRows = await rdb.inventoryLedger.count({ where: { txnType: "SALE_CONSUMPTION" } });
  await rdb.$disconnect();
  await prisma.$disconnect();
  console.log(JSON.stringify(out, null, 1));
  const passed = out.verifyBackup && out.tamperedRefused && out.corruptRestoreRefused && out.targetUntouchedAfterRefusal && out.countsEqual && out.integrity === "ok" && out.foreignKeyProblems === 0 && out.ownerPasswordVerifies && out.restoredSetupCompleted;
  console.log(passed ? "REHEARSAL PASSED" : "REHEARSAL FAILED");
  if (!passed) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
