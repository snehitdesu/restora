/**
 * Billing rule of 2026-10-25: an item the kitchen voids on the KDS comes off the bill only with a manager's approval
 * (orders.ts removeVoidedItem; the route adds a fresh password confirmation, "order.void_item").
 *
 *  - voiding a KOT changes nothing on the bill by itself; cashiers and the kitchen cannot remove the line;
 *  - a manager removes it with a reason: totals are recomputed and the audit trail keeps the line, reason and approver;
 *  - "wasted": the line's recipe is written off once as wastage; settlement never consumes the removed line, so the
 *    stock moves exactly once (waste or sale), never twice; a retry changes nothing;
 *  - a settled order is refused (refund instead), and the new total may never fall below what was already paid.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError, NotFoundError } from "@/server/db/scope";
import { recordOpeningStock, currentQuantity } from "@/server/services/inventory";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder, removeVoidedItem } from "@/server/services/orders";
import { updateKOTStatus } from "@/server/services/kot";
import { createPayment, verifyPayment, refundPayment } from "@/server/services/payment";
import { num } from "@/domain/money";

const RUN = Date.now().toString(36);
let orgId: string, A: string, sys: AccessContext, manager: AccessContext, cashier: AccessContext, kitchen: AccessContext;
let kg: string, g: string, rice: string, bowl: string, dal: string;

const role = (id: string, r: string): AccessContext => ({ userId: `${id}-${RUN}`, organizationId: orgId, outletIds: [A], roles: [r], outletRoles: { [A]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const riceOnHand = async () => num(await currentQuantity(prisma, sys, A, rice));
const ledger = (where: object) => prisma.inventoryLedger.aggregate({ where: { materialId: rice, ...where }, _sum: { qty: true } }).then((r) => num(r._sum.qty ?? 0));

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `KVoid Org ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `KV${RUN}`, name: "KVoid" } })).id;
  sys = systemContext(orgId, [A]);
  manager = role("mgr", "MANAGER");
  cashier = role("cash", "CASHIER");
  kitchen = role("kit", "KITCHEN");
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  g = (await prisma.unit.create({ data: { organizationId: orgId, code: `g${RUN}`, name: "g", kind: "WEIGHT" } })).id;
  await prisma.unitConversion.create({ data: { organizationId: orgId, fromUnitId: g, toUnitId: kg, factor: 0.001 } });
  rice = (await prisma.material.create({ data: { organizationId: orgId, sku: `rice-${RUN}`, name: `Rice ${RUN}`, baseUnitId: kg } })).id;
  bowl = (await createMenuItem(sys, { name: `Bowl ${RUN}`, price: 200, taxPct: 5 })).id;
  const r = await prisma.recipe.create({ data: { organizationId: orgId, name: `Bowl R ${RUN}`, outputType: "MENU_ITEM", menuItemId: bowl } });
  const v = await prisma.recipeVersion.create({ data: { organizationId: orgId, recipeId: r.id, version: 1, status: "APPROVED", yieldQty: 1 } });
  await prisma.recipeLine.create({ data: { organizationId: orgId, recipeVersionId: v.id, componentType: "MATERIAL", materialId: rice, qty: 200, unitId: g } }); // 200 g a bowl
  dal = (await createMenuItem(sys, { name: `Dal ${RUN}`, price: 100, taxPct: 5 })).id; // no recipe
  await recordOpeningStock(sys, { outletId: A, lines: [{ materialId: rice, qty: 10, rate: 80 }] });
});

afterAll(async () => { await prisma.$disconnect(); });

/** A takeaway order of 2 bowls + 1 dal, sent to the kitchen (one KOT); returns the order and its lines. */
async function sentOrder() {
  const o = await placeOrder(sys, { outletId: A, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: bowl, qty: 2 }, { menuItemId: dal, qty: 1 }] });
  const kot = await prisma.kot.findFirstOrThrow({ where: { orderId: o.id } });
  const bowlLine = o.items.find((i) => i.menuItemId === bowl)!;
  return { o, kot, bowlLine };
}
const orderOf = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { items: true } });
const payInFull = async (orderId: string) => {
  const p = await createPayment(sys, orderId, { method: "CASH", amount: num((await orderOf(orderId)).total) });
  await verifyPayment(sys, p.id);
  return p.id;
};

