/**
 * Must-do (QA): the money paths together. One business day at one outlet with a discount with a reason, an item
 * removed after it was sent, a bill split in two, cash and card payments, a refund and a staff meal. Each path has its
 * own tests; this one checks that the bill, the payments, the day summary and the discount report tell the same story:
 *  - every settled bill is paid exactly (payments = total), and the payments total in the day summary is collected
 *    minus refunded;
 *  - the day summary's discounts and channel net amounts equal the settled bills' own discounts and subtotals;
 *  - the discount report puts the ordinary discount and the staff meal apart, with the right amounts and reasons;
 *  - a removed item leaves nothing behind on the bill;
 *  - the refund shows in the day summary and on its payment method.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createOrder, addOrderItem, submitOrder, cancelSentItem, applyDiscount } from "@/server/services/orders";
import { splitOrder } from "@/server/services/orderOps";
import { createPayment, refundPayment, verifyPayment } from "@/server/services/payment";
import { daySalesSummary } from "@/server/services/daySummary";
import { discountReport } from "@/server/services/discountReport";
import { makeEnv, type Env } from "./growthSupport";

let env: Env;
const n = (v: unknown) => Math.round(Number(v) * 100) / 100;
const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { items: true, payments: true } });
let key = 0;
const idem = () => `money-paths-${Date.now().toString(36)}-${++key}`;

async function sentOrder(lines: Array<{ name: string; qty: number; unitPrice: number }>) {
  const o = await createOrder(env.owner, { outletId: env.outletA });
  const ids: string[] = [];
  for (const l of lines) ids.push(((await addOrderItem(env.owner, o.id, l)) as { id: string }).id);
  await submitOrder(env.owner, o.id);
  return { id: o.id, items: ids };
}
async function payInFull(orderId: string, split: Array<{ method: "CASH" | "CARD"; share?: number }>) {
  const total = n((await orderRow(orderId)).total);
  let left = total;
  const payments: string[] = [];
  for (const [i, p] of split.entries()) {
    const amount = i === split.length - 1 ? left : n(total * (p.share ?? 1));
    left = n(left - amount);
    const r = await createPayment(env.owner, orderId, { method: p.method, amount, idempotencyKey: idem() });
    await verifyPayment(env.owner, r.id);
    payments.push(r.id);
  }
  return { total, payments };
}

let regular: { id: string; total: number; payments: string[] };
let splitA: { id: string; total: number };
let splitB: { id: string; total: number };
let staffMeal: { id: string };
let removedItemId: string;

beforeAll(async () => {
  env = await makeEnv("Mpt");

  // 1. A bill with an item removed after it was sent, then a discount with a reason, paid by cash and card.
  const a = await sentOrder([{ name: "Thali", qty: 2, unitPrice: 250 }, { name: "Lassi", qty: 1, unitPrice: 90 }, { name: "Paneer tikka", qty: 1, unitPrice: 320 }]);
  removedItemId = a.items[1];
  await cancelSentItem(env.manager, removedItemId, { reason: "Guest changed their mind" });
  await applyDiscount(env.owner, a.id, 50, undefined, { reason: "REGULAR_GUEST" });
  const paidA = await payInFull(a.id, [{ method: "CASH", share: 0.5 }, { method: "CARD" }]);
  regular = { id: a.id, ...paidA };

  // 2. A bill split in two, each paid on its own.
  const b = await sentOrder([{ name: "Dosa", qty: 3, unitPrice: 120 }, { name: "Coffee", qty: 2, unitPrice: 60 }]);
  const s = await splitOrder(env.owner, b.id, { lines: [{ orderItemId: b.items[1] }] }, idem());
  const newId = (s as { order?: { id: string }; newOrder?: { id: string }; id?: string }).newOrder?.id ?? (s as { order?: { id: string } }).order?.id ?? (s as { id: string }).id;
  splitA = { id: b.id, total: (await payInFull(b.id, [{ method: "CASH" }])).total };
  splitB = { id: newId, total: (await payInFull(newId, [{ method: "CARD" }])).total };

  // 3. A refund of part of the first bill's cash payment.
  await refundPayment(env.owner, regular.payments[0], { amount: 40, reason: "Cold food, part refund", idempotencyKey: idem() });

  // 4. A staff meal: a full discount with its own reason (left open; it is reported apart either way).
  const c = await sentOrder([{ name: "Meals", qty: 1, unitPrice: 150 }]);
  await applyDiscount(env.owner, c.id, n((await orderRow(c.id)).total), undefined, { reason: "STAFF_MEAL" });
  staffMeal = { id: c.id };
});

describe("one business day of money changes", () => {
  it("the removed item is gone from the bill and the discount is on it", async () => {
    const o = await orderRow(regular.id);
    expect(o.items.map((i) => i.id)).not.toContain(removedItemId);
    expect(n(o.discount)).toBe(50);
    expect(o.status).toBe("PAID");
  });

  it("every settled bill is paid exactly", async () => {
    for (const id of [regular.id, splitA.id, splitB.id]) {
      const o = await orderRow(id);
      expect(o.status, id).toBe("PAID");
      const paid = o.payments.filter((p) => p.status === "SUCCESS" || p.status === "PARTIAL" || p.status === "REFUNDED" || p.status === "PARTIALLY_REFUNDED").reduce((a, p) => a + n(p.amount), 0);
      expect(n(paid), id).toBe(n(o.total));
    }
    expect(n(splitA.total + splitB.total)).toBeGreaterThan(0);
  });

  it("the day summary agrees with the bills: payments, refunds, discounts and channels", async () => {
    const s = await daySalesSummary(prisma, env.owner, { outletId: env.outletA });
    const settled = await prisma.order.findMany({ where: { outletId: env.outletA, status: "PAID" } });
    const billed = settled.reduce((a, o) => a + n(o.total), 0);
    expect(s.sales.orders).toBe(settled.length);
    expect(n(s.paymentsTotal)).toBe(n(billed - 40));
    expect(n(s.sales.refunds)).toBe(40);
    expect(n(s.sales.discounts)).toBe(n(settled.reduce((a, o) => a + n(o.discount), 0)));
    expect(n(s.channels.reduce((a, c) => a + c.netAmount, 0))).toBe(n(settled.reduce((a, o) => a + n(o.subtotal) - n(o.discount), 0)));
    const cash = s.payments.find((p) => p.method === "CASH")!;
    expect(n(cash.refunded)).toBe(40);
    expect(n(cash.net)).toBe(n(cash.collected - 40));
    expect(n(s.payments.reduce((a, p) => a + p.collected, 0))).toBe(n(billed));
  });

  it("the discount report puts the ordinary discount and the staff meal apart", async () => {
    const r = await discountReport(prisma, env.owner, { outletId: env.outletA, from: new Date(Date.now() - 3600_000), to: new Date(Date.now() + 60_000) });
    expect(r.totals.DISCOUNT).toEqual({ count: 1, amount: 50 });
    const meal = n((await orderRow(staffMeal.id)).discount);
    expect(meal).toBeGreaterThan(0);
    expect(r.totals.STAFF_MEAL).toEqual({ count: 1, amount: meal });
    expect(r.byReason.map((g) => g.key).sort()).toEqual(["REGULAR_GUEST", "STAFF_MEAL"]);
  });
});
