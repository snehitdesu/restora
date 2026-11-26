/**
 * Split billing on the counter POS (Phase 1), against the real services and database: splitting a bill by item and by
 * part of a line, equal shares with persistent labels ("Share 2 of 4"), custom and mixed payments, cash change on one
 * share, declined / replayed / simultaneous payments, partial-payment acknowledgments, and the accounting that must not
 * double: stock, invoices, payments, refunds and reports.
 *
 *  B1 split by item / part of a line, tax and discount     B2 refusals (payment, coupon, kitchen void)   B3 void after split
 *  E1 equal shares and rounding   E2 custom / mixed / change   E3 stale and conflicting shares   E4 replay, decline, races
 *  E5 races repeated, plans and bursts   M1 exact paisa sums   I1 items added after shares started
 *  R1 acknowledgments vs final receipt   R2 printing   A1 stock once   A2 invoices once   A3 reports and refunds   P1 restart
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { ConflictError, ValidationError, type AccessContext } from "@/server/db/scope";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder, applyDiscount, getOrder, removeVoidedItem, addOrderRound } from "@/server/services/orders";
import { splitOrder, mergeOrders } from "@/server/services/orderOps";
import { createPayment, verifyPayment, refundPayment, declineCounterPayment, getNextShare } from "@/server/services/payment";
import { getOrderBill, getPaymentAck } from "@/server/services/bill";
import { createPrinter, printPaymentAck, printReceipt } from "@/server/services/printing";
import { applyCoupon, createCoupon } from "@/server/services/coupons";
import { updateKOTStatus } from "@/server/services/kot";
import { recordOpeningStock, currentQuantity } from "@/server/services/inventory";
import { runReport } from "@/server/services/reports";
import { paymentAckDoc, plain } from "@/integrations/printer/escpos";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { num } from "@/domain/money";

const RUN = Date.now().toString(36);
let seq = 0;
const key = (label: string) => `t-${label}-${RUN}-${++seq}`;
let orgId: string, A: string, R: string;
let sys: AccessContext, cashier: AccessContext, manager: AccessContext, kitchen: AccessContext;
let dosa: string, coffee: string, beer: string, bowl: string, rice: string;

const role = (id: string, r: string, outlets: string[]): AccessContext => ({ userId: `${id}-${RUN}`, organizationId: orgId, outletIds: outlets, roles: [r], outletRoles: Object.fromEntries(outlets.map((o) => [o, [r]])), orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const orderRow = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { items: true, payments: true } });
const totalOf = async (id: string) => num((await prisma.order.findUniqueOrThrow({ where: { id } })).total);
const riceOnHand = async () => num(await currentQuantity(prisma, sys, A, rice));
const consumedRice = (orderIds: string[]) => prisma.inventoryLedger.aggregate({ where: { materialId: rice, sourceType: "ORDER", sourceId: { in: orderIds } }, _sum: { qty: true } }).then((r) => num(r._sum.qty ?? 0));

/** A dine-in order placed and sent to the kitchen at the counter. */
async function sent(items: Array<{ menuItemId: string; qty: number }>, outletId = A) {
  return placeOrder(cashier, { outletId, channel: "TAKEAWAY", submit: true, items });
}
/** A counter payment taken and confirmed (the cashier's Charge). */
async function charge(orderId: string, input: Parameters<typeof createPayment>[2], ctx = cashier) {
  const p = await createPayment(ctx, orderId, input);
  const v = await verifyPayment(ctx, p.id);
  return { payment: v.payment, settled: v.orderSettled };
}
/** Pay the next equal share as the server works it out. */
async function payShare(orderId: string, count: number, method: "CASH" | "CARD" | "UPI" = "CARD", extra: { tendered?: number } = {}) {
  const next = await getNextShare(cashier, orderId, { count });
  return { next, ...(await charge(orderId, { method, amount: Number(next.amount), share: { index: next.index, count }, idempotencyKey: key("share"), ...extra })) };
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Split Org ${RUN}`, legalName: "Split Foods Pvt Ltd" } })).id;
  // Daily token series: this suite is about split billing, not token-range exhaustion (cyclic 1–30 is the default; tests/db/order-token-cyclic.test.ts).
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SA${RUN}`, name: "Split A", invoiceSeries: "SPLA", tokenMode: "DAILY" } })).id;
  R = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SR${RUN}`, name: "Split Reports", invoiceSeries: "SPLR", tokenMode: "DAILY" } })).id;
  sys = systemContext(orgId, [A, R]);
  cashier = role("cash", "CASHIER", [A, R]);
  manager = role("mgr", "MANAGER", [A, R]);
  kitchen = role("kit", "KITCHEN", [A, R]);
  dosa = (await createMenuItem(sys, { name: `Dosa ${RUN}`, price: 120, taxPct: 5 })).id;
  coffee = (await createMenuItem(sys, { name: `Coffee ${RUN}`, price: 40, taxPct: 5 })).id;
  beer = (await createMenuItem(sys, { name: `Beer ${RUN}`, price: 250, taxPct: 18, station: "BAR" })).id;
  bowl = (await createMenuItem(sys, { name: `Bowl ${RUN}`, price: 100, taxPct: 0 })).id;
  const kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  rice = (await prisma.material.create({ data: { organizationId: orgId, sku: `rice-${RUN}`, name: `Rice ${RUN}`, baseUnitId: kg } })).id;
  const r = await prisma.recipe.create({ data: { organizationId: orgId, name: `Bowl R ${RUN}`, outputType: "MENU_ITEM", menuItemId: bowl } });
  const v = await prisma.recipeVersion.create({ data: { organizationId: orgId, recipeId: r.id, version: 1, status: "APPROVED", yieldQty: 1 } });
  await prisma.recipeLine.create({ data: { organizationId: orgId, recipeVersionId: v.id, componentType: "MATERIAL", materialId: rice, qty: 0.25 } }); // 250 g a bowl
  await recordOpeningStock(sys, { outletId: A, lines: [{ materialId: rice, qty: 20, rate: 80 }] });
  await prisma.printer.create({ data: { organizationId: orgId, outletId: A, name: "Counter", role: "RECEIPT", transport: "SIMULATED", width: 32 } });
}, 120000);
afterAll(async () => { await prisma.$disconnect(); });

describe("B1. splitting a bill by item and by part of a line", () => {
  it("moves 2 of 3 dosas and the beer: both bills priced by the server, kitchen tickets divided, nothing lost or added", async () => {
    const o = await sent([{ menuItemId: dosa, qty: 3 }, { menuItemId: coffee, qty: 2 }, { menuItemId: beer, qty: 1 }]);
    const before = await orderRow(o.id);
    const kotLinesBefore = await prisma.kotItem.aggregate({ where: { kot: { orderId: o.id } }, _sum: { qty: true } });
    const dosaLine = o.items.find((i) => i.menuItemId === dosa)!;
    const beerLine = o.items.find((i) => i.menuItemId === beer)!;
    const splitKey = key("split");
    const r = await splitOrder(cashier, o.id, { lines: [{ orderItemId: dosaLine.id, qty: 2 }, { orderItemId: beerLine.id }] }, splitKey);
    const kept = await orderRow(o.id);
    const moved = await orderRow(r.order.id);
    expect(kept.items.map((i) => [i.name, num(i.qty)]).sort()).toEqual([[`Coffee ${RUN}`, 2], [`Dosa ${RUN}`, 1]]);
    expect(moved.items.map((i) => [i.name, num(i.qty)]).sort()).toEqual([[`Beer ${RUN}`, 1], [`Dosa ${RUN}`, 2]]);
    // Subtotal and tax split exactly (one rate per bill side here): nothing invented, nothing lost.
    expect(num(kept.subtotal) + num(moved.subtotal)).toBeCloseTo(num(before.subtotal), 2);
    expect(num(kept.total) + num(moved.total)).toBeCloseTo(num(before.total), 2);
    expect(num(moved.total)).toBe(547); // 2 x 120 x 1.05 + 250 x 1.18
    // The kitchen cooks each portion once: ticket lines across both orders still add up to what was fired.
    const kotLinesAfter = await prisma.kotItem.aggregate({ where: { kot: { orderId: { in: [o.id, r.order.id] } } }, _sum: { qty: true } });
    expect(num(kotLinesAfter._sum.qty ?? 0)).toBe(num(kotLinesBefore._sum.qty ?? 0));
    expect(await prisma.kotItem.count({ where: { kot: { orderId: r.order.id } } })).toBe(2);
    // Replaying the same split (double click / retry) returns the same new bill.
    const again = await splitOrder(cashier, o.id, { lines: [{ orderItemId: beerLine.id }, { orderItemId: dosaLine.id, qty: 2 }] }, splitKey);
    expect(again).toMatchObject({ replayed: true });
    expect(again.order.id).toBe(r.order.id);
  });

  it("an order discount is shared by value to the paisa; tax is charged after each bill's discount", async () => {
    const o = await sent([{ menuItemId: dosa, qty: 2 }, { menuItemId: coffee, qty: 1 }]);
    await applyDiscount(manager, o.id, 33.33);
    const before = await orderRow(o.id);
    const coffeeLine = before.items.find((i) => i.menuItemId === coffee)!;
    const r = await splitOrder(cashier, o.id, { lines: [{ orderItemId: coffeeLine.id }] }, key("split"));
    const kept = await orderRow(o.id);
    const moved = await orderRow(r.order.id);
    expect(num(kept.discount) + num(moved.discount)).toBeCloseTo(33.33, 2); // exactly the discount, split by value
    expect(num(moved.discount)).toBeCloseTo(4.76, 2); // 33.33 x 40 / 280
    for (const b of [kept, moved]) expect(num(b.tax)).toBeCloseTo(Math.round((num(b.subtotal) - num(b.discount)) * 5) / 100, 2);
  });
});

describe("B2. a bill with money or a coupon on it, or a kitchen-voided line, is not reshaped", () => {
  it("refuses splitting and merging away a bill with a payment, and splitting one with a coupon", async () => {
    const o = await sent([{ menuItemId: dosa, qty: 2 }, { menuItemId: coffee, qty: 1 }]);
    await charge(o.id, { method: "CASH", amount: 50 });
    const line = o.items[0];
    await expect(splitOrder(cashier, o.id, { lines: [{ orderItemId: line.id, qty: 1 }] }, key("split"))).rejects.toThrow(/already has a payment/);
    const other = await sent([{ menuItemId: coffee, qty: 1 }]);
    await expect(mergeOrders(cashier, other.id, { fromOrderId: o.id })).rejects.toThrow(/already has a payment/);

    const c = await sent([{ menuItemId: dosa, qty: 2 }]);
    const code = `SPL${RUN}`.toUpperCase().slice(0, 16);
    await createCoupon(sys, { code, name: "Split ten", kind: "PERCENT", value: 10 } as never);
    await applyCoupon(cashier, c.id, code);
    await expect(splitOrder(cashier, c.id, { lines: [{ orderItemId: c.items[0].id, qty: 1 }] }, key("split"))).rejects.toThrow(/coupon/);
  });

  it("a line the kitchen voided stays on its bill until a manager removes it", async () => {
    const o = await sent([{ menuItemId: dosa, qty: 1 }, { menuItemId: beer, qty: 1 }]);
    const barTicket = await prisma.kot.findFirstOrThrow({ where: { orderId: o.id, items: { some: { orderItem: { menuItemId: beer } } } } });
    await updateKOTStatus(kitchen, barTicket.id, "CANCELLED");
    const beerLine = o.items.find((i) => i.menuItemId === beer)!;
    await expect(splitOrder(cashier, o.id, { lines: [{ orderItemId: beerLine.id }] }, key("split"))).rejects.toThrow(/voided by the kitchen/);
    expect((await orderRow(o.id)).items).toHaveLength(2); // nothing moved
  });
});

describe("B3. a kitchen void after splitting changes only the bill the line went to", () => {
  it("the moved part of a line is voided on the new bill and removed with a manager's approval; the other bill is untouched", async () => {
    const o = await sent([{ menuItemId: dosa, qty: 3 }, { menuItemId: coffee, qty: 1 }]);
    const dosaLine = o.items.find((i) => i.menuItemId === dosa)!;
    const r = await splitOrder(cashier, o.id, { lines: [{ orderItemId: dosaLine.id, qty: 1 }] }, key("split"));
    const keptTotal = await totalOf(o.id);
    const twin = await prisma.kot.findFirstOrThrow({ where: { orderId: r.order.id } });
    await updateKOTStatus(kitchen, twin.id, "CANCELLED");
    // The original ticket still carries the 2 dosas that stayed (it was divided, not cancelled).
    const original = await prisma.kot.findFirstOrThrow({ where: { orderId: o.id, items: { some: { orderItemId: dosaLine.id } } }, include: { items: true } });
    expect(original.status).not.toBe("CANCELLED");
    expect(num(original.items.find((i) => i.orderItemId === dosaLine.id)!.qty)).toBe(2);
    const movedLine = (await orderRow(r.order.id)).items[0];
    await expect(removeVoidedItem(cashier, movedLine.id, { reason: "kitchen out of batter", wasted: false })).rejects.toThrow();
    await removeVoidedItem(manager, movedLine.id, { reason: "kitchen out of batter", wasted: false });
    expect(await totalOf(r.order.id)).toBe(0);
    expect(await totalOf(o.id)).toBe(keptTotal);
  });
});

describe("B4. split then merge, mixed tax rates, and two clients reshaping one bill at once", () => {
  const kotQty = async (orderIds: string[]) => num((await prisma.kotItem.aggregate({ where: { kot: { orderId: { in: orderIds } } }, _sum: { qty: true } }))._sum.qty ?? 0);
  const collected = async (orderId: string) => (await prisma.payment.findMany({ where: { orderId, status: "SUCCESS" } })).reduce((s, p) => s + num(p.amount), 0);

  it("lines at 5 %, 18 % and 0 % split across two bills: every rate's tax is kept exactly; merging back restores the bill without new tickets", async () => {
    const o = await sent([{ menuItemId: dosa, qty: 3 }, { menuItemId: beer, qty: 2 }, { menuItemId: bowl, qty: 1 }]);
    const before = await orderRow(o.id);
    const firedBefore = await kotQty([o.id]);
    const ticketsBefore = await prisma.kot.count({ where: { orderId: o.id } });
    const line = (m: string) => before.items.find((i) => i.menuItemId === m)!;
    const r = await splitOrder(cashier, o.id, { lines: [{ orderItemId: line(dosa).id, qty: 1 }, { orderItemId: line(beer).id, qty: 1 }, { orderItemId: line(bowl).id }] }, key("split"));
    const kept = await orderRow(o.id);
    const moved = await orderRow(r.order.id);
    // Per-rate tax on each side, worked from the lines: 5 % on dosas, 18 % on beer, 0 % on the bowl.
    expect(num(kept.tax)).toBeCloseTo(2 * 120 * 0.05 + 250 * 0.18, 2);
    expect(num(moved.tax)).toBeCloseTo(120 * 0.05 + 250 * 0.18, 2);
    expect(num(kept.tax) + num(moved.tax)).toBeCloseTo(num(before.tax), 2);
    expect(num(kept.total) + num(moved.total)).toBeCloseTo(num(before.total), 2);

    // Merge the new bill back: the money and the kitchen's work are exactly what they were; no ticket is fired again.
    await mergeOrders(cashier, o.id, { fromOrderId: r.order.id });
    const back = await orderRow(o.id);
    expect(num(back.total)).toBeCloseTo(num(before.total), 2);
    expect(num(back.tax)).toBeCloseTo(num(before.tax), 2);
    expect(back.items.reduce((s, i) => s + num(i.qty), 0)).toBe(6);
    expect(await kotQty([o.id])).toBe(firedBefore);
    // The divided tickets come back as their twins (same state); no ticket is created by the merge.
    expect(await prisma.kot.count({ where: { orderId: o.id } })).toBe(ticketsBefore + 2);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: r.order.id } })).status).toBe("CANCELLED");
    // Settled in one payment, one invoice for the whole party.
    expect((await charge(o.id, { method: "CARD", amount: num(back.total) })).settled).toBe(true);
    await settleAfterCommit();
    expect(await prisma.taxInvoice.count({ where: { orderId: { in: [o.id, r.order.id] }, kind: "INVOICE" } })).toBe(1);
  });

  it("two tills splitting the same line at once (different keys): the line is never moved twice and nothing is invented", async () => {
    const o = await sent([{ menuItemId: dosa, qty: 3 }, { menuItemId: coffee, qty: 1 }]);
    const before = await orderRow(o.id);
    const dosaLine = before.items.find((i) => i.menuItemId === dosa)!;
    const [ka, kb] = [key("a"), key("b")];
    const results = await Promise.allSettled([
      splitOrder(cashier, o.id, { lines: [{ orderItemId: dosaLine.id, qty: 2 }] }, ka),
      splitOrder(manager, o.id, { lines: [{ orderItemId: dosaLine.id, qty: 2 }] }, kb),
    ]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((x) => x.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(ValidationError); // "Only 1 × Dosa on the bill", never a raw database error
    const bills = await prisma.order.findMany({ where: { OR: [{ id: o.id }, { organizationId: orgId, idempotencyKey: { in: [`split:${ka}`, `split:${kb}`] } }] }, include: { items: true } });
    expect(bills).toHaveLength(2);
    const dosas = bills.flatMap((b) => b.items).filter((i) => i.menuItemId === dosa).reduce((s, i) => s + num(i.qty), 0);
    expect(dosas).toBe(3);
    expect(bills.reduce((s, b) => s + num(b.total), 0)).toBeCloseTo(num(before.total), 2);
  });

  it("a split racing a payment for the whole bill: either the bill is paid and not split, or it is split and the payment is refused", async () => {
    for (let round = 0; round < 3; round++) {
      const o = await sent([{ menuItemId: dosa, qty: 2 }, { menuItemId: coffee, qty: 1 }]);
      const total = await totalOf(o.id);
      const coffeeLine = o.items.find((i) => i.menuItemId === coffee)!;
      const [split, paid] = await Promise.allSettled([
        splitOrder(cashier, o.id, { lines: [{ orderItemId: coffeeLine.id }] }, key("race-split")),
        charge(o.id, { method: "CARD", amount: total, idempotencyKey: key("race-pay") }, manager),
      ]);
      expect([split, paid].filter((x) => x.status === "fulfilled")).toHaveLength(1);
      for (const x of [split, paid]) if (x.status === "rejected") expect(x.reason).toBeInstanceOf(ValidationError);
      const row = await orderRow(o.id);
      // Never more collected than the bill now carries.
      expect(await collected(o.id)).toBeLessThanOrEqual(num(row.total) + 1e-9);
      if (paid.status === "fulfilled") expect(row.status).toBe("PAID");
      else expect(await collected(o.id)).toBe(0);
    }
  });

  it("a merge racing a payment on the bill being folded away: the money is never stranded on a cancelled bill", async () => {
    for (let round = 0; round < 3; round++) {
      const target = await sent([{ menuItemId: coffee, qty: 1 }]);
      const from = await sent([{ menuItemId: dosa, qty: 1 }]);
      const fromTotal = await totalOf(from.id);
      const [merged, paid] = await Promise.allSettled([
        mergeOrders(cashier, target.id, { fromOrderId: from.id }),
        charge(from.id, { method: "CASH", amount: fromTotal, idempotencyKey: key("race-merge-pay") }, manager),
      ]);
      expect([merged, paid].filter((x) => x.status === "fulfilled")).toHaveLength(1);
      for (const x of [merged, paid]) if (x.status === "rejected") expect(x.reason).toBeInstanceOf(ValidationError);
      const fromRow = await orderRow(from.id);
      if (merged.status === "fulfilled") {
        expect(fromRow.status).toBe("CANCELLED");
        expect(await collected(from.id)).toBe(0);
      } else {
        expect(fromRow.status).toBe("PAID");
        expect(await collected(from.id)).toBeCloseTo(fromTotal, 2);
      }
    }
  });
});

describe("E1. equal shares", () => {
  it("₹100.00 shared by 3 is 33.33 + 33.33 + 33.34: labels persist, the order is PAID only on the last share, one invoice", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 1 }]);
    expect(await totalOf(o.id)).toBe(100);
    const s1 = await payShare(o.id, 3);
    expect(s1.next).toMatchObject({ index: 1, count: 3, amount: "33.33", remainingParts: 3, last: false });
    expect(s1.settled).toBe(false);
    expect((await orderRow(o.id)).status).not.toBe("PAID");
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id } })).toBe(0);
    const s2 = await payShare(o.id, 3, "UPI");
    expect(s2.next).toMatchObject({ index: 2, amount: "33.33" });
    const s3 = await payShare(o.id, 3, "CASH");
    expect(s3.next).toMatchObject({ index: 3, amount: "33.34", last: true });
    expect(s3.settled).toBe(true);
    const paid = await orderRow(o.id);
    expect(paid.status).toBe("PAID");
    expect(paid.payments.map((p) => [p.shareIndex, p.shareCount, num(p.amount)]).sort()).toEqual([[1, 3, 33.33], [2, 3, 33.33], [3, 3, 33.34]]);
    expect(paid.payments.reduce((a, p) => a + num(p.amount) * 100, 0)).toBe(10000); // to the paisa
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id, kind: "INVOICE" } })).toBe(1);
    const bill = await getOrderBill(prisma, sys, o.id);
    expect(bill.payments.map((p) => p.share)).toEqual(["Share 1 of 3", "Share 2 of 3", "Share 3 of 3"]);
    await expect(getNextShare(cashier, o.id, { count: 3 })).rejects.toThrow(/paid/);
  });

  it("a paisa remainder always lands on the last share, for awkward totals and every count", async () => {
    for (const [price, count] of [[100.01, 3], [99.99, 7], [0.05, 4], [1000, 12]] as const) {
      const item = (await createMenuItem(sys, { name: `Odd ${price} ${RUN}`, price, taxPct: 0 })).id;
      const o = await sent([{ menuItemId: item, qty: 1 }]);
      const amounts: number[] = [];
      // Less than a paisa each (₹0.05 by 4 is 0.01 + 0.01 + 0.01 + 0.02): never a zero payment; the last share takes the rest.
      for (let settled = false; !settled; ) {
        const s = await getNextShare(cashier, o.id, { count });
        amounts.push(Number(s.amount));
        settled = (await charge(o.id, { method: "CARD", amount: Number(s.amount), share: { index: s.index, count } })).settled;
        expect(amounts.length).toBeLessThanOrEqual(count);
      }
      expect(Math.round(amounts.reduce((a, b) => a + b * 100, 0))).toBe(Math.round(price * 100));
      expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThan(0.01 * count + 1e-9);
      expect((await orderRow(o.id)).status).toBe("PAID");
    }
  });
});

describe("E2. custom amounts, mixed methods and cash change", () => {
  it("a custom part payment between shares: the remaining shares divide what is still due; mixed tenders; cash change is recorded", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 4 }]); // 400.00
    await payShare(o.id, 4, "CARD"); // 100.00
    await charge(o.id, { method: "UPI", amount: 50 }); // a custom amount, no label
    const next = await getNextShare(cashier, o.id, { count: 4 });
    expect(next).toMatchObject({ index: 2, amount: "83.33", remainingParts: 3, outstanding: "250.00" });
    // Cash: the guest hands over 500 for a share of 83.33; the payment is 83.33, the change 416.67 is on its acknowledgment.
    const cash = await charge(o.id, { method: "CASH", amount: 83.33, share: { index: 2, count: 4 }, tendered: 500 });
    expect(num(cash.payment.amount)).toBe(83.33);
    expect(num(cash.payment.tendered!)).toBe(500);
    const ack = await getPaymentAck(prisma, cashier, cash.payment.id);
    expect(ack.payment).toMatchObject({ amount: "83.33", tendered: "500.00", change: "416.67", share: "Share 2 of 4" });
    // Tendered rules: cash only, never below the amount.
    await expect(createPayment(cashier, o.id, { method: "CARD", amount: 10, tendered: 20 })).rejects.toThrow(/cash payments only/);
    await expect(createPayment(cashier, o.id, { method: "CASH", amount: 10, tendered: 5 })).rejects.toThrow(/less than the amount/);
    await payShare(o.id, 4, "CARD");
    const last = await payShare(o.id, 4, "CASH");
    expect(last.next.last).toBe(true);
    expect(last.settled).toBe(true);
    const paid = await orderRow(o.id);
    expect(paid.payments.filter((p) => p.status === "SUCCESS").reduce((a, p) => a + num(p.amount) * 100, 0)).toBe(40000);
  });
});

describe("E3. a share the screen got wrong, or another split plan, is refused", () => {
  it("wrong share number or amount -> conflict; a different number of shares while shares are held -> conflict", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 3 }]); // 300
    await expect(createPayment(cashier, o.id, { method: "CARD", amount: 100, share: { index: 2, count: 3 } })).rejects.toBeInstanceOf(ConflictError);
    await expect(createPayment(cashier, o.id, { method: "CARD", amount: 99, share: { index: 1, count: 3 } })).rejects.toBeInstanceOf(ConflictError);
    await payShare(o.id, 3);
    await expect(getNextShare(cashier, o.id, { count: 2 })).rejects.toThrow(/being paid in 3 equal shares/);
    await expect(createPayment(cashier, o.id, { method: "CARD", amount: 100, share: { index: 1, count: 2 } })).rejects.toBeInstanceOf(ConflictError);
    await expect(createPayment(cashier, o.id, { method: "ONLINE", amount: 100, share: { index: 2, count: 3 } })).rejects.toThrow(/counter payments/);
    await expect(getNextShare(cashier, o.id, { count: 13 })).rejects.toThrow();
    await expect(getNextShare(kitchen, o.id, { count: 3 })).rejects.toThrow(); // no payment.take
  });
});

describe("E4. double clicks, declines, retries and two tills at once", () => {
  it("a replayed request returns the same payment; a declined one is FAILED and the share is taken again", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 2 }]); // 200
    const k = key("dbl");
    const a = await createPayment(cashier, o.id, { method: "CARD", amount: 100, share: { index: 1, count: 2 }, idempotencyKey: k });
    const b = await createPayment(cashier, o.id, { method: "CARD", amount: 100, share: { index: 1, count: 2 }, idempotencyKey: k });
    expect(b.id).toBe(a.id);
    expect(b.replayed).toBe(true);
    await expect(createPayment(cashier, o.id, { method: "UPI", amount: 100, share: { index: 1, count: 2 }, idempotencyKey: k })).rejects.toBeInstanceOf(ConflictError);
    // The card terminal declined it: the cashier says "not received".
    const d = await declineCounterPayment(cashier, a.id, { reason: "card declined" });
    expect(d.payment.status).toBe("FAILED");
    expect((await declineCounterPayment(cashier, a.id)).replayed).toBe(true);
    expect(await prisma.auditLog.count({ where: { organizationId: orgId, entityType: "Payment", entityId: a.id, after: { contains: "notReceived" } } })).toBe(1);
    // Nothing was collected: the same share is still next, and a retry is a new payment.
    expect(await getNextShare(cashier, o.id, { count: 2 })).toMatchObject({ index: 1, amount: "100.00" });
    const retry = await payShare(o.id, 2, "UPI");
    expect(retry.payment.status).toBe("SUCCESS");
    await expect(declineCounterPayment(cashier, retry.payment.id)).rejects.toThrow(/already confirmed/);
    await expect(verifyPayment(cashier, a.id)).resolves.toMatchObject({ orderSettled: false }); // a FAILED counter payment stays FAILED
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: a.id } })).status).toBe("FAILED");
  });

  it("two tills confirming the same share at once: one is collected, the other refused without effect", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 3 }]); // 300
    const p1 = await createPayment(cashier, o.id, { method: "CARD", amount: 100, share: { index: 1, count: 3 }, idempotencyKey: key("till1") });
    const p2 = await createPayment(manager, o.id, { method: "CASH", amount: 100, share: { index: 1, count: 3 }, idempotencyKey: key("till2") });
    const results = await Promise.allSettled([verifyPayment(cashier, p1.id), verifyPayment(manager, p2.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(ValidationError);
    expect(String(refused.reason.message)).toMatch(/already been paid/);
    const rows = await prisma.payment.findMany({ where: { orderId: o.id } });
    expect(rows.filter((p) => p.status === "SUCCESS")).toHaveLength(1);
    expect(rows.filter((p) => p.status === "PENDING")).toHaveLength(1); // held nothing; declined below
    await declineCounterPayment(cashier, rows.find((p) => p.status === "PENDING")!.id);
    expect(await getNextShare(cashier, o.id, { count: 3 })).toMatchObject({ index: 2, amount: "100.00" });
  });

  it("two settlement attempts for the whole balance at once: exactly one settles; no overpayment, one invoice", async () => {
    const o = await sent([{ menuItemId: dosa, qty: 1 }]);
    const total = await totalOf(o.id);
    const p1 = await createPayment(cashier, o.id, { method: "CASH", amount: total, idempotencyKey: key("full1") });
    const p2 = await createPayment(manager, o.id, { method: "CARD", amount: total, idempotencyKey: key("full2") });
    const results = await Promise.allSettled([verifyPayment(cashier, p1.id), verifyPayment(manager, p2.id)]);
    expect(results.filter((r) => r.status === "fulfilled" && r.value.orderSettled)).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const rows = await prisma.payment.findMany({ where: { orderId: o.id, status: "SUCCESS" } });
    expect(rows).toHaveLength(1);
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id, kind: "INVOICE" } })).toBe(1);
  });
});

describe("E5. the races again, harder (they interleave for real on PostgreSQL)", () => {
  /** Every still-PENDING payment on the order declined, as the cashier does after a refused confirmation. */
  const declineAll = async (orderId: string) => {
    for (const p of await prisma.payment.findMany({ where: { orderId, status: "PENDING" } })) await declineCounterPayment(cashier, p.id);
  };

  it("four tills confirming the same share, round after round: each label collected once, the bill settles once", async () => {
    const riceBefore = await riceOnHand();
    const o = await sent([{ menuItemId: bowl, qty: 3 }]); // 300
    const tills = [cashier, manager, cashier, manager];
    for (let round = 1; round <= 3; round++) {
      const next = await getNextShare(cashier, o.id, { count: 3 });
      expect(next.index).toBe(round);
      const pending = await Promise.all(tills.map((ctx, i) => createPayment(ctx, o.id, { method: i % 2 ? "CASH" : "CARD", amount: Number(next.amount), share: { index: next.index, count: 3 }, idempotencyKey: key(`r${round}t${i}`) })));
      const results = await Promise.allSettled(pending.map((p, i) => verifyPayment(tills[i], p.id)));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      // Refused as a business rule (share taken / bill paid), never a raw database error.
      for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(ValidationError);
      await declineAll(o.id);
    }
    await settleAfterCommit();
    const rows = await prisma.payment.findMany({ where: { orderId: o.id, status: "SUCCESS" } });
    expect(rows.map((p) => p.shareIndex).sort()).toEqual([1, 2, 3]);
    expect(rows.reduce((s, p) => s + num(p.amount), 0)).toBe(300);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PAID");
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id, kind: "INVOICE" } })).toBe(1);
    expect(await consumedRice([o.id])).toBeCloseTo(-0.75, 6);
    expect(await riceOnHand()).toBeCloseTo(riceBefore - 0.75, 6);
  });

  it("two split plans confirmed at once (Share 1 of 2 and Share 1 of 3): only one plan is collected", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 6 }]); // 600
    const half = await createPayment(cashier, o.id, { method: "CARD", amount: 300, share: { index: 1, count: 2 }, idempotencyKey: key("plan2") });
    const third = await createPayment(manager, o.id, { method: "CASH", amount: 200, share: { index: 1, count: 3 }, idempotencyKey: key("plan3") });
    const results = await Promise.allSettled([verifyPayment(cashier, half.id), verifyPayment(manager, third.id)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toBeInstanceOf(ValidationError);
    expect(String(refused.reason.message)).toMatch(/equal shares/);
    expect(await prisma.payment.count({ where: { orderId: o.id, status: "SUCCESS" } })).toBe(1);
  });

  it("one request sent four times at once (same Idempotency-Key), then confirmed four times at once: one payment, one settlement", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 2 }]); // 200
    const k = key("burst");
    const sentFour = await Promise.all([1, 2, 3, 4].map(() => createPayment(cashier, o.id, { method: "CASH", amount: 200, idempotencyKey: k })));
    expect(new Set(sentFour.map((p) => p.id)).size).toBe(1);
    expect(await prisma.payment.count({ where: { orderId: o.id } })).toBe(1);
    const confirmed = await Promise.all([1, 2, 3, 4].map(() => verifyPayment(cashier, sentFour[0].id)));
    expect(confirmed.filter((r) => r.orderSettled)).toHaveLength(1);
    await settleAfterCommit();
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id, kind: "INVOICE" } })).toBe(1);
    expect(await consumedRice([o.id])).toBeCloseTo(-0.5, 6);
  });
});

describe("M1. money is added exactly, to the paisa", () => {
  it("amounts a database adds inexactly (3 x 33.33) settle the bill; a paisa over is refused and a paisa short stays due", async () => {
    const thali = (await createMenuItem(sys, { name: `Thali ${RUN}`, price: 33.33, taxPct: 0 })).id;
    const o = await sent([{ menuItemId: thali, qty: 3 }]);
    expect(await totalOf(o.id)).toBe(99.99);
    await charge(o.id, { method: "CASH", amount: 33.33 });
    await charge(o.id, { method: "CARD", amount: 33.33 });
    await expect(createPayment(cashier, o.id, { method: "UPI", amount: 33.34 })).rejects.toThrow(/exceeds outstanding 33.33/);
    expect((await charge(o.id, { method: "UPI", amount: 33.33 })).settled).toBe(true);

    const short = await sent([{ menuItemId: thali, qty: 3 }]);
    for (const m of ["CASH", "CARD", "UPI"] as const) await charge(short.id, { method: m, amount: m === "UPI" ? 33.32 : 33.33 });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: short.id } })).status).not.toBe("PAID");
    expect((await getOrderBill(prisma, sys, short.id)).balanceDue).toBe("0.01");
    expect(await getNextShare(cashier, short.id, { count: 2 })).toMatchObject({ amount: "0.01" });
    expect((await charge(short.id, { method: "CASH", amount: 0.01 })).settled).toBe(true);
    expect(await prisma.taxInvoice.count({ where: { orderId: { in: [o.id, short.id] }, kind: "INVOICE" } })).toBe(2);
  });
});

describe("I1. items added after the shares have started", () => {
  it("a round added after Share 1: the remaining shares divide the new balance; everything is paid and consumed once", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 3 }]); // 300
    await payShare(o.id, 3);
    await addOrderRound(cashier, o.id, { items: [{ menuItemId: bowl, qty: 1 }], fire: true } as never, key("round"));
    expect(await totalOf(o.id)).toBe(400);
    expect(await getNextShare(cashier, o.id, { count: 3 })).toMatchObject({ index: 2, amount: "150.00" });
    await payShare(o.id, 3);
    const last = await payShare(o.id, 3, "CASH");
    expect(last.next).toMatchObject({ index: 3, amount: "150.00", last: true });
    expect(last.settled).toBe(true);
    await settleAfterCommit();
    expect(await consumedRice([o.id])).toBeCloseTo(-1, 6);
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id, kind: "INVOICE" } })).toBe(1);
  });

  it("a round added while the last share waits to be confirmed: the share is collected, the bill stays open for the rest", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 3 }]); // 300
    await payShare(o.id, 3);
    await payShare(o.id, 3);
    const lastShare = await createPayment(cashier, o.id, { method: "CARD", amount: 100, share: { index: 3, count: 3 }, idempotencyKey: key("last") });
    await addOrderRound(cashier, o.id, { items: [{ menuItemId: bowl, qty: 1 }], fire: true } as never, key("round"));
    const v = await verifyPayment(cashier, lastShare.id);
    expect([v.payment.status, v.orderSettled]).toEqual(["SUCCESS", false]);
    expect((await getOrderBill(prisma, sys, o.id))).toMatchObject({ balanceDue: "100.00", invoice: null });
    await expect(getNextShare(cashier, o.id, { count: 3 })).rejects.toThrow(/All 3 shares are paid/);
    expect((await charge(o.id, { method: "CASH", amount: 100 })).settled).toBe(true);
    await settleAfterCommit();
    expect(await consumedRice([o.id])).toBeCloseTo(-1, 6);
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id, kind: "INVOICE" } })).toBe(1);
  });
});

describe("R1. a part payment's acknowledgment never reads as the settled bill", () => {
  it("shows what was received, how, and the balance; no invoice of its own; the final receipt carries the one invoice", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 2 }]); // 200
    const first = await payShare(o.id, 2, "UPI");
    const counts = async () => ({ payments: await prisma.payment.count({ where: { orderId: o.id } }), invoices: await prisma.taxInvoice.count({ where: { orderId: o.id } }) });
    const before = await counts();
    const ack = await getPaymentAck(prisma, cashier, first.payment.id);
    expect(ack).toMatchObject({ kind: "PAYMENT_ACK", settled: false, invoiceNumber: null, billTotal: "200.00", paid: "100.00", balanceDue: "100.00" });
    expect(ack.payment).toMatchObject({ method: "UPI", amount: "100.00", share: "Share 1 of 2", change: null });
    const paper = plain(paymentAckDoc(ack, 32, { timeLabel: "now" }));
    expect(paper).toContain("PAYMENT ACKNOWLEDGMENT");
    expect(paper).toContain("Not a tax invoice");
    expect(paper).toContain("PART PAYMENT - BILL NOT SETTLED");
    expect(paper).not.toMatch(/RECEIPT|INVOICE \d|Paid in full/i);
    for (const line of paper.split("\n")) expect(line.length).toBeLessThanOrEqual(32);
    expect((await getOrderBill(prisma, sys, o.id))).toMatchObject({ kind: "BILL", paymentStatus: "PARTIALLY_PAID", invoice: null });
    expect(await counts()).toEqual(before); // rendering it changed nothing

    const second = await payShare(o.id, 2, "CASH", { tendered: 200 });
    const finalAck = await getPaymentAck(prisma, cashier, second.payment.id);
    const bill = await getOrderBill(prisma, sys, o.id);
    expect(bill).toMatchObject({ kind: "RECEIPT", paymentStatus: "PAID", balanceDue: "0.00" });
    expect(finalAck).toMatchObject({ settled: true, balanceDue: "0.00", invoiceNumber: bill.invoice!.number });
    expect(finalAck.payment.change).toBe("100.00");
    // The earlier acknowledgment, reprinted now, shows the same payment and the bill as settled.
    expect((await getPaymentAck(prisma, cashier, first.payment.id)).payment.amount).toBe("100.00");
    // Not received / not confirmed payments have no acknowledgment.
    const o2 = await sent([{ menuItemId: bowl, qty: 1 }]);
    const pending = await createPayment(cashier, o2.id, { method: "CARD", amount: 40 });
    await expect(getPaymentAck(prisma, cashier, pending.id)).rejects.toThrow(/not confirmed/);
    await declineCounterPayment(cashier, pending.id);
    await expect(getPaymentAck(prisma, cashier, pending.id)).rejects.toThrow(/not received/);
  });
});

describe("R2. printing acknowledgments and bills", () => {
  it("an acknowledgment prints once per payment (reprint needs a reason); a part-paid bill print does not use up the final receipt's first print", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 2 }]);
    const s1 = await payShare(o.id, 2, "CARD");
    const job = await printPaymentAck(cashier, s1.payment.id);
    expect(job).toMatchObject({ status: "SIMULATED", duplicate: false, sourceType: "Payment" });
    expect((await printPaymentAck(cashier, s1.payment.id)).duplicate).toBe(true);
    await expect(printPaymentAck(cashier, s1.payment.id, { reprint: true })).rejects.toThrow();
    const re = await printPaymentAck(cashier, s1.payment.id, { reprint: true, reason: "guest asked" });
    expect(re).toMatchObject({ duplicate: false, reprintOfId: job.id });
    const stored = await prisma.printJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(stored.content).toContain("PART PAYMENT - BILL NOT SETTLED");

    const partBill = await printReceipt(cashier, o.id);
    expect(partBill.duplicate).toBe(false);
    expect((await printReceipt(cashier, o.id)).duplicate).toBe(true); // same balance: the same first print
    await payShare(o.id, 2, "CASH");
    const receipt = await printReceipt(cashier, o.id);
    expect(receipt.duplicate).toBe(false); // the paid receipt's own first print
    // The settled receipt: its payments, nothing still due (the part-paid bill above showed a balance).
    const settled = (await prisma.printJob.findUniqueOrThrow({ where: { id: receipt.id } })).content;
    expect(settled).toMatch(/^Mode: /m); // Owner sample 2026-11-22: the payments in the payment box
    expect(settled).not.toContain("Balance due");
    expect((await printReceipt(cashier, o.id)).duplicate).toBe(true);
    // Printing never creates payments, invoices or stock movements.
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id, kind: "INVOICE" } })).toBe(1);
    expect(await prisma.payment.count({ where: { orderId: o.id } })).toBe(2);
  });
});

describe("A1-A2. stock and invoices exactly once across split bills", () => {
  it("3 bowls split 1 + 2 and paid in shares and parts: 3 x 250 g of rice consumed, once; two bills, two distinct invoice numbers", async () => {
    const riceBefore = await riceOnHand();
    const o = await sent([{ menuItemId: bowl, qty: 3 }]);
    const r = await splitOrder(cashier, o.id, { lines: [{ orderItemId: o.items[0].id, qty: 1 }] }, key("split"));
    await payShare(o.id, 2, "CARD");
    expect(await consumedRice([o.id])).toBe(0); // not paid in full yet: nothing consumed
    await payShare(o.id, 2, "CASH");
    await charge(r.order.id, { method: "UPI", amount: 60 });
    await charge(r.order.id, { method: "CASH", amount: 40 });
    await settleAfterCommit();
    const [a, b] = [await prisma.order.findUniqueOrThrow({ where: { id: o.id } }), await prisma.order.findUniqueOrThrow({ where: { id: r.order.id } })];
    expect([a.status, b.status, a.stockConsumed, b.stockConsumed]).toEqual(["PAID", "PAID", true, true]);
    expect(await consumedRice([o.id, r.order.id])).toBeCloseTo(-0.75, 6);
    expect(await riceOnHand()).toBeCloseTo(riceBefore - 0.75, 6);
    // Confirming a payment again changes nothing.
    const anyPayment = await prisma.payment.findFirstOrThrow({ where: { orderId: o.id, status: "SUCCESS" } });
    await verifyPayment(cashier, anyPayment.id);
    expect(await riceOnHand()).toBeCloseTo(riceBefore - 0.75, 6);
    const invoices = await prisma.taxInvoice.findMany({ where: { orderId: { in: [o.id, r.order.id] }, kind: "INVOICE" } });
    expect(invoices).toHaveLength(2);
    expect(new Set(invoices.map((i) => i.number)).size).toBe(2);
    expect(invoices.reduce((s, i) => s + num(i.total), 0)).toBeCloseTo(300, 2);
  });
});

describe("A3. payment, refund and sales reports count every split payment once", () => {
  it("sales = collected for the outlet; a refunded share is a refund and a credit note, the order stays paid by the others", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 3 }], R); // 300 at the reports outlet
    const r = await splitOrder(cashier, o.id, { lines: [{ orderItemId: o.items[0].id, qty: 1 }] }, key("split"));
    const s1 = await payShare(o.id, 2, "CARD");
    await payShare(o.id, 2, "CASH", { tendered: 500 });
    await charge(r.order.id, { method: "UPI", amount: 100 });
    const owner = { ...sys, roles: ["OWNER"], orgRoles: ["OWNER"], isOrgWide: true };
    const svp = await runReport(prisma, owner, "SALES_VS_PAYMENTS", { outletId: R });
    expect(svp.rows[0]).toMatchObject({ orders: 2, sales: 300, collected: 300, difference: 0 });
    const pays = await runReport(prisma, owner, "PAYMENTS", { outletId: R });
    expect(pays.rows).toHaveLength(3);
    expect(pays.rows.reduce((s, x) => s + Number(x.amount), 0)).toBe(300); // the cash share counts 100, not the 500 handed over

    await refundPayment(manager, s1.payment.id, { amount: 100, reason: "card share reversed", idempotencyKey: key("rf") });
    await refundPayment(manager, s1.payment.id, { amount: 100, reason: "card share reversed", idempotencyKey: (await prisma.refund.findFirstOrThrow({ where: { paymentId: s1.payment.id } })).idempotencyKey! });
    expect(await prisma.refund.count({ where: { paymentId: s1.payment.id } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PAID"); // the other share still holds
    expect(await prisma.taxInvoice.count({ where: { orderId: o.id, kind: "CREDIT_NOTE" } })).toBe(1);
    const refunds = await runReport(prisma, owner, "REFUNDS", { outletId: R });
    expect(refunds.rows).toHaveLength(1);
    expect(Number(refunds.rows[0].amount)).toBe(100);
    const after = await runReport(prisma, owner, "SALES_VS_PAYMENTS", { outletId: R });
    expect(after.rows[0]).toMatchObject({ collected: 300, refunded: 100, netCollected: 200 });
    // A refunded share frees its number; the refund itself is not a new share.
    expect((await getPaymentAck(prisma, cashier, s1.payment.id)).payment.status).toBe("REFUNDED");
  });
});

describe("P1. restart in the middle of a split payment", () => {
  it("labels, the plan and an unconfirmed payment survive a restart; the unconfirmed one is confirmed, never charged again", async () => {
    const o = await sent([{ menuItemId: bowl, qty: 4 }]); // 400
    await payShare(o.id, 4, "CARD");
    const started = await createPayment(cashier, o.id, { method: "CASH", amount: 100, share: { index: 2, count: 4 }, idempotencyKey: key("restart") });
    await prisma.$disconnect(); // the app stops; the database file is all that remains
    const order = await getOrder(prisma, cashier, o.id);
    const pending = order.payments.filter((p) => p.status === "PENDING");
    expect(pending.map((p) => [p.id, p.shareIndex, p.shareCount])).toEqual([[started.id, 2, 4]]);
    // The plan is read back from the stored shares: still 4, and share 2 is next until the pending one is confirmed.
    expect(await getNextShare(cashier, o.id, { count: 4 })).toMatchObject({ index: 2, amount: "100.00" });
    await expect(getNextShare(cashier, o.id, { count: 3 })).rejects.toThrow(/4 equal shares/);
    await verifyPayment(cashier, started.id); // "Received — confirm"
    expect(await getNextShare(cashier, o.id, { count: 4 })).toMatchObject({ index: 3 });
    expect(await prisma.payment.count({ where: { orderId: o.id, status: "SUCCESS" } })).toBe(2);
  });
});

describe("regression: ordinary bills", () => {
  it("a whole-bill payment, a part payment then the rest, and a round added after a part payment behave as before", async () => {
    const o = await sent([{ menuItemId: dosa, qty: 1 }]);
    const total = await totalOf(o.id);
    const full = await charge(o.id, { method: "CASH", amount: total, idempotencyKey: key("plain") });
    expect(full.settled).toBe(true);
    expect(full.payment.shareIndex).toBeNull();
    expect(full.payment.tendered).toBeNull();

    const p = await sent([{ menuItemId: coffee, qty: 1 }]);
    await charge(p.id, { method: "UPI", amount: 20 });
    await addOrderRound(cashier, p.id, { items: [{ menuItemId: coffee, qty: 1 }], fire: true } as never, key("round"));
    const due = (await totalOf(p.id)) - 20;
    expect(due).toBeCloseTo(64, 2);
    const rest = await charge(p.id, { method: "CARD", amount: Math.round(due * 100) / 100 });
    expect(rest.settled).toBe(true);
    expect(await prisma.taxInvoice.count({ where: { orderId: p.id, kind: "INVOICE" } })).toBe(1);
  });
});