describe("kitchen-voided items and the bill", () => {
  it("a KDS void alone leaves the bill as it is; only a manager can take the line off", async () => {
    const { o, kot, bowlLine } = await sentOrder();
    expect(num(o.total)).toBe(525); // (2 x 200 + 100) + 5%
    await updateKOTStatus(kitchen, kot.id, "CANCELLED");
    expect(num((await orderOf(o.id)).total)).toBe(525);

    await expect(removeVoidedItem(cashier, bowlLine.id, { reason: "kitchen out of rice", wasted: false })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(removeVoidedItem(kitchen, bowlLine.id, { reason: "kitchen out of rice", wasted: false })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(removeVoidedItem(manager, bowlLine.id, { reason: "x", wasted: false })).rejects.toThrow(); // a reason is required

    const before = await riceOnHand();
    const r = await removeVoidedItem(manager, bowlLine.id, { reason: "kitchen out of rice", wasted: false });
    expect(r.wastageId).toBeNull();
    const after = await orderOf(o.id);
    expect(after.items.map((i) => i.menuItemId)).toEqual([dal]);
    expect(num(after.total)).toBe(105);
    expect(await riceOnHand()).toBe(before); // nothing was made, nothing moves

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "OrderItem", entityId: bowlLine.id, action: "VOID" } });
    expect(JSON.parse(audit.after ?? "{}")).toMatchObject({ removedFromBill: true, reason: "kitchen out of rice", approvedById: manager.userId, wasted: false });
    expect(JSON.parse(audit.before ?? "{}")).toMatchObject({ name: bowlLine.name, qty: "2", kots: [kot.number] });

    // A retry finds nothing to remove, and settling the rest consumes nothing for the removed bowls.
    await expect(removeVoidedItem(manager, bowlLine.id, { reason: "kitchen out of rice", wasted: false })).rejects.toBeInstanceOf(NotFoundError);
    await payInFull(o.id);
    expect((await orderOf(o.id)).status).toBe("PAID");
    expect(await ledger({ sourceId: o.id })).toBe(0);
    expect(await riceOnHand()).toBe(before);
  });

  it("food already made is written off once as waste, never also consumed by the sale", async () => {
    const { o, kot, bowlLine } = await sentOrder();
    await updateKOTStatus(kitchen, kot.id, "ACCEPTED");
    await updateKOTStatus(kitchen, kot.id, "PREPARING");
    await updateKOTStatus(kitchen, kot.id, "CANCELLED");
    const before = await riceOnHand();

    const r = await removeVoidedItem(manager, bowlLine.id, { reason: "dropped on the floor", wasted: true });
    expect(r.wastageId).not.toBeNull();
    const doc = await prisma.wastage.findUniqueOrThrow({ where: { id: r.wastageId! }, include: { lines: true } });
    expect(doc.status).toBe("POSTED");
    expect(doc.lines.map((l) => [l.materialId, num(l.qty)])).toEqual([[rice, 0.4]]); // 2 bowls x 200 g
    expect(doc.notes).toMatch(/Kitchen void: 2 x .*dropped on the floor/);
    expect(await riceOnHand()).toBeCloseTo(before - 0.4, 6);

    await expect(removeVoidedItem(manager, bowlLine.id, { reason: "dropped on the floor", wasted: true })).rejects.toBeInstanceOf(NotFoundError);
    expect(await prisma.wastage.count({ where: { organizationId: orgId, notes: { contains: o.id.slice(-6).toUpperCase() } } })).toBe(1);

    await payInFull(o.id);
    expect(await ledger({ sourceId: o.id, txnType: "SALE_CONSUMPTION" })).toBe(0); // the bowls left stock once, as waste
    expect(await riceOnHand()).toBeCloseTo(before - 0.4, 6);
  });

  it("refuses a line the kitchen did not void, and a settled order", async () => {
    const live = await sentOrder();
    await expect(removeVoidedItem(manager, live.bowlLine.id, { reason: "changed mind", wasted: false })).rejects.toThrow(/Only an item the kitchen has voided/);

    const paid = await sentOrder();
    await payInFull(paid.o.id);
    await updateKOTStatus(kitchen, paid.kot.id, "CANCELLED"); // still allowed on the KDS: the food is not made
    await expect(removeVoidedItem(manager, paid.bowlLine.id, { reason: "not made", wasted: false })).rejects.toThrow(/PAID: its bill can no longer change\. Refund/);
    expect((await orderOf(paid.o.id)).items).toHaveLength(2);
  });

  it("waste that would take stock below zero refuses the whole removal, without effect", async () => {
    const milk = (await prisma.material.create({ data: { organizationId: orgId, sku: `milk-${RUN}`, name: `Milk ${RUN}`, baseUnitId: kg } })).id; // never stocked
    const kheer = (await createMenuItem(sys, { name: `Kheer ${RUN}`, price: 80, taxPct: 5 })).id;
    const r = await prisma.recipe.create({ data: { organizationId: orgId, name: `Kheer R ${RUN}`, outputType: "MENU_ITEM", menuItemId: kheer } });
    const v = await prisma.recipeVersion.create({ data: { organizationId: orgId, recipeId: r.id, version: 1, status: "APPROVED", yieldQty: 1 } });
    await prisma.recipeLine.create({ data: { organizationId: orgId, recipeVersionId: v.id, componentType: "MATERIAL", materialId: milk, qty: 150, unitId: g } });
    const o = await placeOrder(sys, { outletId: A, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: kheer, qty: 1 }, { menuItemId: dal, qty: 1 }] });
    const kot = await prisma.kot.findFirstOrThrow({ where: { orderId: o.id } });
    await updateKOTStatus(kitchen, kot.id, "CANCELLED");
    const kheerLine = o.items.find((i) => i.menuItemId === kheer)!;
    await expect(removeVoidedItem(manager, kheerLine.id, { reason: "spilled", wasted: true })).rejects.toThrow(/only 0 on hand/);
    expect((await orderOf(o.id)).items).toHaveLength(2);
    expect(await prisma.wastage.count({ where: { organizationId: orgId, notes: { contains: o.id.slice(-6).toUpperCase() } } })).toBe(0);
    // Removing it as "not made" still works; the loss can be recorded once stock is corrected.
    await removeVoidedItem(manager, kheerLine.id, { reason: "spilled", wasted: false });
    expect((await orderOf(o.id)).items).toHaveLength(1);
  });

  it("never takes the total below what was already paid: refund first", async () => {
    const { o, kot, bowlLine } = await sentOrder();
    const p = await createPayment(sys, o.id, { method: "CASH", amount: 300 });
    await verifyPayment(sys, p.id);
    await updateKOTStatus(kitchen, kot.id, "CANCELLED");
    await expect(removeVoidedItem(manager, bowlLine.id, { reason: "not made", wasted: false })).rejects.toThrow(/below the 300.* already paid; refund first/);
    expect((await orderOf(o.id)).items).toHaveLength(2); // refused without effect
    expect(await prisma.auditLog.count({ where: { entityType: "OrderItem", entityId: bowlLine.id } })).toBe(0);

    await refundPayment(sys, p.id, { reason: "Guest refund (test)", amount: 300 });
    await removeVoidedItem(manager, bowlLine.id, { reason: "not made", wasted: false });
    expect(num((await orderOf(o.id)).total)).toBe(105);
    await payInFull(o.id);
    expect((await orderOf(o.id)).status).toBe("PAID");
  });
});
