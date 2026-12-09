/**
 * Must-do (support): a practice ("training") outlet, owner decision 2026-11-30. Orders there:
 *  - never reach a report across the organization's outlets (sales, GST, finance all choose outlets through
 *    authorizedOutletIds), while the training outlet's own report still shows them;
 *  - never move stock and never earn loyalty points;
 *  - never e-mail or message a guest;
 *  - and guests cannot order or ask for a table there.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import nodemailer from "nodemailer";
import { prisma } from "@/server/db/client";
import { systemContext, contextFromMemberships } from "@/server/auth/context";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { salesSummary, authorizedOutletIds } from "@/server/services/analytics";
import { consumeInventoryForOrder } from "@/server/services/orderConsumption";
import { awardOrderLoyaltyTx } from "@/server/services/loyalty";
import { queueBillEmail, TRAINING_NO_MESSAGES } from "@/server/services/messaging";
import { upsertIntegration } from "@/server/services/integrations";
import { setSmtpTestHooks } from "@/integrations/messaging/smtp";
import { num } from "@/domain/money";
import type { AccessContext } from "@/server/db/scope";
import { createOutlet, updateOutlet } from "@/server/services/masterData";
import { getOrderBill } from "@/server/services/bill";
import { printKot } from "@/server/services/printing";
import { receiptDoc, TRAINING_BAND } from "@/integrations/printer/escpos";

const RUN = Date.now().toString(36);
let orgId: string, real: string, practice: string, dosa: string, guestId: string;
let owner: AccessContext;

beforeAll(async () => {
  setSmtpTestHooks({
    resolve: async () => ["142.250.4.108"],
    transport: () => {
      const stream = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
      return { async sendMail(mail: Record<string, unknown>) { const info = (await stream.sendMail(mail)) as unknown as { messageId: string }; return { messageId: info.messageId }; }, async verify() { return true; } };
    },
  });
  orgId = (await prisma.organization.create({ data: { name: `Training Org ${RUN}` } })).id;
  real = (await prisma.outlet.create({ data: { organizationId: orgId, code: `RL${RUN}`, name: "Main", invoiceSeries: "MAIN" } })).id;
  practice = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TR${RUN}`, name: "Training", invoiceSeries: "TRN", isTraining: true } })).id;
  const sys = systemContext(orgId, [real, practice]);
  dosa = (await createMenuItem(sys, { name: `Dosa ${RUN}`, price: 100, taxPct: 5 })).id;
  guestId = (await prisma.customer.create({ data: { organizationId: orgId, name: "Asha", phone: "9876543210", email: "asha@example.com" } })).id;
  // The owner as buildAccessContext makes it: every outlet, and which of them are training outlets.
  owner = { ...contextFromMemberships({ id: `owner-${RUN}`, organizationId: orgId, isSuperAdmin: false }, [{ role: "OWNER", outletId: null }], [{ id: real, active: true }, { id: practice, active: true, isTraining: true }]) };
  await upsertIntegration(sys, { kind: "MESSAGING", provider: "smtp", mode: "LIVE", status: "CONNECTED", credentials: { host: "smtp.gmail.com", port: "465", secure: "true", user: "cafe@gmail.com", pass: "abcd efgh ijkl mnop", from: "Cafe <cafe@gmail.com>" }, config: { emailBill: true } } as never);
});
afterAll(() => setSmtpTestHooks(null));

async function paidOrder(outletId: string, customerId?: string) {
  const ctx = systemContext(orgId, [outletId]);
  const o = await placeOrder(ctx, { outletId, channel: "TAKEAWAY", submit: true, customerId, items: [{ menuItemId: dosa, qty: 2 }] });
  const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
  const p = await createPayment(ctx, o.id, { method: "CASH", amount: num(order.total) });
  await verifyPayment(ctx, p.id);
  await settleAfterCommit();
  return o.id;
}

describe("a training outlet", () => {
  it("the owner's context knows which outlets are for practice", () => {
    expect(owner.trainingOutletIds).toEqual([practice]);
    expect(authorizedOutletIds(owner, {})).toEqual([real]);
    expect(authorizedOutletIds(owner, { outletId: practice })).toEqual([practice]);
  });

  it("its sales stay out of the organization's report, and show in its own", async () => {
    await paidOrder(real);
    await paidOrder(practice);
    await paidOrder(practice);
    expect((await salesSummary(prisma, owner, {})).orders).toBe(1);
    expect((await salesSummary(prisma, owner, { outletId: practice })).orders).toBe(2);
  });

  it("a practice order never moves stock and never earns loyalty points", async () => {
    const id = await paidOrder(practice, guestId);
    const ctx = systemContext(orgId, [practice]);
    const r = await prisma.$transaction((tx) => consumeInventoryForOrder(tx as never, ctx, id));
    expect(r).toMatchObject({ consumed: false });
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).stockConsumed).toBe(true);
    expect(await prisma.inventoryLedger.count({ where: { organizationId: orgId, sourceRef: id } })).toBe(0);
    expect(await prisma.$transaction((tx) => awardOrderLoyaltyTx(tx as never, ctx, id))).toEqual({ status: "ZERO_POINTS", points: 0 });
    expect(await prisma.loyaltyTransaction.count({ where: { orderId: id } })).toBe(0);
  });

  it("a practice order never e-mails the guest; a real one still does", async () => {
    const practiceOrder = await paidOrder(practice, guestId);
    expect(await queueBillEmail(systemContext(orgId, [practice]), { orderId: practiceOrder })).toEqual({ status: "SKIPPED", reason: TRAINING_NO_MESSAGES });
    const realOrder = await paidOrder(real, guestId);
    expect((await queueBillEmail(systemContext(orgId, [real]), { orderId: realOrder })).status).not.toBe("SKIPPED");
  });
});

describe("what staff see at a training outlet", () => {
  it("an owner creates one; it can never be switched to a real outlet, or a real one to training", async () => {
    const o = await createOutlet(owner, { code: `TX${RUN}`, name: "Practice 2", isTraining: true });
    expect(o.isTraining).toBe(true);
    await updateOutlet(owner, o.id, { isTraining: false } as never);
    expect((await prisma.outlet.findUniqueOrThrow({ where: { id: o.id } })).isTraining).toBe(true);
    await updateOutlet(owner, real, { isTraining: true } as never);
    expect((await prisma.outlet.findUniqueOrThrow({ where: { id: real } })).isTraining).toBe(false);
  });

  it("its printed bill and kitchen ticket say TRAINING; a real outlet's do not", async () => {
    const practiceOrder = await paidOrder(practice);
    const ctx = systemContext(orgId, [practice]);
    const bill = await getOrderBill(prisma, ctx, practiceOrder);
    expect(bill.restaurant.training).toBe(true);
    const text = receiptDoc(bill, 42, { at: { date: "30/11/2026", time: "08:00 PM" } as never }).map((l) => l.text ?? "").join(String.fromCharCode(10));
    expect(text.indexOf(TRAINING_BAND)).toBeGreaterThan(-1);
    expect(text.lastIndexOf(TRAINING_BAND)).toBeGreaterThan(text.indexOf(TRAINING_BAND));

    await prisma.printer.create({ data: { organizationId: orgId, outletId: practice, name: "Practice pass", role: "KOT", transport: "SIMULATED", autoPrint: false } });
    const kot = await prisma.kot.findFirstOrThrow({ where: { orderId: practiceOrder } });
    await printKot(ctx, kot.id, {});
    expect((await prisma.printJob.findFirstOrThrow({ where: { sourceId: kot.id }, orderBy: { createdAt: "desc" } })).content).toContain(TRAINING_BAND);

    const realBill = await getOrderBill(prisma, systemContext(orgId, [real]), await paidOrder(real));
    expect(receiptDoc(realBill, 42, { at: { date: "30/11/2026", time: "08:00 PM" } as never }).some((l) => l.text === TRAINING_BAND)).toBe(false);
  });
});

