/**
 * UX plan §3.1: the offline counter's status for its own screens. Online (no offline engine) it says so; on the offline
 * engine it counts the bills waiting to be sent and gives the end of the business day; it needs order.view there.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError } from "@/server/db/scope";
import { offlineCounterStatus } from "@/server/services/offlineEngine";

const RUN = Date.now().toString(36);
let orgId: string, A: string;
beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `OCS ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `OCS${RUN}`, name: "Counter", timezone: "Asia/Kolkata" } })).id;
});
afterEach(() => { delete process.env.AHAROS_OFFLINE_COUNTER; });
afterAll(async () => { await prisma.$disconnect(); });

describe("offline counter status", () => {
  it("online, it says so and counts nothing", async () => {
    expect(await offlineCounterStatus(prisma, systemContext(orgId, [A]), A)).toEqual({ offline: false, pending: 0, dayEndsAt: null });
  });

  it("on the offline engine, it counts the waiting bills and gives the end of the business day", async () => {
    process.env.AHAROS_OFFLINE_COUNTER = "1";
    const s = await offlineCounterStatus(prisma, systemContext(orgId, [A]), A);
    expect(s.offline).toBe(true);
    expect(s.pending).toBe(0);
    expect(Date.parse(s.dayEndsAt!)).toBeGreaterThan(Date.now());
    expect(Date.parse(s.dayEndsAt!) - Date.now()).toBeLessThanOrEqual(24 * 3600_000 + 60_000);
  });

  it("needs order.view at the outlet", async () => {
    const kitchenOnly: AccessContext = { userId: `k-${RUN}`, organizationId: orgId, outletIds: [A], roles: ["STORE"], outletRoles: { [A]: ["STORE"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
    await expect(offlineCounterStatus(prisma, kitchenOnly, A)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
