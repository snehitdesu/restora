/**
 * Roadmap G-12: "Tell the manager" on a late KDS ticket.
 *
 *  - the kitchen (kot.update) raises one KITCHEN_LATE alert that names the ticket and where the food goes;
 *  - repeated taps while the alert is unread add nothing (deduplicated); a cashier or captain cannot raise it;
 *  - managers see it, the kitchen that raised it does not (broadcast permission order.cancel);
 *  - a ticket that is ready, or another restaurant's ticket, is refused.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { alertManagerLateTicket, updateKOTStatus } from "@/server/services/kot";
import { listNotifications } from "@/server/services/notifications";

const RUN = Date.now().toString(36);
let orgId: string, A: string, sys: AccessContext, dosa: string;
const role = (id: string, r: string): AccessContext => ({ userId: `${id}-${RUN}`, organizationId: orgId, outletIds: [A], roles: [r], outletRoles: { [A]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Late Org ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `LA${RUN}`, name: "Late" } })).id;
  sys = systemContext(orgId, [A]);
  dosa = (await createMenuItem(sys, { name: `Dosa ${RUN}`, price: 120, taxPct: 5 })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

async function sentTicket() {
  const o = await placeOrder(sys, { outletId: A, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dosa, qty: 1 }] });
  return prisma.kot.findFirstOrThrow({ where: { orderId: o.id } });
}
const lateAlerts = (title: string) => prisma.notification.findMany({ where: { organizationId: orgId, type: "KITCHEN_LATE", title } });

describe("tell the manager about a late ticket", () => {
  it("the kitchen raises one alert naming the ticket; repeated taps add nothing while it is unread", async () => {
    const kot = await sentTicket();
    const kitchen = role("kit", "KITCHEN");
    expect(await alertManagerLateTicket(kitchen, kot.id)).toEqual({ told: true, alreadyTold: false });
    expect(await alertManagerLateTicket(kitchen, kot.id)).toEqual({ told: true, alreadyTold: true });
    const rows = await lateAlerts(`Kitchen: KOT ${kot.number} is running late`);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outletId: A, userId: null });
    expect(rows[0].body).toMatch(/^Takeaway( · Token \d+)? · order #[A-Z0-9]{6}\. The kitchen asked for a manager\.$/);
  });

  it("managers see it; the kitchen, the cashier and the captain do not", async () => {
    const kot = await sentTicket();
    await alertManagerLateTicket(role("kit", "KITCHEN"), kot.id);
    const title = `Kitchen: KOT ${kot.number} is running late`;
    const sees = async (ctx: AccessContext) => (await listNotifications(prisma, ctx, { take: 100 })).some((n: { title: string }) => n.title === title);
    expect(await sees(role("mgr", "MANAGER"))).toBe(true);
    expect(await sees(role("kit", "KITCHEN"))).toBe(false);
    expect(await sees(role("cash", "CASHIER"))).toBe(false);
    expect(await sees(role("cap", "CAPTAIN"))).toBe(false);
  });

  it("only the kitchen's own permission raises it", async () => {
    const kot = await sentTicket();
    await expect(alertManagerLateTicket(role("cash", "CASHIER"), kot.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(alertManagerLateTicket(role("cap", "CAPTAIN"), kot.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await lateAlerts(`Kitchen: KOT ${kot.number} is running late`)).toHaveLength(0);
  });

  it("a ready ticket and another restaurant's ticket are refused", async () => {
    const kitchen = role("kit", "KITCHEN");
    const kot = await sentTicket();
    for (const to of ["ACCEPTED", "PREPARING", "READY"] as const) await updateKOTStatus(kitchen, kot.id, to);
    await expect(alertManagerLateTicket(kitchen, kot.id)).rejects.toBeInstanceOf(ValidationError);

    const otherOrg = (await prisma.organization.create({ data: { name: `Late Other ${RUN}` } })).id;
    const B = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `LB${RUN}`, name: "Other" } })).id;
    const outsider: AccessContext = { userId: `out-${RUN}`, organizationId: otherOrg, outletIds: [B], roles: ["KITCHEN"], outletRoles: { [B]: ["KITCHEN"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
    const live = await sentTicket();
    await expect(alertManagerLateTicket(outsider, live.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await prisma.notification.count({ where: { organizationId: otherOrg } })).toBe(0);
  });
});
