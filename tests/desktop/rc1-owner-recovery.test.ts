/**
 * The case that exposed the gap: a restaurant installed 1.0.0-rc.1, created its Owner, forgot the password, and
 * later installed a newer build over it.
 *
 * "RC.1" here is the real thing: the migrations that release shipped (3b88053, up to 20261011100000_fk_indexes;
 * the files are byte-for-byte unchanged, see identity-freeze.test.ts), with rows written by raw SQL against THAT
 * schema. RC.1 had no recovery codes and no verified email, so after the upgrade the Owner has no recovery codes,
 * no confirmed address and no second owner. This suite upgrades the file exactly as the desktop does at start-up
 * and then proves the Owner gets back in through support-authorized recovery, on the same restaurant, with every
 * existing row intact and without being sent through first-time setup.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { applyMigrations, inspectMigrations, loadMigrations } from "../../desktop/runtime/migrator";
import { sqliteUrl, verifyBackupFile, type ClientFactory } from "../../desktop/runtime/backup";
import { upgradeDatabase } from "../../desktop/runtime/upgrade";
import { loginWithPassword } from "@/server/auth/login";
import { resetRequestOutcome, requestPasswordReset, RESET_MANAGER_MESSAGE } from "@/server/auth/account";
import { generateRecoveryCodes, redeemRecoveryCode, recoverySetupGaps, recoveryStatus, INVALID_RECOVERY_MESSAGE } from "@/server/auth/recoveryCodes";
import { base32Encode, completeOwnerRecovery, groupCode, recoverySigningMessage, requestOwnerRecovery, setTrustedRecoveryKeysForTests, INVALID_AUTHORIZATION_MESSAGE } from "@/server/auth/assistedRecovery";
import { bootstrapOwner, ALREADY_INITIALIZED } from "@/server/services/bootstrap";
import { setSecurityMailer } from "@/server/auth/securityMail";
import { settleAfterCommit } from "@/server/services/afterCommit";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "restora-rc1-recovery-"));
const dbFile = path.join(tmp, "data", "aharos.db");
const backupDir = path.join(tmp, "backups");
const clients: PrismaClient[] = [];
const open: ClientFactory = (file) => {
  const c = new PrismaClient({ datasources: { db: { url: `${sqliteUrl(file)}?connection_limit=1` } }, log: ["error"] });
  clients.push(c);
  return c;
};

const MIGRATIONS = loadMigrations(path.join(process.cwd(), "prisma", "migrations"));
const RC1_LAST = "20261011100000_fk_indexes";
const RC1 = MIGRATIONS.filter((m) => m.name <= RC1_LAST);
const OWNER_EMAIL = "owner@synthetic-cafe.example";
const FORGOTTEN = "Forgotten#Pass11"; // nobody in this suite ever signs in with it after the upgrade
const NEW = "Tandoor!Night77";
const NOW = "2026-10-12 10:00:00";
const support = generateKeyPairSync("ed25519");

let db: PrismaClient;
let rc1Hash: string;

function authorize(requestCode: string, email: string) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const sig = sign(null, recoverySigningMessage(requestCode.replace(/-/g, ""), email, exp), support.privateKey);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(exp, 0);
  return groupCode(base32Encode(Buffer.concat([head, sig])));
}

/** Everything the restaurant had before the upgrade, as plain values. */
async function restaurant() {
  const q = <T,>(s: string) => db.$queryRawUnsafe<T[]>(s);
  return {
    org: await q(`SELECT id, name FROM "Organization" ORDER BY id`),
    outlet: await q(`SELECT id, code, name FROM "Outlet" ORDER BY id`),
    users: await q(`SELECT id, email, name, active FROM "User" ORDER BY id`),
    memberships: await q(`SELECT id, userId, role, outletId, active FROM "Membership" ORDER BY id`),
    menu: await q(`SELECT id, name FROM "MenuItem" ORDER BY id`),
    orders: await q(`SELECT id, status, CAST(total AS TEXT) AS total FROM "Order" ORDER BY id`),
    payments: await q(`SELECT id, method, status, CAST(amount AS TEXT) AS amount FROM "Payment" ORDER BY id`),
  };
}

const pg = process.env.TEST_DATABASE_URL?.startsWith("postgres");

