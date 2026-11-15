/**
 * AUTH-02 (docs/security/AUTHENTICATION_SECURITY_AUDIT.md): taking an account back (reset link, recovery code,
 * support-assisted owner recovery) also ends every ACTIVE linked-desktop credential that user enrolled, in the same
 * transaction as the password change and session revocation. The hosted API refuses those credentials at once (401);
 * another user's device keeps working; an already revoked device keeps its history; audit rows carry no credential;
 * and a failure part-way leaves the recovery undone (nothing half-applied).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
vi.mock("next/headers", async () => (await import("../sync/harness")).nextHeadersMock());
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { prisma } from "@/server/db/client";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { createSession, generateToken, hashToken, validateToken } from "@/server/auth/session";
import { issuePasswordToken, findUsablePasswordToken } from "@/server/auth/passwordTokens";
import { completePasswordToken } from "@/server/auth/account";
import { generateRecoveryCodes, redeemRecoveryCode } from "@/server/auth/recoveryCodes";
import { base32Encode, completeOwnerRecovery, groupCode, recoverySigningMessage, requestOwnerRecovery, setTrustedRecoveryKeysForTests } from "@/server/auth/assistedRecovery";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { resetRateLimitStoreForTests } from "@/server/api/rateLimit";
import { setSecurityMailer } from "@/server/auth/securityMail";
import * as Sync from "@/app/api/sync/[[...path]]/route";
import { call } from "../api/routeSupport";

const onPostgres = /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");
const RUN = Date.now().toString(36);
const OLD = "Kitchen#Pass42";
const NEW = "Tandoor!Night77";
let orgId: string, outletId: string;
let n = 0;

const support = generateKeyPairSync("ed25519");
const rawPublic = (k: KeyObject) => k.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");

async function makeUser(role: string, outlet: string | null = null) {
  const u = await prisma.user.create({ data: { organizationId: orgId, email: `${role.toLowerCase()}-${RUN}-${++n}@devrev.test`, name: role, passwordHash: await hashPassword(OLD), lastLoginAt: new Date(), emailVerifiedAt: new Date() } });
  await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId: outlet, role } });
  return u;
}
/** A linked desktop enrolled by `userId` (as server/sync/device.ts stores it): returns the raw credential. */
async function linkDevice(userId: string, status: "ACTIVE" | "REVOKED" = "ACTIVE") {
  const token = generateToken();
  const row = await prisma.cloudDevice.create({
    data: { organizationId: orgId, outletId, enrolledById: userId, name: `Till ${++n}`, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 30 * 86_400_000), ...(status === "REVOKED" ? { status, revokedAt: new Date("2026-11-01T00:00:00Z") } : {}) },
  });
  return { token, id: row.id };
}
const feed = (token: string) => call(Sync, "GET", `orders?outletId=${outletId}`, { headers: { authorization: `Bearer ${token}` } });
const statusOf = async (id: string) => (await prisma.cloudDevice.findUniqueOrThrow({ where: { id } })).status;
function authorize(requestCode: string, email: string) {
  const nonce = requestCode.replace(/-/g, "");
  const exp = Math.floor((Date.now() + 3_600_000) / 1000);
  const sig = sign(null, recoverySigningMessage(nonce, email, exp), support.privateKey);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(exp, 0);
  return groupCode(base32Encode(Buffer.concat([head, sig])));
}
/** The device audit rows of a user's devices must name the reason and never the credential or its hash. */
async function expectCleanDeviceAudit(deviceId: string, token: string, reason: string) {
  const rows = await prisma.auditLog.findMany({ where: { organizationId: orgId, entityType: "CloudDevice", entityId: deviceId } });
  expect(rows).toHaveLength(1);
  expect(JSON.parse(rows[0].after!)).toEqual({ status: "REVOKED", reason });
  const all = JSON.stringify(await prisma.auditLog.findMany({ where: { organizationId: orgId } }));
  expect(all).not.toContain(token);
  expect(all).not.toContain(hashToken(token));
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `DevRevoke ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DR${RUN}`, name: "DR" } })).id;
  setTrustedRecoveryKeysForTests([{ id: "test", publicKey: rawPublic(support.publicKey) }]);
});
afterEach(async () => {
  await settleAfterCommit();
  setSecurityMailer(undefined);
  resetRateLimitStoreForTests();
});
afterAll(async () => {
  setTrustedRecoveryKeysForTests(undefined);
  await prisma.$disconnect();
});

