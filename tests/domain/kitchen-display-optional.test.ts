/**
 * Optional kitchen display per outlet (services/kitchenDisplay.ts), through the real order, KOT and payment services.
 * Outlets use cyclic tokens (the default), where an order holds its token until it is paid AND every ticket is out.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { contextFromMemberships, systemContext } from "@/server/auth/context";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { updateOutlet } from "@/server/services/masterData";
import { ForbiddenError } from "@/server/db/scope";

const RUN = Date.now().toString(36);
let orgId: string, withKds: string, noKds: string, dish: string;
let sys: ReturnType<typeof systemContext>;

const tickets = (orderId: string) => prisma.kot.findMany({ where: { orderId }, select: { status: true, servedAt: true, readyAt: true, items: { select: { status: true } } } });
const orderRow = (orderId: string) => prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { status: true, activeTokenId: true, tokenReleasedAt: true, token: true } });

/** Counter sale sent to the kitchen, then paid in cash. */
async function sale(outletId: string, pay = true) {
  const o = await placeOrder(sys, { outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dish, qty: 2 }] });
  if (pay) {
    const p = await createPayment(sys, o.id, { method: "CASH", amount: 120 });
    await verifyPayment(sys, p.id);
  }
  return o.id;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `KDS ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  withKds = (await prisma.outlet.create({ data: { organizationId: orgId, code: `KY${RUN}`, name: "With display", timezone: "Asia/Kolkata" } })).id;
  noKds = (await prisma.outlet.create({ data: { organizationId: orgId, code: `KN${RUN}`, name: "Printed tickets", timezone: "Asia/Kolkata", kdsEnabled: false } })).id;
  sys = systemContext(orgId, [withKds, noKds]);
  dish = (await createMenuItem(sys, { name: `Idli ${RUN}`, price: 60, taxPct: 0 })).id;
});

afterAll(async () => { await prisma.$disconnect(); });

describe("kitchen display ON (default): unchanged", () => {
  it("new outlets use the display", async () => {
    expect((await prisma.outlet.findUniqueOrThrow({ where: { id: withKds } })).kdsEnabled).toBe(true);
  });

  it("paying leaves the tickets to the kitchen, and the token stays held until they are served", async () => {
    const id = await sale(withKds);
    expect((await tickets(id)).map((k) => k.status)).toEqual(["NEW"]);
    const o = await orderRow(id);
    expect(o.status).toBe("PAID");
    expect(o.activeTokenId).not.toBeNull();
  });
});

describe("kitchen display OFF: printed tickets only", () => {
  it("tickets are still created (they print), and stay open until the order is paid", async () => {
    const id = await sale(noKds, false);
    expect((await tickets(id)).map((k) => k.status)).toEqual(["NEW"]);
    expect((await orderRow(id)).activeTokenId).not.toBeNull();
  });

  it("paying closes the tickets (SERVED, no fake ready time) and frees the token", async () => {
    const id = await sale(noKds);
    const t = await tickets(id);
    expect(t.map((k) => k.status)).toEqual(["SERVED"]);
    expect(t[0].servedAt).not.toBeNull();
    expect(t[0].readyAt).toBeNull(); // never a prep-time sample
    expect(t[0].items.every((i) => i.status === "SERVED")).toBe(true);
    const o = await orderRow(id);
    expect(o.status).toBe("PAID");
    expect(o.token).not.toBeNull(); // the guest's number is kept on the bill
    expect(o.activeTokenId).toBeNull();
    expect(o.tokenReleasedAt).not.toBeNull();
  });

  it("the closing is audited with the ticket numbers", async () => {
    const id = await sale(noKds);
    const kot = await prisma.kot.findFirstOrThrow({ where: { orderId: id }, select: { number: true } });
    const row = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityType: "Order", entityId: id, after: { contains: "kotsClosed" } } });
    expect(JSON.parse(row.after!)).toEqual({ kotsClosed: [kot.number], via: "paid", reason: "no kitchen display at this outlet" });
  });

  it("a paid order no longer appears as waiting to be served", async () => {
    const id = await sale(noKds);
    const waiting = await prisma.order.count({ where: { id, status: "PAID", kots: { some: { status: { notIn: ["SERVED", "CANCELLED"] } } } } });
    expect(waiting).toBe(0);
  });
});

describe("switching the display off", () => {
  it("closes already-paid orders' open tickets and frees their tokens; unpaid orders keep theirs", async () => {
    const outlet = (await prisma.outlet.create({ data: { organizationId: orgId, code: `KS${RUN}`, name: "Switching", timezone: "Asia/Kolkata" } })).id;
    const ctx = systemContext(orgId, [outlet]);
    sys = systemContext(orgId, [withKds, noKds, outlet]);
    const paid = await sale(outlet);
    const unpaid = await sale(outlet, false);
    expect((await tickets(paid)).map((k) => k.status)).toEqual(["NEW"]);

    const r = await updateOutlet(ctx, outlet, { kdsEnabled: false });
    expect(r.kdsEnabled).toBe(false);
    expect(r.ticketsClosedForOrders).toBe(1);
    expect((await tickets(paid)).map((k) => k.status)).toEqual(["SERVED"]);
    expect((await orderRow(paid)).activeTokenId).toBeNull();
    expect((await tickets(unpaid)).map((k) => k.status)).toEqual(["NEW"]);
    expect((await orderRow(unpaid)).activeTokenId).not.toBeNull();

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityType: "Outlet", entityId: outlet }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(audit.before!).kdsEnabled).toBe(true);
    expect(JSON.parse(audit.after!)).toMatchObject({ kdsEnabled: false, ticketsClosedForOrders: 1 });

    // Turning it back on changes no ticket; the kitchen takes over from the next ticket.
    const back = await updateOutlet(ctx, outlet, { kdsEnabled: true });
    expect(back.ticketsClosedForOrders).toBe(0);
    expect((await tickets(unpaid)).map((k) => k.status)).toEqual(["NEW"]);
  });

  it("an outlet Manager may switch it (outlet.manage); a cashier may not", async () => {
    const outlets = [{ id: withKds, active: true }, { id: noKds, active: true }];
    const as = (role: string) => contextFromMemberships({ id: "u", organizationId: orgId, isSuperAdmin: false }, [{ role, outletId: withKds }], outlets);
    await expect(updateOutlet(as("CASHIER"), withKds, { kdsEnabled: false })).rejects.toBeInstanceOf(ForbiddenError);
    const r = await updateOutlet(as("MANAGER"), withKds, { kdsEnabled: false });
    expect(r.kdsEnabled).toBe(false);
    await updateOutlet(as("MANAGER"), withKds, { kdsEnabled: true });
  });
});
