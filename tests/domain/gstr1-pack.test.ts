/** Month-end pack for the accountant: GSTR-1 shaped reports from issued invoices and credit notes. */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { getReport } from "@/server/services/reports";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { setOrderBuyer } from "@/server/services/invoicing";
import { createPayment, verifyPayment, refundPayment } from "@/server/services/payment";
import { gstinCheckChar } from "@/domain/gst";
import { makeEnv, uniq, type Env } from "./growthSupport";

const SELLER = "37BEIPM6097Q1ZF";
const buyerGstin = (() => { const f = "37AAACB2230M1Z"; return f + gstinCheckChar(f); })();
let env: Env;

async function sale(amount: number, opts: { buyer?: boolean; sac?: string } = {}) {
  const o = await createOrder(env.owner, { outletId: env.outletA, channel: "TAKEAWAY" });
  await addOrderItem(env.owner, o.id, { name: "Meal", qty: 1, unitPrice: amount, taxPct: 5 });
  if (opts.sac) await prisma.orderItem.updateMany({ where: { orderId: o.id }, data: { hsnSac: opts.sac } }); // the code comes from the menu item; set directly here
  if (opts.buyer) await setOrderBuyer(env.owner, o.id, { gstin: buyerGstin, name: "Acme Foods" });
  const total = Number((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total);
  const p = await createPayment(env.owner, o.id, { method: "UPI", amount: total });
  await verifyPayment(env.owner, p.id);
  return { orderId: o.id, paymentId: p.id, total };
}
const rows = async (id: string) => (await getReport(prisma, env.owner, id, { outletId: env.outletA })).rows as Record<string, unknown>[];

beforeAll(async () => {
  env = await makeEnv("Gstr");
  await prisma.outlet.update({ where: { id: env.outletA }, data: { gstin: SELLER } });
  await sale(100, { sac: "996331" });
  await sale(200, { sac: "996331" });
  const b2b = await sale(300, { buyer: true, sac: "996331" });
  await refundPayment(env.owner, b2b.paymentId, { amount: 105, reason: "wrong order", idempotencyKey: uniq() } as never);
});

describe("GSTR-1 pack", () => {
  it("B2B lists only invoices with a buyer GSTIN, by rate", async () => {
    const r = await rows("GSTR1_B2B");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ buyerGstin, rate: 5, taxable: 300, cgst: 7.5, sgst: 7.5, pos: "37" });
  });

  it("B2C is consumer sales grouped by place of supply and rate", async () => {
    const r = await rows("GSTR1_B2C");
    expect(r).toEqual([{ pos: "37", rate: 5, taxable: 300, cgst: 7.5, sgst: 7.5, igst: 0 }]);
  });

  it("the refund is a credit note against the B2B invoice, taxable and tax in proportion", async () => {
    const r = await rows("GSTR1_CREDIT_NOTES");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ buyerGstin, taxable: 100, cgst: 2.5, sgst: 2.5, reason: "wrong order" });
    expect(String(r[0].against)).toMatch(/\/00003$/);
  });

  it("the HSN summary is net of the credit note", async () => {
    const r = await rows("GSTR1_HSN");
    expect(r).toEqual([{ hsn: "996331", rate: 5, invoices: 3, taxable: 500, cgst: 12.5, sgst: 12.5, igst: 0, totalValue: 525 }]);
  });

  it("invoices issued before a GSTIN was set are not in the filing pack", async () => {
    await prisma.outlet.update({ where: { id: env.outletA }, data: { gstin: null } });
    await prisma.organization.update({ where: { id: env.orgId }, data: { gstin: null } });
    await sale(50);
    expect((await rows("GSTR1_B2C"))[0]).toMatchObject({ taxable: 300 });
  });
});
