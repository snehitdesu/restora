/**
 * Production hardening, payments (docs/production-hardening/progress.md, Phase B).
 *
 * The races and abuse cases the payment suites did not cover yet, each closed by the stored-state check
 * financialIntegrity.findFinancialViolations, which is also exercised here against the states it must accept
 * (a part refunded before settlement, a refunded share on a paid split bill, a manual sale) and the ones it must
 * catch (rows written behind the services' back).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError, ValidationError } from "@/server/db/scope";
import { createOrder, addOrderItem, applyDiscount, updateOrderItem, listOrders } from "@/server/services/orders";
import { createPayment, verifyPayment, refundPayment, getNextShare } from "@/server/services/payment";
import { findFinancialViolations } from "@/server/services/financialIntegrity";
import { D } from "@/domain/money";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, ctx: AccessContext, cashier: AccessContext, kitchen: AccessContext, manager: AccessContext;

const role = (id: string, r: string): AccessContext => ({ userId: `${id}-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: [r], outletRoles: { [outletId]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `PayHard Org ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PHD${RUN}`, name: "PH" } })).id;
  ctx = systemContext(orgId, [outletId]);
  cashier = role("cash", "CASHIER");
  kitchen = role("kit", "KITCHEN");
  manager = role("mgr", "MANAGER");
});

afterAll(async () => { await prisma.$disconnect(); });

/** An OPEN order of `qty` x ₹`price` (no tax), and its line. */
async function order(price = 100, qty = 1) {
  const o = await createOrder(ctx, { outletId });
  await addOrderItem(ctx, o.id, { name: "Thali", qty, unitPrice: price });
  const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId: o.id } });
  return { id: o.id, itemId: item.id };
}

async function paid(orderId: string, amount: number, method: "CASH" | "UPI" | "CARD" = "CASH") {
  const p = await createPayment(ctx, orderId, { method, amount });
  await verifyPayment(ctx, p.id);
  return p;
}

const collected = async (orderId: string) => {
  const rows = await prisma.payment.findMany({ where: { orderId, status: { in: ["SUCCESS", "PARTIAL"] } }, select: { amount: true } });
  return rows.reduce((a, p) => a.plus(D(p.amount)), D(0));
};
const totalOf = async (orderId: string) => D((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).total);
const clean = async (orderIds: string[]) => expect(await findFinancialViolations(prisma, { organizationId: orgId, orderIds })).toEqual([]);

describe("PH1. refunds racing each other", () => {
  it("two refunds that each fit but together exceed the payment: one is applied, the other refused, one credit note", async () => {
    const o = await order();
    const p = await paid(o.id, 100);
    const results = await Promise.allSettled([refundPayment(manager, p.id, { amount: 60, reason: "Refund a" }), refundPayment(manager, p.id, { amount: 60, reason: "Refund b" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(ValidationError);
    const refunds = await prisma.refund.findMany({ where: { paymentId: p.id } });
    expect(refunds.map((r) => Number(r.amount))).toEqual([60]);
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id, kind: "CREDIT_NOTE" } })).toBe(1);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("PARTIAL");
    await clean([o.id]);
  });

  it("the same refund sent three times at once (one Idempotency-Key): one refund row, the replays return it", async () => {
    const o = await order();
    const p = await paid(o.id, 100);
    const key = `rf-same-${RUN}`;
    const results = await Promise.all([1, 2, 3].map(() => refundPayment(manager, p.id, { reason: "Guest refund (test)", amount: 25, idempotencyKey: key })));
    expect(new Set(results.map((r) => r.refund.id)).size).toBe(1);
    expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    expect(await prisma.refund.count({ where: { paymentId: p.id } })).toBe(1);
    await clean([o.id]);
  });

  it("a refund key reused on another payment, or for another amount, is refused without effect", async () => {
    const a = await order();
    const b = await order();
    const pa = await paid(a.id, 100);
    const pb = await paid(b.id, 100);
    const key = `rf-reuse-${RUN}`;
    await refundPayment(manager, pa.id, { reason: "Guest refund (test)", amount: 10, idempotencyKey: key });
    await expect(refundPayment(manager, pb.id, { reason: "Guest refund (test)", amount: 10, idempotencyKey: key })).rejects.toThrow(/already used for a different refund/);
    await expect(refundPayment(manager, pa.id, { reason: "Guest refund (test)", amount: 11, idempotencyKey: key })).rejects.toThrow(/already used for a different refund/);
    expect(await prisma.refund.count({ where: { paymentId: pb.id } })).toBe(0);
    await clean([a.id, b.id]);
  });
});