describe.skipIf(pg)("RC.1 installation, Owner password forgotten, upgraded in place", () => {
  let before: Awaited<ReturnType<typeof restaurant>>;

  beforeAll(async () => {
    fs.mkdirSync(path.dirname(dbFile), { recursive: true });
    db = open(dbFile) as unknown as PrismaClient;
    setTrustedRecoveryKeysForTests([{ id: "test", publicKey: support.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64") }]);
    setSecurityMailer(null); // an offline desktop: no email at all
    rc1Hash = await bcrypt.hash(FORGOTTEN, 4);
  });
  afterAll(async () => {
    await settleAfterCommit();
    setTrustedRecoveryKeysForTests(undefined);
    setSecurityMailer(undefined);
    await Promise.all(clients.map((c) => c.$disconnect().catch(() => undefined)));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("step 1-2: RC.1 creates the restaurant and its Owner (RC.1 schema: no recovery codes, no verified email)", async () => {
    expect(RC1.at(-1)!.name).toBe(RC1_LAST);
    expect(MIGRATIONS.length).toBeGreaterThan(RC1.length);
    await applyMigrations(db, RC1);
    await db.$queryRawUnsafe("PRAGMA journal_mode = WAL");
    const tables = (await db.$queryRawUnsafe<{ name: string }[]>(`SELECT name FROM sqlite_master WHERE type='table'`)).map((t) => t.name);
    expect(tables).not.toContain("RecoveryCode");
    expect(tables).not.toContain("OwnerRecoveryRequest");
    const sql = [
      `INSERT INTO "Organization" (id, name, updatedAt) VALUES ('org1', 'Synthetic Cafe', '${NOW}')`,
      `INSERT INTO "Outlet" (id, organizationId, code, name, updatedAt) VALUES ('out1', 'org1', 'SYN01', 'Main', '${NOW}')`,
      `INSERT INTO "User" (id, organizationId, email, name, passwordHash, lastLoginAt, updatedAt) VALUES ('usr1', 'org1', '${OWNER_EMAIL}', 'Synthetic Owner', '${rc1Hash}', '${NOW}', '${NOW}')`,
      `INSERT INTO "Membership" (id, organizationId, userId, outletId, role, updatedAt) VALUES ('mem1', 'org1', 'usr1', NULL, 'OWNER', '${NOW}')`,
      `INSERT INTO "MenuItem" (id, organizationId, name, updatedAt) VALUES ('item1', 'org1', 'Filter Coffee', '${NOW}')`,
      `INSERT INTO "MenuItem" (id, organizationId, name, updatedAt) VALUES ('item2', 'org1', 'Masala Dosa', '${NOW}')`,
      `INSERT INTO "Order" (id, organizationId, outletId, status, subtotal, tax, total, updatedAt) VALUES ('ord1', 'org1', 'out1', 'PAID', 180, 9, 189, '${NOW}')`,
      `INSERT INTO "Payment" (id, organizationId, outletId, orderId, method, status, amount) VALUES ('pay1', 'org1', 'out1', 'ord1', 'CASH', 'SUCCESS', 189)`,
    ];
    for (const s of sql) await db.$executeRawUnsafe(s);
    before = await restaurant();
    expect(before.users).toHaveLength(1);
  });

  it("step 4-5: the new version upgrades the database in place after a verified backup, and finds the existing restaurant", async () => {
    const result = await upgradeDatabase({ db, open, migrations: MIGRATIONS, backupDir, appVersion: "test" });
    expect(result.applied).toContain("20261023100000_owner_recovery");
    expect(result.applied).toContain("20261112100000_password_recovery");
    expect(result.pending).toEqual([]);
    expect(result.backup).not.toBeNull();
    const verified = await verifyBackupFile(open, path.join(backupDir, result.backup!.file));
    expect(verified.ok).toBe(true);
    const status = await inspectMigrations(db, MIGRATIONS);
    expect(status.problems).toEqual([]);
    // Every row the restaurant had is still there, unchanged.
    expect(await restaurant()).toEqual(before);
    expect((await db.user.findUniqueOrThrow({ where: { id: "usr1" } })).passwordHash).toBe(rc1Hash);
  });

  it("step 6: the app shows sign-in, not first-time setup, and setup can not be re-run to get around the password", async () => {
    // dbtool's `status`: initialized when an organization or a user exists; only an uninitialized database opens the wizard.
    expect(await db.organization.count()).toBe(1);
    expect(await db.user.count()).toBe(1);
    expect((await db.organization.findUniqueOrThrow({ where: { id: "org1" } })).setupCompleted).toBe(true);
    await expect(bootstrapOwner(db, { organizationName: "Second Cafe", outletName: "Main", outletCode: "SEC01", ownerName: "Intruder", ownerEmail: "intruder@synthetic-cafe.example", ownerPassword: NEW } as never)).rejects.toThrow(ALREADY_INITIALIZED);
    expect(await db.organization.count()).toBe(1);
    expect(await db.user.count()).toBe(1);
  });

  it("the lockout is real: no recovery codes, no confirmed email, no reset email, no second owner", async () => {
    expect(await recoveryStatus(db, "usr1")).toMatchObject({ eligible: true, total: 0, remaining: 0, activeOwners: 1 });
    expect(await recoverySetupGaps(db, "usr1")).toEqual(["no_codes", "email_not_verified", "sole_owner"]);
    expect(await resetRequestOutcome(db)).toEqual({ delivery: "manager", message: RESET_MANAGER_MESSAGE });
    await requestPasswordReset(db, { email: OWNER_EMAIL });
    expect(await db.passwordToken.count()).toBe(0);
    await expect(redeemRecoveryCode(db, { email: OWNER_EMAIL, code: "ABCD-EFGH-JKMN-PQRS", newPassword: NEW })).rejects.toThrow(INVALID_RECOVERY_MESSAGE);
    await expect(loginWithPassword(db, { email: OWNER_EMAIL, password: NEW })).rejects.toThrow();
    await settleAfterCommit();
  });

  it("step 7: the Owner recovers access with a support authorization; nothing works without it", async () => {
    const issued = requestOwnerRecovery(db, { email: OWNER_EMAIL });
    await settleAfterCommit();
    expect(await db.ownerRecoveryRequest.count({ where: { userId: "usr1", usedAt: null } })).toBe(1);
    // The request code alone, or a made-up authorization, changes nothing.
    await expect(completeOwnerRecovery(db, { email: OWNER_EMAIL, authorization: issued.requestCode, newPassword: NEW })).rejects.toThrow(INVALID_AUTHORIZATION_MESSAGE);
    expect((await db.user.findUniqueOrThrow({ where: { id: "usr1" } })).passwordHash).toBe(rc1Hash);

    const done = await completeOwnerRecovery(db, { email: OWNER_EMAIL, authorization: authorize(issued.requestCode, OWNER_EMAIL), newPassword: NEW }, { userAgent: "RESTORA Desktop" });
    expect(done).toMatchObject({ email: OWNER_EMAIL, notice: "not_verified" });
    await settleAfterCommit();
    const session = await loginWithPassword(db, { email: OWNER_EMAIL, password: NEW });
    expect(session).toBeTruthy();
    await expect(loginWithPassword(db, { email: OWNER_EMAIL, password: FORGOTTEN })).rejects.toThrow();

    const trail = (await db.auditLog.findMany({ where: { entityId: "usr1", action: { startsWith: "OWNER_RECOVERY" } }, orderBy: { createdAt: "asc" } })).map((a) => a.action);
    expect(trail).toEqual(["OWNER_RECOVERY_REQUESTED", "OWNER_RECOVERY_FAILED", "OWNER_RECOVERY_COMPLETED"]);
  });

  it("step 8: same restaurant, same owner account, same data; and the Owner can now make recovery codes for next time", async () => {
    expect(await restaurant()).toEqual(before);
    expect(await db.organization.count()).toBe(1);
    expect(await db.user.count()).toBe(1);
    expect(await db.membership.count({ where: { role: "OWNER" } })).toBe(1);
    const { codes } = await generateRecoveryCodes(db, "usr1");
    expect(codes).toHaveLength(10);
    await settleAfterCommit();
    await expect(redeemRecoveryCode(db, { email: OWNER_EMAIL, code: codes[0], newPassword: "Biryani$Monsoon88" })).resolves.toMatchObject({ remaining: 9 });
    await settleAfterCommit();
    await expect(loginWithPassword(db, { email: OWNER_EMAIL, password: "Biryani$Monsoon88" })).resolves.toBeTruthy();
    expect(await restaurant()).toEqual(before);
  });
});
