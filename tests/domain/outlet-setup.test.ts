/**
 * The dashboard's "Getting ready" data (services/outletSetup.ts): what a new outlet has set up, read from the real
 * database; refused to staff below manager and to other restaurants.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { type AccessContext } from "@/server/db/scope";
import { outletSetupStatus } from "@/server/services/outletSetup";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, otherOutletId: string;
const as = (role: string, org = orgId, outlet = outletId): AccessContext => ({ userId: `${role}-${RUN}`, organizationId: org, outletIds: [outlet], roles: [role], outletRoles: { [outlet]: [role] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const step = (r: Awaited<ReturnType<typeof outletSetupStatus>>, id: string) => r.steps.find((s) => s.id === id)!;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Setup Org ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ST${RUN}`.slice(0, 12), name: "Setup Central" } })).id;
  const other = (await prisma.organization.create({ data: { name: `Setup Other ${RUN}` } })).id;
  otherOutletId = (await prisma.outlet.create({ data: { organizationId: other, code: `SO${RUN}`.slice(0, 12), name: "Setup Other" } })).id;
});

describe("outlet setup status", () => {
  it("a brand-new outlet is not ready and lists what is missing", async () => {
    const r = await outletSetupStatus(prisma, as("MANAGER"), outletId);
    expect(r.readyToOpen).toBe(false);
    expect(step(r, "menuItemsActive").done).toBe(false);
    expect(step(r, "tablesOrQr").done).toBe(false);
    expect(step(r, "printersConfigured").done).toBe(false);
    expect(step(r, "openingHoursSet").done).toBe(false);
  });

  it("steps turn done as the outlet is set up, and it becomes ready when every required step is done", async () => {
    await prisma.menuItem.create({ data: { organizationId: orgId, name: `Tea ${RUN}`, price: 30, taxPct: 5, station: "KITCHEN" } });
    await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId, code: "S1" } });
    await prisma.user.create({ data: { organizationId: orgId, email: `setup-${RUN}@example.test`, name: "Setup Staff", passwordHash: "x" } });
    await prisma.printer.create({ data: { organizationId: orgId, outletId, name: "Counter", role: "RECEIPT", transport: "SIMULATED" } });
    await prisma.outlet.update({ where: { id: outletId }, data: { openTime: "09:00", closeTime: "22:00" } });
    const r = await outletSetupStatus(prisma, as("OWNER"), outletId);
    for (const id of ["menuItemsActive", "tablesOrQr", "staffWithRole", "printersConfigured", "openingHoursSet"]) expect(step(r, id).done, id).toBe(true);
    expect(step(r, "onlinePaymentConnected").done).toBe(false);
    expect(r.readyToOpen).toBe(true);
  });

  it("is refused to a cashier and cannot read another restaurant's outlet", async () => {
    await expect(outletSetupStatus(prisma, as("CASHIER"), outletId)).rejects.toThrow();
    await expect(outletSetupStatus(prisma, as("OWNER"), otherOutletId)).rejects.toThrow();
  });
});
