/** Default restaurant SAC on invoice lines, and the warning for a credit note past its legal time limit. */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { createPayment, verifyPayment, refundPayment } from "@/server/services/payment";
import { DEFAULT_RESTAURANT_SAC, creditNoteDeadline } from "@/domain/gst";
import { makeEnv, uniq, type Env } from "./growthSupport";

let env: Env;
async function paid(amount: number) {
  const o = await createOrder(env.owner, { outletId: env.outletA, channel: "TAKEAWAY" });
  await addOrderItem(env.owner, o.id, { name: "Meal", qty: 1, unitPrice: amount, taxPct: 5 });
  const total = Number((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total);
  const p = await createPayment(env.owner, o.id, { method: "UPI", amount: total });
  await verifyPayment(env.owner, p.id);
  return { orderId: o.id, paymentId: p.id };
}
const notes = (type: string) => prisma.notification.findMany({ where: { organizationId: env.orgId, type } });

beforeAll(async () => {
  env = await makeEnv("SacLate");
  await prisma.outlet.update({ where: { id: env.outletA }, data: { gstin: "37BEIPM6097Q1ZF" } });
});

describe("credit note deadline", () => {
  it("is 30 November after the financial year ends", () => {
    expect(creditNoteDeadline("2026-27")).toBe("2027-11-30");
    expect(creditNoteDeadline("2025-26")).toBe("2026-11-30");
  });
});

describe("default SAC", () => {
  it("an invoice line whose item has no code carries the restaurant SAC", async () => {
    const { orderId } = await paid(100);
    const inv = await prisma.taxInvoice.findFirstOrThrow({ where: { orderId }, include: { lines: true } });
    expect(inv.lines.map((l) => l.hsnSac)).toEqual([DEFAULT_RESTAURANT_SAC]);
  });
});

describe("late credit note", () => {
  it("a refund within the time limit raises no warning", async () => {
    const { paymentId } = await paid(100);
    await refundPayment(env.owner, paymentId, { amount: 50, reason: "cold", idempotencyKey: uniq() } as never);
    expect(await notes("LATE_CREDIT_NOTE")).toHaveLength(0);
  });

  it("a refund after it still issues the credit note, flagged on the audit row and told to finance", async () => {
    const { orderId, paymentId } = await paid(200);
    await prisma.taxInvoice.updateMany({ where: { orderId }, data: { fiscalYear: "2024-25" } });
    await refundPayment(env.owner, paymentId, { amount: 100, reason: "late complaint", idempotencyKey: uniq() } as never);
    const cn = await prisma.taxInvoice.findFirstOrThrow({ where: { orderId, kind: "CREDIT_NOTE" } });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: cn.id, entityType: "TaxInvoice" } });
    expect(JSON.parse(audit.after ?? "{}")).toMatchObject({ kind: "CREDIT_NOTE", lateAfter: "2025-11-30" });
    const n = await notes("LATE_CREDIT_NOTE");
    expect(n).toHaveLength(1);
    expect(n[0].title).toContain(cn.number);
  });
});
