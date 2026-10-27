/**
 * Staff discount limits (production hardening, Batch 1.3; enabled 2026-10-27 at the approved 5 / 20 / 100 %): a bill's
 * staff discount — order + line discounts, measured together — may not end above the person's limit, through the order
 * discount, a line discount, a quantity cut, a removed or kitchen-voided line, or a split. Owners are not limited. Only
 * the Owner changes the limits; they are stored, so they hold across a restart. Existing bills are left as they are.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ZodError } from "zod";
import { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError, ValidationError } from "@/server/db/scope";
import { createOrder, addOrderItem, applyDiscount, updateOrderItem, removeOrderItem, removeVoidedItem, placeOrder } from "@/server/services/orders";
import { splitOrder } from "@/server/services/orderOps";
import { updateKOTStatus } from "@/server/services/kot";
import { createMenuItem } from "@/server/services/menu";
import { getDiscountPolicy, updateDiscountPolicy, discountLimitPct, staffDiscountTx, APPROVED_DISCOUNT_LIMITS } from "@/server/services/orderDiscountPolicy";

const RUN = Date.now().toString(36);
let seq = 0;

type Org = { orgId: string; outletId: string; owner: AccessContext; admin: AccessContext; manager: AccessContext; cashier: AccessContext; captain: AccessContext; kitchen: AccessContext };

/** A fresh organization (so each group starts with no saved policy) and one person per role at its outlet. */
async function makeOrg(label: string): Promise<Org> {
  const n = `${RUN}${++seq}`;
  const orgId = (await prisma.organization.create({ data: { name: `Discount ${label} ${n}` } })).id;
  const outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DP${n}`, name: "DP" } })).id;
  const member = (role: string, orgWide = false): AccessContext => ({
    userId: `${role.toLowerCase()}-${n}`, organizationId: orgId, outletIds: [outletId], roles: [role],
    outletRoles: orgWide ? {} : { [outletId]: [role] }, orgRoles: orgWide ? [role] : [], isOrgWide: orgWide, isSuperAdmin: false,
  });
  return { orgId, outletId, owner: member("OWNER", true), admin: member("ADMIN", true), manager: member("MANAGER"), cashier: member("CASHIER"), captain: member("CAPTAIN"), kitchen: member("KITCHEN") };
}

/** A ₹1,000 bill of two lines (₹600 + ₹400), not sent to the kitchen. */
async function bill(o: Org) {
  const order = await createOrder(o.owner, { outletId: o.outletId });
  await addOrderItem(o.owner, order.id, { name: "Thali", qty: 2, unitPrice: 300 });
  await addOrderItem(o.owner, order.id, { name: "Lassi", qty: 4, unitPrice: 100 });
  const items = await prisma.orderItem.findMany({ where: { orderId: order.id }, orderBy: { createdAt: "asc" } });
  return { id: order.id, thali: items[0].id, lassi: items[1].id };
}
const discountOf = async (orderId: string) => Number((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).discount);
const percentOf = (orderId: string) => prisma.$transaction((tx) => staffDiscountTx(tx, orderId)).then((r) => r.percent.toDecimalPlaces(2).toNumber());
const ENFORCED = { enforced: true, ...APPROVED_DISCOUNT_LIMITS };

afterAll(async () => { await prisma.$disconnect(); });

describe("enabled by default at the approved limits", () => {
  let o: Org;
  beforeAll(async () => { o = await makeOrg("default"); });

  it("an organization with no saved policy is enforced at cashier 5%, manager 20%, admin 100%, owner unlimited", async () => {
    expect(APPROVED_DISCOUNT_LIMITS).toEqual({ cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100 });
    expect(await prisma.discountPolicy.count({ where: { organizationId: o.orgId } })).toBe(0);
    expect(await getDiscountPolicy(o.cashier, { outletId: o.outletId })).toMatchObject({ ...ENFORCED, myLimitPct: 5, updatedAt: null });
    expect(await getDiscountPolicy(o.manager, { outletId: o.outletId })).toMatchObject({ myLimitPct: 20 });
    expect(await getDiscountPolicy(o.admin, { outletId: o.outletId })).toMatchObject({ myLimitPct: null });
    expect(await getDiscountPolicy(o.owner, { outletId: o.outletId })).toMatchObject({ myLimitPct: null });
    const b = await bill(o);
    await expect(applyDiscount(o.cashier, b.id, 50.01)).rejects.toThrow(/above your limit of 5%/);
    await applyDiscount(o.cashier, b.id, 50);
  });

  it("a captain or the kitchen cannot discount at all; nor read the policy", async () => {
    const b = await bill(o);
    await expect(applyDiscount(o.captain, b.id, 1)).rejects.toThrow(ForbiddenError);
    await expect(updateOrderItem(o.captain, b.lassi, { discount: 1 })).rejects.toThrow(ForbiddenError);
    await expect(applyDiscount(o.kitchen, b.id, 1)).rejects.toThrow(ForbiddenError);
    await expect(getDiscountPolicy(o.captain, { outletId: o.outletId })).rejects.toThrow(ForbiddenError);
    expect(await discountOf(b.id)).toBe(0);
  });
});

describe("boundaries for each role (₹1,000 bill)", () => {
  let o: Org;
  beforeAll(async () => { o = await makeOrg("bounds"); });

  it("cashier: 5% exactly is accepted, a paisa more is refused and nothing changes; the audit row records the limit", async () => {
    const b = await bill(o);
    await applyDiscount(o.cashier, b.id, 50);
    await expect(applyDiscount(o.cashier, b.id, 50.01)).rejects.toThrow(/above your limit of 5%/);
    expect(await discountOf(b.id)).toBe(50);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "Order", entityId: b.id }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(audit.after as string)).toMatchObject({ discount: "50.00", policy: { discountPct: "5", limitPct: 5 } });
  });

  it("manager: 20% exactly is accepted, a paisa more is refused", async () => {
    const b = await bill(o);
    await expect(applyDiscount(o.manager, b.id, 200.01)).rejects.toThrow(/above your limit of 20%/);
    await applyDiscount(o.manager, b.id, 200);
    expect(await discountOf(b.id)).toBe(200);
    // and as a line discount: ₹80 on the ₹400 lassi line on top of ₹120 order discount = 20%
    const c = await bill(o);
    await applyDiscount(o.manager, c.id, 120);
    await expect(updateOrderItem(o.manager, c.lassi, { discount: 80.01 })).rejects.toThrow(ForbiddenError);
    await updateOrderItem(o.manager, c.lassi, { discount: 80 });
  });

  it("owner: up to the whole bill (100%); nobody can go beyond the bill", async () => {
    const b = await bill(o);
    await applyDiscount(o.owner, b.id, 1000);
    expect(await percentOf(b.id)).toBe(100);
    const c = await bill(o);
    await expect(updateOrderItem(o.owner, c.lassi, { discount: 400.01 })).rejects.toThrow(ValidationError);
    await expect(applyDiscount(o.owner, c.id, -1)).rejects.toThrow();
  });

  it("role resolution: the highest limit held at this outlet; a role elsewhere does not count", () => {
    const policy = APPROVED_DISCOUNT_LIMITS;
    expect(discountLimitPct(o.cashier, o.outletId, policy)).toBe(5);
    expect(discountLimitPct(o.manager, o.outletId, policy)).toBe(20);
    expect(discountLimitPct({ ...o.cashier, roles: ["CASHIER", "MANAGER"], outletRoles: { [o.outletId]: ["CASHIER", "MANAGER"] } }, o.outletId, policy)).toBe(20);
    expect(discountLimitPct(o.admin, o.outletId, policy)).toBeNull();
    expect(discountLimitPct(o.admin, o.outletId, { ...policy, adminMaxPct: 50 })).toBe(50);
    expect(discountLimitPct(o.owner, o.outletId, { ...policy, adminMaxPct: 50 })).toBeNull();
    expect(discountLimitPct({ ...o.cashier, roles: ["CASHIER", "MANAGER"], outletIds: [o.outletId, "elsewhere"], outletRoles: { [o.outletId]: ["CASHIER"], elsewhere: ["MANAGER"] } }, o.outletId, policy)).toBe(5);
  });
});

describe("no way around the limit", () => {
  let o: Org;
  beforeAll(async () => { o = await makeOrg("bypass"); });

  it("stacking: order and line discounts, and several line discounts, count together", async () => {
    const b = await bill(o);
    await applyDiscount(o.cashier, b.id, 30); // 3%
    await expect(updateOrderItem(o.cashier, b.lassi, { discount: 30 })).rejects.toThrow(ForbiddenError); // 6% in all
    await updateOrderItem(o.cashier, b.lassi, { discount: 10 }); // 4%
    await expect(updateOrderItem(o.cashier, b.thali, { discount: 10.01 })).rejects.toThrow(ForbiddenError);
    await updateOrderItem(o.cashier, b.thali, { discount: 10 }); // 5%
    await expect(applyDiscount(o.cashier, b.id, 30.01)).rejects.toThrow(ForbiddenError);
    expect(await percentOf(b.id)).toBe(5);
  });

  it("a cut quantity or a removed line cannot raise a cashier's discount past the limit", async () => {
    const b = await bill(o);
    await applyDiscount(o.cashier, b.id, 50); // 5% of 1000
    await expect(updateOrderItem(o.cashier, b.lassi, { qty: 1 })).rejects.toThrow(ForbiddenError); // 50 / 700
    await expect(removeOrderItem(o.cashier, b.lassi)).rejects.toThrow(ForbiddenError); // 50 / 600
    expect(await prisma.orderItem.count({ where: { orderId: b.id } })).toBe(2);
    await removeOrderItem(o.manager, b.lassi); // 8.33%: within the manager's 20%
  });

  it("a manager cannot raise a bill past 20% by taking a kitchen-voided line off it", async () => {
    const dish = (await createMenuItem(o.owner, { name: `Dish ${RUN}`, price: 100, taxPct: 0 })).id;
    const side = (await createMenuItem(o.owner, { name: `Side ${RUN}`, price: 100, taxPct: 0 })).id;
    const placed = await placeOrder(o.owner, { outletId: o.outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dish, qty: 8 }, { menuItemId: side, qty: 2 }] }); // ₹1,000
    await applyDiscount(o.manager, placed.id, 180); // 18%
    const sideLine = placed.items.find((i) => i.menuItemId === side)!;
    for (const k of await prisma.kot.findMany({ where: { orderId: placed.id } })) await updateKOTStatus(o.owner, k.id, "CANCELLED");
    await expect(removeVoidedItem(o.manager, sideLine.id, { reason: "kitchen out of it", wasted: false })).rejects.toThrow(/above your limit of 20%/); // 180 / 800 = 22.5%
    expect(await prisma.orderItem.count({ where: { orderId: placed.id } })).toBe(2);
    await removeVoidedItem(o.owner, sideLine.id, { reason: "kitchen out of it", wasted: false });
  });

  it("split billing: a cashier cannot gather discounts on one bill and top up the other", async () => {
    const b = await bill(o);
    await updateOrderItem(o.cashier, b.lassi, { discount: 50 }); // 5% of the bill, all on the lassi line
    // Moving the lassi alone would leave it a 12.5% bill (50 / 400) and the thali bill at 0%, free for another 5%.
    const orders = await prisma.order.count({ where: { organizationId: o.orgId } });
    await expect(splitOrder(o.cashier, b.id, { lines: [{ orderItemId: b.lassi }] })).rejects.toThrow(/This split leaves one bill with a 12.5% discount/);
    expect(await prisma.orderItem.count({ where: { orderId: b.id } })).toBe(2);
    expect(await prisma.order.count({ where: { organizationId: o.orgId } })).toBe(orders); // nothing was split
    // A manager may (12.5% is within 20%); the cashier's top-up on the other bill is then still capped at 5% of it.
    const split = await splitOrder(o.manager, b.id, { lines: [{ orderItemId: b.lassi }] });
    expect(await percentOf(split.order.id)).toBe(12.5);
    expect(await percentOf(b.id)).toBe(0);
  });

  it("split billing: an order discount is shared by value, so a split within the limit goes through for a cashier", async () => {
    const b = await bill(o);
    await applyDiscount(o.cashier, b.id, 50); // 5%
    const split = await splitOrder(o.cashier, b.id, { lines: [{ orderItemId: b.lassi }] });
    expect(await percentOf(split.order.id)).toBe(5);
    expect(await percentOf(b.id)).toBe(5);
    await expect(applyDiscount(o.cashier, split.order.id, 20.01)).rejects.toThrow(ForbiddenError); // 400 bill: 5% = 20
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "Order", entityId: b.id, action: "UPDATE" }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(audit.after as string)).toMatchObject({ splitTo: split.order.id, policy: { limitPct: 5 } });
  });

  it("split billing: a manager's 15% stays on both bills when a cashier splits it, but cannot be concentrated", async () => {
    const b = await bill(o);
    await applyDiscount(o.manager, b.id, 150); // 15%: above the cashier's 5%
    const split = await splitOrder(o.cashier, b.id, { lines: [{ orderItemId: b.lassi }] }); // shared by value: 15% each
    expect(await percentOf(split.order.id)).toBe(15);
    const c = await bill(o);
    await updateOrderItem(o.manager, c.lassi, { discount: 150 }); // 15% of the bill, 37.5% of the lassi line
    await expect(splitOrder(o.cashier, c.id, { lines: [{ orderItemId: c.lassi }] })).rejects.toThrow(ForbiddenError);
    await expect(splitOrder(o.manager, c.id, { lines: [{ orderItemId: c.lassi }] })).rejects.toThrow(/above your limit of 20%/);
    await splitOrder(o.owner, c.id, { lines: [{ orderItemId: c.lassi }] });
  });

  it("an open item cannot carry a negative price (a discount without the discount permission)", async () => {
    const b = await bill(o);
    await expect(addOrderItem(o.captain, b.id, { name: "Adjustment", qty: 1, unitPrice: 0, modifiers: [{ name: "less", priceDelta: -100 }] })).rejects.toThrow(ValidationError);
    await expect(addOrderItem(o.cashier, b.id, { name: "Combo", qty: 1, unitPrice: 50, modifiers: [{ name: "off", priceDelta: -50.01 }] })).rejects.toThrow(/cannot be negative/);
    await addOrderItem(o.cashier, b.id, { name: "Combo", qty: 1, unitPrice: 50, modifiers: [{ name: "small", priceDelta: -20 }] }); // still worth ₹30
    expect(await percentOf(b.id)).toBe(0);
  });

  it("a manager's larger discount stays while a cashier works on the bill, but the cashier cannot raise it again", async () => {
    const b = await bill(o);
    await expect(applyDiscount(o.cashier, b.id, 150)).rejects.toThrow(ForbiddenError);
    await applyDiscount(o.manager, b.id, 150); // 15%
    await addOrderItem(o.cashier, b.id, { name: "Water", qty: 1, unitPrice: 20 }); // goes down: fine
    await updateOrderItem(o.cashier, b.lassi, { notes: "less sugar" }); // unchanged: fine
    await applyDiscount(o.cashier, b.id, 100); // lowering it: fine
    await expect(applyDiscount(o.cashier, b.id, 150)).rejects.toThrow(ForbiddenError);
    await expect(applyDiscount(o.manager, b.id, 300)).rejects.toThrow(/above your limit of 20%/);
    await applyDiscount(o.owner, b.id, 1020); // the whole bill
  });

  it("a line discount and an order discount sent at the same time cannot both pass against the old bill", async () => {
    const b = await bill(o);
    const results = await Promise.allSettled([applyDiscount(o.cashier, b.id, 30), updateOrderItem(o.cashier, b.lassi, { discount: 30 })]); // 3% + 3%
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await percentOf(b.id)).toBeLessThanOrEqual(5);
  });
});

describe("changing the limits", () => {
  let o: Org;
  beforeAll(async () => { o = await makeOrg("change"); });

  it("a cashier or a manager cannot change limits, their own included; an admin cannot either", async () => {
    for (const who of [o.cashier, o.manager, o.admin]) {
      await expect(updateDiscountPolicy(who, { ...ENFORCED, cashierMaxPct: 20, managerMaxPct: 100 })).rejects.toThrow(ForbiddenError);
      await expect(updateDiscountPolicy(who, { ...ENFORCED, enforced: false })).rejects.toThrow(ForbiddenError);
    }
    expect(await prisma.discountPolicy.count({ where: { organizationId: o.orgId } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { organizationId: o.orgId, entityType: "DiscountPolicy" } })).toBe(0);
  });

  it("is the Owner's alone, validated and audited", async () => {
    await expect(updateDiscountPolicy(o.owner, { ...ENFORCED, cashierMaxPct: 30 })).rejects.toThrow(ZodError); // cashier above manager
    await expect(updateDiscountPolicy(o.owner, { ...ENFORCED, managerMaxPct: 120 })).rejects.toThrow(ZodError);
    await expect(updateDiscountPolicy(o.owner, { ...ENFORCED, cashierMaxPct: -1 })).rejects.toThrow(ZodError);
    await expect(updateDiscountPolicy(o.owner, { ...ENFORCED, extra: 1 } as never)).rejects.toThrow(ZodError);
    expect(await updateDiscountPolicy(o.owner, ENFORCED)).toMatchObject(ENFORCED);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: o.orgId, entityType: "DiscountPolicy" } });
    expect(JSON.parse(audit.before as string)).toMatchObject(ENFORCED); // the defaults were already in force
    expect(JSON.parse(audit.after as string)).toMatchObject(ENFORCED);
  });

  it("saved limits persist across a restart (a new database client reads them back)", async () => {
    await updateDiscountPolicy(o.owner, { enforced: true, cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100 });
    const restarted = new PrismaClient();
    try {
      const row = await restarted.discountPolicy.findUniqueOrThrow({ where: { organizationId: o.orgId } });
      expect({ enforced: row.enforced, cashier: Number(row.cashierMaxPct), manager: Number(row.managerMaxPct), admin: Number(row.adminMaxPct) }).toEqual({ enforced: true, cashier: 5, manager: 20, admin: 100 });
      expect(await getDiscountPolicy(o.cashier, { outletId: o.outletId }, restarted)).toMatchObject({ ...ENFORCED, myLimitPct: 5 });
      expect(await getDiscountPolicy(o.manager, { outletId: o.outletId }, restarted)).toMatchObject({ myLimitPct: 20 });
    } finally {
      await restarted.$disconnect();
    }
  });

  it("enabling leaves existing bills and their discounts as they were", async () => {
    await updateDiscountPolicy(o.owner, { ...ENFORCED, enforced: false }); // as before 2026-10-27
    const open = await bill(o);
    await applyDiscount(o.cashier, open.id, 300); // 30%: allowed while off
    const settled = await bill(o);
    await applyDiscount(o.cashier, settled.id, 500);
    await prisma.order.update({ where: { id: settled.id }, data: { status: "PAID" } });
    const snapshot = await prisma.order.findMany({ where: { id: { in: [open.id, settled.id] } }, orderBy: { id: "asc" }, select: { id: true, status: true, discount: true, subtotal: true, tax: true, total: true } });

    await updateDiscountPolicy(o.owner, ENFORCED);
    expect(await prisma.order.findMany({ where: { id: { in: [open.id, settled.id] } }, orderBy: { id: "asc" }, select: { id: true, status: true, discount: true, subtotal: true, tax: true, total: true } })).toEqual(snapshot);
    // The 30% stays while the cashier works on the bill; the cashier may lower it, not raise it.
    await addOrderItem(o.cashier, open.id, { name: "Water", qty: 1, unitPrice: 20 });
    await expect(applyDiscount(o.cashier, open.id, 301)).rejects.toThrow(ForbiddenError);
    await applyDiscount(o.cashier, open.id, 250);
    expect(await discountOf(open.id)).toBe(250);
  });

  it("switched off by the Owner, a cashier may discount up to the bill again", async () => {
    await updateDiscountPolicy(o.owner, { ...ENFORCED, enforced: false });
    expect(await getDiscountPolicy(o.cashier, { outletId: o.outletId })).toMatchObject({ enforced: false, myLimitPct: null });
    const b = await bill(o);
    await applyDiscount(o.cashier, b.id, 500);
    expect(await discountOf(b.id)).toBe(500);
    await updateDiscountPolicy(o.owner, ENFORCED);
  });
});