describe("PH2. the bill repriced while a payment is confirmed", () => {
  it("a discount racing the confirmation of a full payment: never both (collected stays within the total)", async () => {
    for (let round = 0; round < 4; round++) {
      const o = await order();
      const p = await createPayment(ctx, o.id, { method: "UPI", amount: 100 });
      const [disc, ver] = await Promise.allSettled([applyDiscount(ctx, o.id, 20), verifyPayment(ctx, p.id)]);
      // Exactly one side wins: the discount (the ₹100 payment no longer fits) or the payment (the discount is refused).
      expect([disc.status, ver.status].filter((s) => s === "fulfilled")).toHaveLength(1);
      expect((await collected(o.id)).lte(await totalOf(o.id))).toBe(true);
      await clean([o.id]);
    }
  });

  it("a quantity cut racing the confirmation of a payment for the whole bill: never both", async () => {
    for (let round = 0; round < 4; round++) {
      const o = await order(50, 2);
      const p = await createPayment(ctx, o.id, { method: "CARD", amount: 100 });
      await Promise.allSettled([updateOrderItem(ctx, o.itemId, { qty: 1 }), verifyPayment(ctx, p.id)]);
      expect((await collected(o.id)).lte(await totalOf(o.id))).toBe(true);
      await clean([o.id]);
    }
  });

  it("a discount below what was already collected is refused; the bill keeps its total", async () => {
    const o = await order();
    await paid(o.id, 90);
    await expect(applyDiscount(ctx, o.id, 20)).rejects.toThrow(/below the 90.* already paid/);
    expect(Number(await totalOf(o.id))).toBe(100);
    await applyDiscount(ctx, o.id, 10); // exactly what is still due: allowed, and the bill is then fully covered
    expect(Number(await totalOf(o.id))).toBe(90);
    await clean([o.id]);
  });
});

describe("PH3. who may move money", () => {
  it("the kitchen cannot take or confirm a payment; a cashier cannot refund; a manager can", async () => {
    const o = await order();
    await expect(createPayment(kitchen, o.id, { method: "CASH", amount: 100 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getNextShare(kitchen, o.id, { count: 2 })).rejects.toBeInstanceOf(ForbiddenError);
    const p = await createPayment(cashier, o.id, { method: "CASH", amount: 100 });
    await expect(verifyPayment(kitchen, p.id)).rejects.toBeInstanceOf(ForbiddenError);
    await verifyPayment(cashier, p.id);
    await expect(refundPayment(cashier, p.id, { reason: "Guest refund (test)", amount: 10 })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await prisma.refund.count({ where: { paymentId: p.id } })).toBe(0);
    await refundPayment(manager, p.id, { reason: "Guest refund (test)", amount: 10 });
    await clean([o.id]);
  });

  it("another restaurant's staff cannot see, pay or refund the order (not found, never forbidden)", async () => {
    const otherOrg = (await prisma.organization.create({ data: { name: `PayHard Other ${RUN}` } })).id;
    const otherOutlet = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `PHX${RUN}`, name: "PX" } })).id;
    const outsider = systemContext(otherOrg, [otherOutlet]);
    const o = await order();
    const p = await paid(o.id, 40);
    await expect(createPayment(outsider, o.id, { method: "CASH", amount: 10 })).rejects.toThrow(/Order not found/);
    await expect(verifyPayment(outsider, p.id)).rejects.toThrow(/Payment not found/);
    await expect(refundPayment(outsider, p.id, { reason: "Guest refund (test)", amount: 10 })).rejects.toThrow(/Payment not found/);
    expect(await prisma.refund.count({ where: { paymentId: p.id } })).toBe(0);
  });
});

