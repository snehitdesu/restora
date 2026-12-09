/** Buyer name, GSTIN and address on the invoice (B2B), and the note for a large bill to an unregistered buyer. */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { setOrderBuyer, LARGE_BILL_BUYER_DETAILS } from "@/server/services/invoicing";
import { createPayment, verifyPayment, refundPayment } from "@/server/services/payment";
import { getOrderBill } from "@/server/services/bill";
import { gstinCheckChar } from "@/domain/gst";
import { makeEnv, uniq, type Env } from "./growthSupport";

const buyerGstin = (() => { const f = "37AAACB2230M1Z"; return f + gstinCheckChar(f); })();
let env: Env;

async function sale(amount: number, buyer?: { gstin?: string; name?: string; address?: string }) {
  const o = await createOrder(env.owner, { outletId: env.outletA, channel: "TAKEAWAY" });
  await addOrderItem(env.owner, o.id, { name: "Banquet", qty: 1, unitPrice: amount, taxPct: 5 });
  if (buyer) await setOrderBuyer(env.owner, o.id, buyer);
  const total = Number((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total);
  const p = await createPayment(env.owner, o.id, { method: "UPI", amount: total });
  await verifyPayment(env.owner, p.id);
  return { orderId: o.id, paymentId: p.id };
}
const missing = () => prisma.notification.findMany({ where: { organizationId: env.orgId, type: "BUYER_DETAILS_MISSING" } });

beforeAll(async () => {
  env = await makeEnv("Buyer");
  await prisma.outlet.update({ where: { id: env.outletA }, data: { gstin: "37BEIPM6097Q1ZF" } });
});

describe("buyer details", () => {
  it("a company's GSTIN, name and address go on the invoice, its credit note and the bill", async () => {
    const { orderId, paymentId } = await sale(1000, { gstin: buyerGstin, name: "Acme Foods", address: "12 Market Road, Guntur" });
    const inv = await prisma.taxInvoice.findFirstOrThrow({ where: { orderId, kind: "INVOICE" } });
    expect(inv).toMatchObject({ buyerGstin, buyerName: "Acme Foods", buyerAddress: "12 Market Road, Guntur" });
    await refundPayment(env.owner, paymentId, { amount: 105, reason: "short order", idempotencyKey: uniq() } as never);
    expect((await prisma.taxInvoice.findFirstOrThrow({ where: { orderId, kind: "CREDIT_NOTE" } })).buyerAddress).toBe("12 Market Road, Guntur");
    const bill = await getOrderBill(prisma, env.owner, orderId);
    expect(bill.invoice).toMatchObject({ buyerGstin, buyerName: "Acme Foods", buyerAddress: "12 Market Road, Guntur" });
  });

  it("the address is not copied into the audit history (personal data), only that one is held", async () => {
    const o = await createOrder(env.owner, { outletId: env.outletA, channel: "TAKEAWAY" });
    await setOrderBuyer(env.owner, o.id, { name: "Walk-in Co", address: "Secret Street 9" });
    const rows = await prisma.auditLog.findMany({ where: { entityId: o.id, entityType: "Order", action: "UPDATE" } });
    expect(rows.map((r) => r.after).join(" ")).not.toContain("Secret Street");
    expect(rows.map((r) => r.after).join(" ")).toContain("hasAddress");
  });

  it(`a bill of ${LARGE_BILL_BUYER_DETAILS} or more to an unregistered buyer without name and address tells finance; small bills and complete ones do not`, async () => {
    await sale(1000);
    await sale(60000, { name: "Big Spender", address: "1 Hill Road" });
    expect(await missing()).toHaveLength(0);
    await sale(60000);
    const n = await missing();
    expect(n).toHaveLength(1);
    expect(n[0].title).toMatch(/needs the buyer's name and address/);
  });
});