describe("account recovery ends the user's linked desktops", () => {
  it("password reset: every active device of the user is revoked (401 at once); another user's device and an old revoked one are untouched", async () => {
    const owner = await makeUser("OWNER");
    const manager = await makeUser("MANAGER", outletId);
    const [d1, d2] = [await linkDevice(owner.id), await linkDevice(owner.id)];
    const old = await linkDevice(owner.id, "REVOKED");
    const theirs = await linkDevice(manager.id);
    expect((await feed(d1.token)).status).toBe(200);
    expect((await feed(theirs.token)).status).toBe(200);

    const link = await issuePasswordToken(prisma, { organizationId: orgId, userId: owner.id, purpose: "RESET" });
    await completePasswordToken(prisma, { token: link.token, password: NEW });

    for (const d of [d1, d2]) {
      expect(await statusOf(d.id)).toBe("REVOKED");
      expect((await feed(d.token)).status).toBe(401);
      await expectCleanDeviceAudit(d.id, d.token, "password_reset");
    }
    const oldRow = await prisma.cloudDevice.findUniqueOrThrow({ where: { id: old.id } });
    expect(oldRow.status).toBe("REVOKED");
    expect(oldRow.revokedAt?.toISOString()).toBe("2026-11-01T00:00:00.000Z"); // its history is kept as it was
    expect(await statusOf(theirs.id)).toBe("ACTIVE");
    expect((await feed(theirs.token)).status).toBe(200);
    const set = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityId: owner.id, action: "PASSWORD_SET" } });
    expect(JSON.parse(set.after!)).toMatchObject({ purpose: "RESET", devicesRevoked: 2 });
  });

  it("recovery code: the owner's devices are revoked with the sessions", async () => {
    const owner = await makeUser("OWNER");
    const session = (await createSession(prisma, owner.id)).token;
    const d = await linkDevice(owner.id);
    const { codes } = await generateRecoveryCodes(prisma, owner.id);
    await redeemRecoveryCode(prisma, { email: owner.email, code: codes[0], newPassword: NEW });
    expect(await validateToken(prisma, session)).toBeNull();
    expect(await statusOf(d.id)).toBe("REVOKED");
    expect((await feed(d.token)).status).toBe(401);
    await expectCleanDeviceAudit(d.id, d.token, "recovery_code");
    const used = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityId: owner.id, action: "RECOVERY_CODE_USED" } });
    expect(JSON.parse(used.after!)).toMatchObject({ sessionsRevoked: 1, devicesRevoked: 1 });
  });

  it("support-assisted owner recovery: the owner's devices are revoked with the sessions", async () => {
    const owner = await makeUser("OWNER");
    const d = await linkDevice(owner.id);
    const issued = requestOwnerRecovery(prisma, { email: owner.email });
    await settleAfterCommit();
    await completeOwnerRecovery(prisma, { email: owner.email, authorization: authorize(issued.requestCode, owner.email), newPassword: NEW });
    expect(await statusOf(d.id)).toBe("REVOKED");
    expect((await feed(d.token)).status).toBe(401);
    await expectCleanDeviceAudit(d.id, d.token, "assisted_recovery");
    const done = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityId: owner.id, action: "OWNER_RECOVERY_COMPLETED" } });
    expect(JSON.parse(done.after!)).toMatchObject({ devicesRevoked: 1 });
  });

  it("a user with no linked desktop recovers exactly as before (nothing to revoke, no device audit rows)", async () => {
    const owner = await makeUser("OWNER");
    const link = await issuePasswordToken(prisma, { organizationId: orgId, userId: owner.id, purpose: "RESET" });
    await completePasswordToken(prisma, { token: link.token, password: NEW });
    expect(await verifyPassword(NEW, (await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).passwordHash)).toBe(true);
    const set = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityId: owner.id, action: "PASSWORD_SET" } });
    expect(JSON.parse(set.after!)).toMatchObject({ devicesRevoked: 0 });
  });

  // A failure while revoking (injected with a SQLite trigger) rolls the whole recovery back: the password, the link, the
  // sessions and the devices are exactly as before, and the same link still works afterwards.
  it.runIf(!onPostgres)("a failure part-way leaves nothing half-applied; the link still works afterwards", async () => {
    const owner = await makeUser("OWNER");
    const session = (await createSession(prisma, owner.id)).token;
    const d = await linkDevice(owner.id);
    const link = await issuePasswordToken(prisma, { organizationId: orgId, userId: owner.id, purpose: "RESET" });
    const trigger = `devrev_fail_${RUN}`;
    await prisma.$executeRawUnsafe(`CREATE TRIGGER "${trigger}" BEFORE UPDATE ON "CloudDevice" WHEN OLD."id" = '${d.id}' BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);
    try {
      await expect(completePasswordToken(prisma, { token: link.token, password: NEW })).rejects.toThrow();
    } finally {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS "${trigger}"`);
    }
    expect(await verifyPassword(OLD, (await prisma.user.findUniqueOrThrow({ where: { id: owner.id } })).passwordHash)).toBe(true);
    expect(await validateToken(prisma, session)).toBe(owner.id);
    expect(await statusOf(d.id)).toBe("ACTIVE");
    await expect(findUsablePasswordToken(prisma, link.token)).resolves.toMatchObject({ userId: owner.id });
    expect(await prisma.auditLog.count({ where: { organizationId: orgId, entityId: owner.id, action: "PASSWORD_SET" } })).toBe(0);
    // Retried after the fault is gone: completes, and the device is revoked.
    await completePasswordToken(prisma, { token: link.token, password: NEW });
    expect(await statusOf(d.id)).toBe("REVOKED");
  });
});
