/**
 * Service, packaging and delivery charges (owner 2026-12-01; services/orderCharges.ts) against the real services and
 * database. The invariant: a charge is an ordinary priced line, so the order total, the bill, the tax invoice, the
 * GSTR-1 rows and the credit note all agree; the order discount is shared by the dishes only; service charge is never
 * on by default; and a charge never reaches the kitchen, stock or the item reports. An outlet with no charges prices
 * exactly as before.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { ForbiddenError, ValidationError } from "@/server/db/scope";
import { addOrderItem, applyDiscount, calculateOrderTotals, createOrder, removeOrderItem, submitOrder } from "@/server/services/orders";
import { splitOrder } from "@/server/services/orderOps";
import { chargeAmount, chargeIsOn, listOutletCharges, saveOutletCharge, setOrderCharge } from "@/server/services/orderCharges";
import { createPayment, verifyPayment, refundPayment } from "@/server/services/payment";
import { getOrderInvoices } from "@/server/services/invoicing";
import { getOrderBill } from "@/server/services/bill";
import { itemSales } from "@/server/services/analytics";
import { getReport } from "@/server/services/reports";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { makeEnv, uniq, type Env } from "./growthSupport";

const SELLER = "37BEIPM6097Q1ZF";
let env: Env;
const n = (v: unknown) => Number(v);

const order = (id: string) => prisma.order.findUniqueOrThrow({ where: { id }, include: { items: true } });
const charges = async (id: string) => (await order(id)).items.filter((i) => i.kind === "CHARGE").map((i) => [i.chargeKind, n(i.unitPrice), n(i.taxPct)]);

async function pay(orderId: string) {
  const total = n((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).total);
  const p = await createPayment(env.owner, orderId, { method: "UPI", amount: total });
  await verifyPayment(env.owner, p.id);
  await settleAfterCommit();
  return { paymentId: p.id, total };
}

beforeAll(async () => {
  env = await makeEnv("Chg");
  await prisma.outlet.update({ where: { id: env.outletA }, data: { gstin: SELLER } });
  await saveOutletCharge(env.owner, env.outletA, { kind: "SERVICE", mode: "PERCENT", value: 10, taxPct: 5, channels: ["DINE_IN", "TAKEAWAY"] });
  await saveOutletCharge(env.owner, env.outletA, { kind: "PACKAGING", mode: "FIXED", value: 20, taxPct: 18, channels: ["TAKEAWAY", "DELIVERY"], auto: true });
}, 60000);
afterAll(async () => { await prisma.$disconnect(); });

describe("the rules (pure)", () => {
  const service = { kind: "SERVICE", label: "Service charge", mode: "PERCENT", value: 10, taxPct: 5, hsnSac: null, channels: "DINE_IN,TAKEAWAY", auto: false, active: true };
  const packaging = { ...service, kind: "PACKAGING", label: "Packaging charge", mode: "FIXED", value: 20, channels: "TAKEAWAY,DELIVERY", auto: true };
  const staff = { channel: "TAKEAWAY", source: "POS" };

  it("service charge is never on by default, only when the till says so; packaging follows the outlet's order types", () => {
    expect(chargeIsOn(service, staff, {})).toBe(false);
    expect(chargeIsOn(service, staff, { SERVICE: true })).toBe(true);
    expect(chargeIsOn(service, { channel: "DELIVERY", source: "POS" }, { SERVICE: true })).toBe(false); // not offered on delivery
    expect(chargeIsOn(packaging, staff, {})).toBe(true);
    expect(chargeIsOn(packaging, staff, { PACKAGING: false })).toBe(false);
    expect(chargeIsOn(packaging, { channel: "DINE_IN", source: "POS" }, {})).toBe(false);
  });

  it("a guest's own order gets no automatic charge; an aggregator's order gets none at all", () => {
    expect(chargeIsOn(packaging, { channel: "ONLINE", source: "ONLINE" }, {})).toBe(false);
    expect(chargeIsOn(packaging, { channel: "TAKEAWAY", source: "ZOMATO" }, { PACKAGING: true })).toBe(false);
  });

  it("a percentage of the dishes after discount, or a fixed amount; nothing on a bill without dishes", () => {
    expect(n(chargeAmount(service, 333.33))).toBe(33.33);
    expect(n(chargeAmount(packaging, 333.33))).toBe(20);
    expect(n(chargeAmount(packaging, 0))).toBe(0);
  });

  it("the order discount is shared by the dishes only; with no charge line the pricing is exactly as before", () => {
    const dishes = [{ qty: 1, unitPrice: 300, taxPct: 5 }, { qty: 1, unitPrice: 100, taxPct: 12 }];
    const before = calculateOrderTotals(dishes, 40);
    const withCharge = calculateOrderTotals([...dishes, { qty: 1, unitPrice: 20, taxPct: 18, charge: true }], 40);
    expect(n(withCharge.total)).toBeCloseTo(n(before.total) + 20 + 3.6, 2);
    expect(withCharge.byRate.find((r) => n(r.ratePct) === 18)).toMatchObject({ taxable: expect.anything() });
    expect(n(withCharge.byRate.find((r) => n(r.ratePct) === 18)!.taxable)).toBe(20);
    expect(() => calculateOrderTotals([{ qty: 1, unitPrice: 10, taxPct: 5 }, { qty: 1, unitPrice: 50, taxPct: 5, charge: true }], 20)).toThrow(/exceeds subtotal/);
  });
});

describe("a takeaway bill with a discount, service charge and packaging", () => {
  let orderId: string;

  it("packaging is on by itself; service charge only when added; both follow the dishes and the discount", async () => {
    const o = await createOrder(env.owner, { outletId: env.outletA, channel: "TAKEAWAY" });
    orderId = o.id;
    await addOrderItem(env.owner, orderId, { name: "Biryani", qty: 1, unitPrice: 300, taxPct: 5 });
    expect(await charges(orderId)).toEqual([["PACKAGING", 20, 18]]);
    await addOrderItem(env.owner, orderId, { name: "Lassi", qty: 1, unitPrice: 100, taxPct: 12 });
    await applyDiscount(env.owner, orderId, 40);
    await setOrderCharge(env.owner, orderId, { kind: "SERVICE", on: true });
    // Service charge: 10% of (400 − 40) = 36.
    expect((await charges(orderId)).sort()).toEqual([["PACKAGING", 20, 18], ["SERVICE", 36, 5]]);
    const o2 = await order(orderId);
    // subtotal = dishes 400 + charges 56; tax: 5% on (270 + 36) + 12% on 90 + 18% on 20 = 15.30 + 10.80 + 3.60.
    expect([n(o2.subtotal), n(o2.discount), n(o2.tax), n(o2.total)]).toEqual([456, 40, 29.7, 445.7]);
  });

  it("the bill shows the dishes, then the discount, then each charge; its numbers add up to the total", async () => {
    const bill = await getOrderBill(prisma, env.owner, orderId);
    expect(bill.lines.map((l) => l.name)).toEqual(["Biryani", "Lassi"]);
    expect(bill.subtotal).toBe("400.00");
    expect(bill.charges?.map((c) => [c.name, c.amount]).sort()).toEqual([["Packaging charge", "20.00"], ["Service charge", "36.00"]]);
    const charged = bill.charges!.reduce((a, c) => a + n(c.amount), 0);
    expect(n(bill.subtotal) - n(bill.discount) + charged + n(bill.tax)).toBeCloseTo(n(bill.total), 2);
  });

  it("charges never go to the kitchen, and a charge line cannot be changed as an item", async () => {
    await submitOrder(env.owner, orderId);
    const kotLines = await prisma.kotItem.findMany({ where: { kot: { orderId } }, select: { name: true } });
    expect(kotLines.map((k) => k.name).sort()).toEqual(["Biryani", "Lassi"]);
    const line = (await order(orderId)).items.find((i) => i.kind === "CHARGE")!;
    await expect(removeOrderItem(env.owner, line.id)).rejects.toThrow(/Charges on the bill/);
  });

  it("the invoice equals the order: per-rate lines with the restaurant SAC, taxable + tax = total", async () => {
    const { total } = await pay(orderId);
    const [inv] = (await getOrderInvoices(prisma, orderId)).filter((i) => i.kind === "INVOICE");
    expect(n(inv.total)).toBe(total);
    const lines = inv.lines.map((l) => [n(l.ratePct), l.hsnSac, n(l.taxableValue), n(l.cgst) + n(l.sgst)]);
    expect(lines).toEqual([[5, "996331", 306, 15.3], [12, "996331", 90, 10.8], [18, "996331", 20, 3.6]]);
    const sum = inv.lines.reduce((a, l) => a + n(l.taxableValue) + n(l.cgst) + n(l.sgst) + n(l.igst) + n(l.unclassifiedTax), 0);
    expect(sum).toBeCloseTo(total, 2);
  });

  it("GSTR-1 B2C and HSN rows add up to the invoice; a full refund's credit note nets it to zero", async () => {
    const rows = async (id: string) => (await getReport(prisma, env.owner, id, { outletId: env.outletA })).rows as Record<string, number>[];
    const b2c = await rows("GSTR1_B2C");
    expect(b2c.reduce((a, r) => a + r.taxable, 0)).toBeCloseTo(416, 2);
    expect(b2c.reduce((a, r) => a + r.cgst + r.sgst + r.igst, 0)).toBeCloseTo(29.7, 2);
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId, status: "SUCCESS" } });
    await refundPayment(env.owner, payment.id, { amount: 445.7, reason: "guest left", idempotencyKey: uniq() } as never);
    const hsn = await rows("GSTR1_HSN");
    expect(hsn.reduce((a, r) => a + r.taxable, 0)).toBeCloseTo(0, 2);
    expect(hsn.reduce((a, r) => a + r.cgst + r.sgst, 0)).toBeCloseTo(0, 2);
  });

  it("charges are not dishes in item sales", async () => {
    const rows = await itemSales(prisma, env.owner, { outletId: env.outletA } as never);
    expect(rows.map((r) => r.name)).not.toContain("Packaging charge");
    expect(rows.map((r) => r.name)).not.toContain("Service charge");
  });
});

describe("the till's choices", () => {
  it("service charge is refused where the outlet does not offer it, and can be taken off again; a paid bill is closed", async () => {
    const o = await createOrder(env.owner, { outletId: env.outletA, channel: "DELIVERY" });
    await addOrderItem(env.owner, o.id, { name: "Thali", qty: 2, unitPrice: 150, taxPct: 5 });
    await expect(setOrderCharge(env.owner, o.id, { kind: "SERVICE", on: true })).rejects.toThrow(/not offered/);
    await setOrderCharge(env.owner, o.id, { kind: "PACKAGING", on: false });
    expect(await charges(o.id)).toEqual([]);
    const audit = await prisma.auditLog.findFirst({ where: { entityId: o.id, entityType: "Order" }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(String(audit?.after))).toMatchObject({ PACKAGING: false });
    await pay(o.id);
    await expect(setOrderCharge(env.owner, o.id, { kind: "PACKAGING", on: true })).rejects.toThrow(/closed/);
  });

  it("splitting a bill never moves a charge: each bill carries its own, under the same choices", async () => {
    const o = await createOrder(env.owner, { outletId: env.outletA, channel: "TAKEAWAY" });
    const a = await addOrderItem(env.owner, o.id, { name: "Dosa", qty: 1, unitPrice: 120, taxPct: 5 });
    await addOrderItem(env.owner, o.id, { name: "Idli", qty: 1, unitPrice: 80, taxPct: 5 });
    await setOrderCharge(env.owner, o.id, { kind: "SERVICE", on: true });
    const chargeLine = (await order(o.id)).items.find((i) => i.kind === "CHARGE")!;
    await expect(splitOrder(env.owner, o.id, { lines: [{ orderItemId: chargeLine.id }] } as never, uniq())).rejects.toThrow(/each bill carries its own/);
    const dosaId = (a as { id?: string }).id ?? (await order(o.id)).items.find((i) => i.name === "Dosa")!.id;
    const r = await splitOrder(env.owner, o.id, { lines: [{ orderItemId: dosaId }] } as never, uniq());
    expect((await charges(o.id)).sort()).toEqual([["PACKAGING", 20, 18], ["SERVICE", 8, 5]]);
    expect((await charges(r.order.id)).sort()).toEqual([["PACKAGING", 20, 18], ["SERVICE", 12, 5]]);
  });
});

describe("an outlet without charges, and who sets them", () => {
  it("bills at an outlet with no charges carry no charge line and price as before", async () => {
    const o = await createOrder(env.owner, { outletId: env.outletB, channel: "TAKEAWAY" });
    await addOrderItem(env.owner, o.id, { name: "Tea", qty: 2, unitPrice: 20, taxPct: 5 });
    const row = await order(o.id);
    expect(row.items.every((i) => i.kind === "ITEM")).toBe(true);
    expect([n(row.subtotal), n(row.tax), n(row.total)]).toEqual([40, 2, 42]);
  });

  it("only the Owner or an Admin sets charges; service charge can never be automatic; a percentage is at most 25", async () => {
    await expect(saveOutletCharge(env.manager, env.outletA, { kind: "DELIVERY", mode: "FIXED", value: 30, channels: ["DELIVERY"] })).rejects.toThrow(ForbiddenError);
    await expect(saveOutletCharge(env.owner, env.outletA, { kind: "SERVICE", mode: "PERCENT", value: 10, channels: ["DINE_IN"], auto: true })).rejects.toThrow(/cannot be added automatically/);
    await expect(saveOutletCharge(env.owner, env.outletA, { kind: "DELIVERY", mode: "PERCENT", value: 30, channels: ["DELIVERY"] })).rejects.toThrow(ValidationError);
    const list = await listOutletCharges(prisma, env.manager, env.outletA);
    expect(list.map((c) => [c.kind, c.mode, c.value, c.auto])).toEqual([["PACKAGING", "FIXED", "20.00", true], ["SERVICE", "PERCENT", "10.00", false]]);
  });
});
