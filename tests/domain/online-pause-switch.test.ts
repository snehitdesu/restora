/**
 * The owner's one-tap pause (masterData.setOnlineOrderingPaused / getOnlineOrderingState): needs outlet.manage,
 * flips Outlet.onlineOrderingPaused, is audited, and stays inside its own restaurant.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext } from "@/server/db/scope";
import { getOnlineOrderingState, setOnlineOrderingPaused } from "@/server/services/masterData";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, otherOutletId: string;
const as = (role: string, org = orgId, outlet = outletId): AccessContext => ({ userId: `${role}-${RUN}`, organizationId: org, outletIds: [outlet], roles: [role], outletRoles: { [outlet]: [role] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Pause Org ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PS${RUN}`.slice(0, 12), name: "Pause Central" } })).id;
  const other = (await prisma.organization.create({ data: { name: `Pause Other ${RUN}` } })).id;
  otherOutletId = (await prisma.outlet.create({ data: { organizationId: other, code: `PO${RUN}`.slice(0, 12), name: "Pause Other" } })).id;
});

describe("one-tap pause of guest ordering", () => {
  it("a manager can pause and resume, and each change is audited", async () => {
    const manager = as("MANAGER");
    expect(await getOnlineOrderingState(prisma, manager, outletId)).toEqual({ paused: false });
    expect(await setOnlineOrderingPaused(manager, outletId, true)).toEqual({ paused: true });
    expect(await getOnlineOrderingState(prisma, manager, outletId)).toEqual({ paused: true });
    expect(await setOnlineOrderingPaused(manager, outletId, false)).toEqual({ paused: false });
    const audits = await prisma.auditLog.findMany({ where: { organizationId: orgId, entityType: "Outlet", entityId: outletId }, orderBy: { createdAt: "asc" } });
    expect(audits.length).toBeGreaterThanOrEqual(2);
  });

  it("a cashier cannot change it, and cannot even read the switch", async () => {
    const cashier = as("CASHIER");
    await expect(setOnlineOrderingPaused(cashier, outletId, true)).rejects.toThrow();
    await expect(getOnlineOrderingState(prisma, cashier, outletId)).rejects.toThrow();
    expect(await getOnlineOrderingState(prisma, systemContext(orgId, [outletId]), outletId)).toEqual({ paused: false });
  });

  it("cannot touch another restaurant's outlet", async () => {
    await expect(setOnlineOrderingPaused(as("OWNER"), otherOutletId, true)).rejects.toThrow();
    expect((await prisma.outlet.findUnique({ where: { id: otherOutletId } }))!.onlineOrderingPaused).toBe(false);
  });
});
