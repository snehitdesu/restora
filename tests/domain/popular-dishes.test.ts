/**
 * UX plan 3.4: the POS "Popular" tab. The outlet's most-sold dishes on paid orders over the last 14 days, most sold
 * first; never another outlet's or another restaurant's sales, cancelled or old orders, or a dish no longer on the menu.
 * Ids only: the counter gets no quantities or figures.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { ForbiddenError, type AccessContext } from "@/server/db/scope";
import { POPULAR_WINDOW_DAYS, popularDishes } from "@/server/services/upsell";

const RUN = Date.now().toString(36);
const NOW = new Date("2026-12-09T08:00:00Z");
let orgId: string, A: string, B: string, otherOrg: string, otherOutlet: string;
const dish: Record<string, string> = {};

async function order(org: string, outlet: string, status: string, at: Date, lines: Array<[string, number]>) {
  await prisma.order.create({
    data: {
      organizationId: org, outletId: outlet, status, channel: "DINE_IN", source: "POS", subtotal: 0, discount: 0, tax: 0, total: 0, createdAt: at,
      items: { create: lines.map(([id, qty]) => ({ organizationId: org, outletId: outlet, menuItemId: id, name: id, qty, unitPrice: 0, lineTotal: 0 })) },
    },
  });
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Popular ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PA${RUN}`.slice(0, 12), name: "A" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PB${RUN}`.slice(0, 12), name: "B" } })).id;
  otherOrg = (await prisma.organization.create({ data: { name: `Popular other ${RUN}` } })).id;
  otherOutlet = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `PO${RUN}`.slice(0, 12), name: "O" } })).id;
  for (const name of ["dosa", "tea", "idli", "gone"]) {
    dish[name] = (await prisma.menuItem.create({ data: { organizationId: orgId, name: `${name} ${RUN}`, price: 50, active: name !== "gone" } })).id;
  }
  const foreign = (await prisma.menuItem.create({ data: { organizationId: otherOrg, name: `foreign ${RUN}`, price: 50 } })).id;
  const recent = new Date(NOW.getTime() - 2 * 86400_000);
  await order(orgId, A, "PAID", recent, [[dish.tea, 9], [dish.dosa, 3]]);
  await order(orgId, A, "PAID", recent, [[dish.dosa, 2], [dish.idli, 1]]);
  await order(orgId, A, "PAID", recent, [[dish.gone, 40]]); // no longer on the menu
  await order(orgId, A, "CANCELLED", recent, [[dish.idli, 50]]); // not a sale
  await order(orgId, A, "PAID", new Date(NOW.getTime() - (POPULAR_WINDOW_DAYS + 1) * 86400_000), [[dish.idli, 30]]); // too old
  await order(orgId, B, "PAID", recent, [[dish.idli, 25]]); // another outlet
  await order(otherOrg, otherOutlet, "PAID", recent, [[foreign, 99]]); // another restaurant
});
afterAll(async () => { await prisma.$disconnect(); });

describe("popular dishes for the POS", () => {
  it("are this outlet's most-sold dishes on recent paid orders, most sold first, ids only", async () => {
    const r = await popularDishes(prisma, systemContext(orgId, [A]), { outletId: A }, NOW);
    expect(r).toEqual({ menuItemIds: [dish.tea, dish.dosa, dish.idli] });
  });

  it("are refused for an outlet the caller cannot reach, and to a role that does not take orders", async () => {
    const cashierAtB: AccessContext = { userId: "u-b", organizationId: orgId, outletIds: [B], roles: ["CASHIER"], outletRoles: { [B]: ["CASHIER"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
    await expect(popularDishes(prisma, cashierAtB, { outletId: A }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
    const kitchenAtA: AccessContext = { userId: "u-k", organizationId: orgId, outletIds: [A], roles: ["KITCHEN"], outletRoles: { [A]: ["KITCHEN"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
    await expect(popularDishes(prisma, kitchenAtA, { outletId: A }, NOW)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
