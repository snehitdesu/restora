/**
 * Takeaway order-to-bill time (services/waitTimes.ts): only paid takeaway orders in the window count; dine-in and
 * other outlets are left out; refused below the reports permission.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { type AccessContext } from "@/server/db/scope";
import { takeawayWaitSummary } from "@/server/services/waitTimes";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, otherOutletId: string;
const as = (role: string, org = orgId, outlet = outletId): AccessContext => ({ userId: `${role}-${RUN}`, organizationId: org, outletIds: [outlet], roles: [role], outletRoles: { [outlet]: [role] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const T0 = new Date("2026-12-01T10:00:00Z");
const at = (m: number) => new Date(T0.getTime() + m * 60_000);

async function paid(org: string, outlet: string, channel: string, minutes: number, base = T0) {
  await prisma.order.create({ data: { organizationId: org, outletId: outlet, channel, status: "PAID", createdAt: base, paidAt: new Date(base.getTime() + minutes * 60_000) } });
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Wait Org ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `WT${RUN}`.slice(0, 12), name: "Wait Central" } })).id;
  const other = (await prisma.organization.create({ data: { name: `Wait Other ${RUN}` } })).id;
  otherOutletId = (await prisma.outlet.create({ data: { organizationId: other, code: `WO${RUN}`.slice(0, 12), name: "Wait Other" } })).id;
  for (const m of [6, 8, 10, 12, 14]) await paid(orgId, outletId, "TAKEAWAY", m);
  await paid(orgId, outletId, "DINE_IN", 75); // a meal, not a wait: must not count
  await prisma.order.create({ data: { organizationId: orgId, outletId, channel: "TAKEAWAY", status: "OPEN", createdAt: T0 } }); // unpaid
  await paid(orgId, outletId, "TAKEAWAY", 30, new Date(T0.getTime() - 3 * 86_400_000)); // another day
  const other2 = await prisma.outlet.findUniqueOrThrow({ where: { id: otherOutletId } });
  await paid(other2.organizationId, otherOutletId, "TAKEAWAY", 50); // another restaurant
});

describe("takeaway wait summary", () => {
  it("averages paid takeaway orders in the window only", async () => {
    const s = await takeawayWaitSummary(prisma, as("MANAGER"), outletId, at(-60), at(120));
    expect(s.count).toBe(5);
    expect(s.averageMinutes).toBe(10);
    expect(s.p90Minutes).toBe(14);
  });

  it("is empty, not zero, when there are no takeaway orders", async () => {
    const s = await takeawayWaitSummary(prisma, as("MANAGER"), outletId, at(600), at(700));
    expect(s).toEqual({ count: 0, averageMinutes: null, p90Minutes: null });
  });

  it("is refused to a cashier and cannot read another restaurant's outlet", async () => {
    await expect(takeawayWaitSummary(prisma, as("KITCHEN"), outletId, at(-60), at(120))).rejects.toThrow();
    await expect(takeawayWaitSummary(prisma, as("OWNER"), otherOutletId, at(-60), at(120))).rejects.toThrow();
  });
});
