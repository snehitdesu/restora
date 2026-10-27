/**
 * Staff discount limits (production hardening, Batch 1.3): off by default (behaviour unchanged); once the Owner
 * enforces them, a bill's staff discount — order + line discounts, measured together — may not end above the person's
 * limit, through the order discount, a line discount, a quantity cut or a removed line. Only the Owner changes them.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError } from "@/server/db/scope";
import { createOrder, addOrderItem, applyDiscount, updateOrderItem, removeOrderItem } from "@/server/services/orders";
import { getDiscountPolicy, updateDiscountPolicy, discountLimitPct, PROPOSED_DISCOUNT_LIMITS } from "@/server/services/orderDiscountPolicy";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string;
let owner: AccessContext, manager: AccessContext, cashier: AccessContext, captain: AccessContext;
const member = (role: string, orgWide = false): AccessContext => ({
  userId: `${role.toLowerCase()}-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: [role],
  outletRoles: orgWide ? {} : { [outletId]: [role] }, orgRoles: orgWide ? [role] : [], isOrgWide: orgWide, isSuperAdmin: false,
});

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Discount policy ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DP${RUN}`, name: "DP" } })).id;
  owner = member("OWNER", true);
  manager = member("MANAGER");
  cashier = member("CASHIER");
  captain = member("CAPTAIN");
});
afterAll(async () => { await prisma.$disconnect(); });

/** A ₹1,000 bill of two lines (₹600 + ₹400), not sent to the kitchen. */
async function bill() {
  const o = await createOrder(owner, { outletId });
  await addOrderItem(owner, o.id, { name: "Thali", qty: 2, unitPrice: 300 });
  await addOrderItem(owner, o.id, { name: "Lassi", qty: 4, unitPrice: 100 });
  const items = await prisma.orderItem.findMany({ where: { orderId: o.id }, orderBy: { createdAt: "asc" } });
  return { id: o.id, thali: items[0].id, lassi: items[1].id };
}

describe("discount policy, not enforced (the default)", () => {
  it("leaves behaviour as before: a cashier may discount up to the bill", async () => {
    expect(await getDiscountPolicy(cashier, { outletId })).toMatchObject({ enforced: false, ...PROPOSED_DISCOUNT_LIMITS, myLimitPct: null });
    const b = await bill();
    expect(Number((await applyDiscount(cashier, b.id, 500)).discount)).toBe(500);
  });
});

describe("changing the policy", () => {
  it("is the Owner's alone, validated and audited", async () => {
    const enforce = { enforced: true, cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100 };
    await expect(updateDiscountPolicy(manager, enforce)).rejects.toThrow(ForbiddenError);
    await expect(updateDiscountPolicy(cashier, enforce)).rejects.toThrow(ForbiddenError);
    await expect(updateDiscountPolicy(owner, { ...enforce, cashierMaxPct: 30 })).rejects.toThrow(ZodError); // cashier above manager
    await expect(updateDiscountPolicy(owner, { ...enforce, managerMaxPct: 120 })).rejects.toThrow(ZodError);
    await expect(updateDiscountPolicy(owner, { ...enforce, extra: 1 } as never)).rejects.toThrow(ZodError);
    expect(await updateDiscountPolicy(owner, enforce)).toMatchObject(enforce);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityType: "DiscountPolicy" } });
    expect(JSON.parse(audit.after as string)).toMatchObject(enforce);
    expect(await getDiscountPolicy(cashier, { outletId })).toMatchObject({ enforced: true, myLimitPct: 5 });
    await expect(getDiscountPolicy(captain, { outletId })).rejects.toThrow(ForbiddenError);
  });
});

describe("discount policy, enforced (5 / 20 / 100)", () => {
  it("each role's limit, the highest one held at the outlet, owners unlimited", () => {
    const policy = { cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100 };
    expect(discountLimitPct(cashier, outletId, policy)).toBe(5);
    expect(discountLimitPct(manager, outletId, policy)).toBe(20);
    expect(discountLimitPct({ ...cashier, roles: ["CASHIER", "MANAGER"], outletRoles: { [outletId]: ["CASHIER", "MANAGER"] } }, outletId, policy)).toBe(20);
    expect(discountLimitPct(member("ADMIN", true), outletId, policy)).toBeNull();
    expect(discountLimitPct(member("ADMIN", true), outletId, { ...policy, adminMaxPct: 50 })).toBe(50);
    expect(discountLimitPct(owner, outletId, policy)).toBeNull();
    // A manager's role at another outlet does not lift the cashier's limit here.
    expect(discountLimitPct({ ...cashier, roles: ["CASHIER", "MANAGER"], outletIds: [outletId, "elsewhere"], outletRoles: { [outletId]: ["CASHIER"], elsewhere: ["MANAGER"] } }, outletId, policy)).toBe(5);
  });

  it("a cashier: 5% exactly is accepted, a paisa more is refused and nothing changes", async () => {
    const b = await bill();
    await applyDiscount(cashier, b.id, 50);
    await expect(applyDiscount(cashier, b.id, 50.01)).rejects.toThrow(/above your limit of 5%/);
    expect(Number((await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).discount)).toBe(50);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "Order", entityId: b.id }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(audit.after as string)).toMatchObject({ discount: "50.00", policy: { discountPct: "5", limitPct: 5 } });
  });

  it("order and line discounts count together: no stepping past the limit", async () => {
    const b = await bill();
    await applyDiscount(cashier, b.id, 30); // 3%
    await expect(updateOrderItem(cashier, b.lassi, { discount: 30 })).rejects.toThrow(ForbiddenError); // 6% in all
    await updateOrderItem(cashier, b.lassi, { discount: 20 }); // 5% in all
    await expect(applyDiscount(cashier, b.id, 31)).rejects.toThrow(ForbiddenError);
  });

  it("a cut quantity or a removed line cannot raise a cashier's discount past the limit", async () => {
    const b = await bill();
    await applyDiscount(cashier, b.id, 50); // 5% of 1000
    await expect(updateOrderItem(cashier, b.lassi, { qty: 1 })).rejects.toThrow(ForbiddenError); // 50 / 700
    await expect(removeOrderItem(cashier, b.lassi)).rejects.toThrow(ForbiddenError); // 50 / 600
    expect(await prisma.orderItem.count({ where: { orderId: b.id } })).toBe(2);
    await removeOrderItem(manager, b.lassi); // 8.33%: within the manager's 20%
  });

  it("a larger discount is applied by a manager, and stays when a cashier works on the bill", async () => {
    const b = await bill();
    await expect(applyDiscount(cashier, b.id, 150)).rejects.toThrow(ForbiddenError);
    await applyDiscount(manager, b.id, 150); // 15%
    await addOrderItem(cashier, b.id, { name: "Water", qty: 1, unitPrice: 20 }); // goes down: fine
    await updateOrderItem(cashier, b.lassi, { notes: "less sugar" }); // unchanged: fine
    await applyDiscount(cashier, b.id, 100); // lowering it: fine
    await expect(applyDiscount(cashier, b.id, 150)).rejects.toThrow(ForbiddenError); // raising it again: not the cashier's call
    await expect(applyDiscount(manager, b.id, 300)).rejects.toThrow(/above your limit of 20%/);
    await applyDiscount(owner, b.id, 1020); // the whole bill
  });
});