describe("PH4. the stored-state check (financialIntegrity)", () => {
  it("accepts a part refunded before settlement and paid again, and a refunded share on a paid split bill", async () => {
    // A ₹40 part refunded in full frees its share: ₹40 + ₹60 then settle the ₹100 bill (₹140 of payment rows, ₹100 held).
    const a = await order();
    const part = await paid(a.id, 40);
    await refundPayment(manager, part.id, { reason: "Guest refund (test)", amount: 40 });
    await paid(a.id, 40, "CARD");
    await paid(a.id, 60, "UPI");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("PAID");
    // A bill paid in two parts, one of them refunded afterwards: the order stays PAID by the other.
    const b = await order();
    const first = await paid(b.id, 50);
    await paid(b.id, 50, "UPI");
    await refundPayment(manager, first.id, { reason: "Guest refund (test)", amount: 50 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: b.id } })).status).toBe("PAID");
    await clean([a.id, b.id]);
  });

  it("catches money written behind the services' back", async () => {
    const o = await order();
    const p = await paid(o.id, 100);
    // An extra SUCCESS row (as a broken import or a hand edit would leave it) and a refund beyond its payment.
    const extra = await prisma.payment.create({ data: { organizationId: orgId, outletId, orderId: o.id, method: "CASH", status: "SUCCESS", amount: 5 } });
    await prisma.refund.create({ data: { organizationId: orgId, outletId, paymentId: p.id, amount: 150 } });
    const kinds = (await findFinancialViolations(prisma, { organizationId: orgId, orderIds: [o.id] })).map((v) => `${v.kind}${v.paymentId === extra.id ? ":extra" : ""}`).sort();
    expect(kinds).toEqual(["overpaid", "refund_exceeds", "refund_status"]);
  });

  it("a cancelled order still holding money, or a paid order nobody paid, is reported", async () => {
    const c = await order();
    await paid(c.id, 30);
    await prisma.order.update({ where: { id: c.id }, data: { status: "CANCELLED" } });
    const n = await order();
    await prisma.order.update({ where: { id: n.id }, data: { status: "PAID" } });
    const found = await findFinancialViolations(prisma, { organizationId: orgId, orderIds: [c.id, n.id] });
    expect(found.filter((v) => v.orderId === c.id).map((v) => v.kind)).toEqual(["closed_holding"]);
    expect(found.filter((v) => v.orderId === n.id).map((v) => v.kind).sort()).toEqual(["invoice_missing", "paid_not_covered"]);
  });
});

describe("PH5. the order list says what is collected", () => {
  it("paid = SUCCESS + PARTIAL at full amount, added exactly; pending, failed and refunded money is not counted", async () => {
    const o = await order(100);
    for (let i = 0; i < 2; i++) await paid(o.id, 33.33);
    const third = await paid(o.id, 10);
    await refundPayment(manager, third.id, { reason: "Guest refund (test)", amount: 10 }); // REFUNDED: holds nothing
    await createPayment(ctx, o.id, { method: "UPI", amount: 20 }); // PENDING: holds nothing yet
    const partial = await paid(o.id, 5);
    await refundPayment(manager, partial.id, { reason: "Guest refund (test)", amount: 2 }); // PARTIAL: counted at full amount (the balance rule)
    const { items } = await listOrders(prisma, ctx, { outletId, active: true, take: 200 });
    const row = items.find((r) => r.id === o.id)!;
    expect(row.paid).toBe("71.66");
    expect("payments" in row).toBe(false); // the figure, not the payment rows
    await clean([o.id]);
  });
});
