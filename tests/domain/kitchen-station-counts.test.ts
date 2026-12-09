/**
 * UX plan §5: tickets still to cook per station (NEW, ACCEPTED, PREPARING); ready and finished tickets are not counted;
 * tickets with no station are "none"; only for people who may see the outlet's tickets.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError } from "@/server/db/scope";
import { kitchenStationCounts } from "@/server/services/kot";

const RUN = Date.now().toString(36);
let orgId: string, A: string, grill: string, bar: string, orderId: string;
let n = 0;
const role = (r: string): AccessContext => ({ userId: `${r}-${RUN}`, organizationId: orgId, outletIds: [A], roles: [r], outletRoles: { [A]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const kot = (status: string, stationId: string | null) => prisma.kot.create({ data: { organizationId: orgId, outletId: A, orderId, stationId, number: ++n, status } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `KSC ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `KSC${RUN}`, name: "Kitchen" } })).id;
  grill = (await prisma.kitchenStation.create({ data: { organizationId: orgId, outletId: A, name: "Grill", kind: "KITCHEN" } })).id;
  bar = (await prisma.kitchenStation.create({ data: { organizationId: orgId, outletId: A, name: "Bar", kind: "BAR" } })).id;
  orderId = (await prisma.order.create({ data: { organizationId: orgId, outletId: A, status: "OPEN", channel: "DINE_IN", source: "POS", subtotal: 0, total: 0 } })).id;
  for (const [s, st] of [["NEW", grill], ["ACCEPTED", grill], ["PREPARING", grill], ["READY", grill], ["SERVED", grill], ["NEW", bar], ["CANCELLED", bar], ["PREPARING", null]] as const) await kot(s, st);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("tickets to cook per station", () => {
  it("counts what is still to cook at each station", async () => {
    expect(await kitchenStationCounts(prisma, role("KITCHEN"), A)).toEqual({ total: 5, byStation: { [grill]: 3, [bar]: 1, none: 1 } });
  });

  it("only for people who may see the outlet's tickets", async () => {
    await expect(kitchenStationCounts(prisma, role("CASHIER"), A)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
