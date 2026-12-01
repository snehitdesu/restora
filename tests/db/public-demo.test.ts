/**
 * The public demo restaurant (owner decision 2026-12-01): a passwordless 2-hour session where DEMO_SIGNIN=on, nothing
 * sent out, account and integration changes refused, rebuilt every night without turning off the append-only guards.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { seedDemoCafe, findDemoCafe } from "../../prisma/demo-cafe/seed";
import { deleteOrganizationData } from "../../prisma/coders-cafe/seed";
import { assertDemoAllows, assertNotDemoSession, isDemoOrganization, resetDemoRestaurant, runDemoReset, startDemoSession, DEMO_SESSION_SECONDS } from "@/server/services/demo";
import { accountMailerFor } from "@/server/auth/accountMail";
import { messagingFor } from "@/server/services/integrations";
import { missingAppendOnlyGuards } from "@/server/db/appendOnly";
import { ForbiddenError, NotFoundError } from "@/server/db/scope";
import { makeEnv } from "../domain/growthSupport";

const before = process.env.DEMO_SIGNIN;
beforeAll(async () => {
  // Another test may have left the sample café with an extra account (which a reset rightly refuses): wipe it.
  const left = await findDemoCafe(prisma);
  if (left && !left.isDemo) {
    await prisma.organization.update({ where: { id: left.id }, data: { isDemo: true } });
    await deleteOrganizationData(prisma, left.id);
  }
  await seedDemoCafe(prisma, { password: "throwaway-demo-password-1", reset: true, publicDemo: true });
}, 300_000);
afterAll(() => {
  if (before === undefined) delete process.env.DEMO_SIGNIN;
  else process.env.DEMO_SIGNIN = before;
});

describe("public demo", () => {
  it("is off unless DEMO_SIGNIN=on", async () => {
    delete process.env.DEMO_SIGNIN;
    await expect(startDemoSession(prisma, {})).rejects.toBeInstanceOf(NotFoundError);
    expect(await runDemoReset(prisma)).toEqual({ ran: false });
  });

  it("opens a 2-hour DEMO session as the demo café's owner", async () => {
    process.env.DEMO_SIGNIN = "on";
    const s = await startDemoSession(prisma, { ip: "203.0.113.9" });
    const row = await prisma.session.findUniqueOrThrow({ where: { id: s.sessionId }, include: { user: { select: { organizationId: true } } } });
    expect(row.authMethod).toBe("DEMO");
    expect(Math.round((s.expiresAt.getTime() - Date.now()) / 1000)).toBeGreaterThan(DEMO_SESSION_SECONDS - 60);
    expect(Math.round((s.expiresAt.getTime() - Date.now()) / 1000)).toBeLessThanOrEqual(DEMO_SESSION_SECONDS);
    expect(await isDemoOrganization(prisma, row.user.organizationId)).toBe(true);
  });

  it("sends nothing out, and refuses account and integration changes", async () => {
    const demo = (await findDemoCafe(prisma))!;
    expect(await accountMailerFor(prisma, demo.id)).toBeNull();
    expect(await messagingFor(prisma, demo.id, "EMAIL")).toBeNull();
    expect(() => assertDemoAllows("POST", "/api/integrations/connections")).toThrow(ForbiddenError);
    expect(() => assertDemoAllows("PATCH", "/api/system/backup-settings")).toThrow(ForbiddenError);
    expect(() => assertDemoAllows("GET", "/api/integrations/connections")).not.toThrow();
    expect(() => assertDemoAllows("POST", "/api/orders")).not.toThrow();
    expect(() => assertNotDemoSession({ authMethod: "DEMO" })).toThrow(ForbiddenError);
    expect(() => assertNotDemoSession({ authMethod: "PASSWORD" })).not.toThrow();
  });

  it("the nightly rebuild wipes the demo (ledger and audit included) with the guards still on, and ends demo sessions", async () => {
    const old = (await findDemoCafe(prisma))!;
    expect(await prisma.inventoryLedger.count({ where: { organizationId: old.id } })).toBeGreaterThan(0);
    await resetDemoRestaurant(prisma);
    expect(await missingAppendOnlyGuards(prisma)).toEqual([]);
    expect(await prisma.inventoryLedger.count({ where: { organizationId: old.id } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { organizationId: old.id } })).toBe(0);
    expect(await prisma.session.count({ where: { authMethod: "DEMO", user: { organizationId: old.id } } })).toBe(0);
    const fresh = (await findDemoCafe(prisma))!;
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.isDemo).toBe(true);
  }, 300_000);

  it("a real restaurant's ledger and audit rows still cannot be deleted", async () => {
    const env = await makeEnv("NotDemo");
    const row = await prisma.auditLog.create({ data: { organizationId: env.orgId, action: "UPDATE", entityType: "Test", entityId: "x" } as never });
    await expect(prisma.$executeRawUnsafe(`DELETE FROM "AuditLog" WHERE "id" = '${row.id}'`)).rejects.toThrow(/append-only/);
    expect(await prisma.auditLog.count({ where: { id: row.id } })).toBe(1);
  });
});
