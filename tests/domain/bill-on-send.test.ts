/**
 * "KOT & Print" (Owner, 2026-11-22): the bill prints with the kitchen ticket when the order is sent, on receipt printers
 * with autoBill (printing.autoPrintBillOnSend, called by integrationHooks.afterKotsCreated after the commit). Called
 * directly here, as the hook does, so each assertion sees its own jobs.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { addOrderRound, placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { createMenuItem } from "@/server/services/menu";
import { autoPrintBillOnSend, createPrinter, printReceipt, updatePrinter } from "@/server/services/printing";
import { settleAfterCommit } from "@/server/services/afterCommit";

const RUN = Date.now().toString(36);
let orgId: string, A: string, OFF: string, sys: AccessContext, dosa: string, printerA: string;

const billJobs = (orderId: string) => prisma.printJob.findMany({ where: { organizationId: orgId, sourceType: "Order", sourceId: orderId, kind: "RECEIPT" }, orderBy: { createdAt: "asc" } });
const send = (outletId: string, qty = 1) => placeOrder(sys, { outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dosa, qty }] });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `KOT&Print ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `KPA${RUN}`, name: "With bill printer" } })).id;
  OFF = (await prisma.outlet.create({ data: { organizationId: orgId, code: `KPO${RUN}`, name: "Bill printer, tick off" } })).id;
  sys = systemContext(orgId, [A, OFF]);
  dosa = (await createMenuItem(sys, { name: `Dosa ${RUN}`, price: 100, taxPct: 0 })).id;
  printerA = (await createPrinter(sys, { outletId: A, name: `EPSON ${RUN}`, role: "BOTH", transport: "SIMULATED" })).id;
  await createPrinter(sys, { outletId: OFF, name: `EPSON off ${RUN}`, role: "BOTH", transport: "SIMULATED", autoBill: false });
});

afterAll(async () => { await prisma.$disconnect(); });

describe("bill at Send to kitchen", () => {
  it("new bill printers have it on (the Owner's choice)", async () => {
    expect((await prisma.printer.findUniqueOrThrow({ where: { id: printerA } })).autoBill).toBe(true);
  });

  it("sending prints one bill; the hook running twice prints nothing more", async () => {
    const o = await send(A);
    expect(await autoPrintBillOnSend(sys, o.id)).toBe(1);
    expect(await autoPrintBillOnSend(sys, o.id)).toBe(0);
    const jobs = await billJobs(o.id);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].dedupeKey).toBe(`bill:${o.id}:${printerA}:0.00:100.00`);
  });

  it("pressing Print bill afterwards says 'already printed' instead of a second paper", async () => {
    const o = await send(A);
    await autoPrintBillOnSend(sys, o.id);
    const r = await printReceipt(sys, o.id);
    expect(r.duplicate).toBe(true);
    expect(await billJobs(o.id)).toHaveLength(1);
  });

  it("sending more food prints the updated bill", async () => {
    const o = await send(A);
    await autoPrintBillOnSend(sys, o.id);
    await addOrderRound(sys, o.id, { items: [{ menuItemId: dosa, qty: 1 }], fire: true });
    expect(await autoPrintBillOnSend(sys, o.id)).toBe(1);
    const keys = (await billJobs(o.id)).map((j) => j.dedupeKey);
    expect(keys).toEqual([`bill:${o.id}:${printerA}:0.00:100.00`, `bill:${o.id}:${printerA}:0.00:200.00`]);
  });

  it("a printer with the tick off prints no bill on send", async () => {
    const o = await send(OFF);
    expect(await autoPrintBillOnSend(sys, o.id)).toBe(0);
    expect(await billJobs(o.id)).toHaveLength(0);
  });

  it("an order already paid prints no proforma bill (its receipt prints at payment instead)", async () => {
    const o = await send(A);
    // Sending runs the real after-commit hook in the background (it prints this order's bill, still unpaid). Let it
    // finish before paying, as it does at the till: under a loaded test run it otherwise interleaved with the payment.
    await settleAfterCommit();
    const p = await createPayment(sys, o.id, { method: "CASH", amount: 100 });
    await verifyPayment(sys, p.id);
    const before = (await billJobs(o.id)).length;
    expect(await autoPrintBillOnSend(sys, o.id)).toBe(0);
    expect((await billJobs(o.id)).length).toBe(before);
  });

  it("the tick can be switched off per printer", async () => {
    const r = await updatePrinter(sys, printerA, { autoBill: false });
    expect(r.autoBill).toBe(false);
    const o = await send(A);
    expect(await autoPrintBillOnSend(sys, o.id)).toBe(0);
    await updatePrinter(sys, printerA, { autoBill: true });
  });
});
