/**
 * Day sales summary (services/daySummary.ts, Owner request 2026-11-22) through the real order, payment, refund and
 * cancel services, and its printed form (escpos.daySummaryDoc) on the receipt printer (printing.printDaySummary).
 *
 * Today at the outlet (GST-registered, 5% items):
 *   O1 DINE_IN, 2 covers: 2 Dosa (100) + 1 Chai (20) = 220 + tax 11 = 231, paid CASH 231.
 *   O2 TAKEAWAY: 1 Chai = 20 + tax 1 = 21, paid UPI 21, refunded 21 in full.
 *   O3 TAKEAWAY: 1 Dosa = 105, open (not paid).
 *   O4 TAKEAWAY: 1 Chai, cancelled.
 * Gross 240, discounts 0, refunds 21 (ex-tax 20), net 220, tax 12, revenue 231 + 21 - 21 = 231.
 * Payments: CASH 1 / 231; UPI 1 / 21 collected, 21 refunded. Net payments 231.
 * Metrics: 2 sales, average 240 / 2 = 120; 3 people, 240 / 3 = 80. Tax by rate: 5% -> CGST 6, SGST 6 (invoices 220 + 20).
 * Open: 1 order, 105, paid 0, balance 105. Cancelled: 1, 21. Channels: DINE_IN 1 / 220, TAKEAWAY 1 / 20.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { contextFromMemberships, systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { ForbiddenError } from "@/server/db/scope";
import { createMenuCategory, createMenuItem } from "@/server/services/menu";
import { cancelOrder, placeOrder } from "@/server/services/orders";
import { createPayment, refundPayment, verifyPayment } from "@/server/services/payment";
import { createPrinter, printDaySummary } from "@/server/services/printing";
import { daySalesSummary } from "@/server/services/daySummary";
import { daySummaryDoc, plain } from "@/integrations/printer/escpos";

const RUN = Date.now().toString(36);
let orgId: string, A: string, sys: AccessContext, dosa: string, chai: string;

async function pay(orderId: string, method: "CASH" | "UPI", amount: number) {
  const p = await createPayment(sys, orderId, { method, amount });
  await verifyPayment(sys, p.id);
  return p.id;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Day sum ${RUN}`, legalName: "Day Sum Foods Pvt Ltd", timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DS${RUN}`, name: "Puzzle Bistro", address: "Neerukonda", gstin: "36ABCDE1234F1Z1", invoiceSeries: "DSA", timezone: "Asia/Kolkata" } })).id;
  sys = systemContext(orgId, [A]);
  const mains = (await createMenuCategory(sys, { name: `Mains ${RUN}` })).id;
  const drinks = (await createMenuCategory(sys, { name: `Drinks ${RUN}` })).id;
  dosa = (await createMenuItem(sys, { name: `Dosa ${RUN}`, price: 100, taxPct: 5, categoryId: mains })).id;
  chai = (await createMenuItem(sys, { name: `Chai ${RUN}`, price: 20, taxPct: 5, categoryId: drinks })).id;

  const o1 = await placeOrder(sys, { outletId: A, channel: "DINE_IN", covers: 2, submit: true, items: [{ menuItemId: dosa, qty: 2 }, { menuItemId: chai, qty: 1 }] });
  await pay(o1.id, "CASH", 231);
  const o2 = await placeOrder(sys, { outletId: A, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: chai, qty: 1 }] });
  const p2 = await pay(o2.id, "UPI", 21);
  await refundPayment(sys, p2, { amount: 21, reason: "Wrong order" });
  await placeOrder(sys, { outletId: A, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dosa, qty: 1 }] });
  const o4 = await placeOrder(sys, { outletId: A, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: chai, qty: 1 }] });
  await cancelOrder(sys, o4.id, "Guest left");
});

afterAll(async () => { await prisma.$disconnect(); });

describe("day sales summary: figures", () => {
  it("sales, payments, metrics, open, cancelled and channels match the hand-computed day", async () => {
    const s = await daySalesSummary(prisma, sys, { outletId: A });
    expect(s.outlet).toMatchObject({ id: A, name: "Puzzle Bistro", address: "Neerukonda" });
    expect(s.sales).toEqual({ orders: 2, covers: 3, grossSales: 240, discounts: 0, refunds: 21, refundsExTax: 20, netSales: 220, taxes: 12, revenue: 231 });
    expect(s.payments).toEqual([
      { method: "CASH", count: 1, collected: 231, refunded: 0, net: 231 },
      { method: "UPI", count: 1, collected: 21, refunded: 21, net: 0 },
    ]);
    expect(s.paymentsTotal).toBe(231);
    expect(s.metrics).toEqual({ sales: 2, averageSale: 120, people: 3, averagePerPerson: 80 });
    expect(s.open).toEqual({ orders: 1, total: 105, paid: 0, balance: 105 });
    expect(s.cancelled).toEqual({ orders: 1, value: 21 });
    expect(s.complimentary).toEqual({ bills: 0, value: 0 });
    expect(s.channels).toEqual([{ channel: "DINE_IN", orders: 1, netAmount: 220 }, { channel: "TAKEAWAY", orders: 1, netAmount: 20 }]);
    expect(s.taxes).toEqual([{ ratePct: 5, cgst: 6, sgst: 6, igst: 0, unclassified: 0, total: 12 }]);
  });

  it("net sales by category add up to the day's net sales", async () => {
    const s = await daySalesSummary(prisma, sys, { outletId: A });
    const byName = Object.fromEntries(s.categories.map((c) => [c.category, c.netSales]));
    expect(byName[`Mains ${RUN}`]).toBe(200);
    expect(byName[`Drinks ${RUN}`]).toBe(20);
    expect(s.categories.reduce((a, c) => a + c.netSales, 0)).toBe(s.sales.netSales);
  });

  it("a day with nothing recorded is all zeros with no averages, never invented", async () => {
    const s = await daySalesSummary(prisma, sys, { outletId: A, businessDate: "2026-01-01" });
    expect(s.businessDate).toBe("2026-01-01");
    expect(s.sales.orders).toBe(0);
    expect(s.metrics).toEqual({ sales: 0, averageSale: null, people: 0, averagePerPerson: null });
    expect(s.categories).toEqual([]);
    expect(s.taxes).toEqual([]);
  });

  it("needs reports.view at the outlet", async () => {
    const as = (role: string) => contextFromMemberships({ id: "u", organizationId: orgId, isSuperAdmin: false }, [{ role, outletId: A }], [{ id: A, active: true }]);
    await expect(daySalesSummary(prisma, as("CASHIER"), { outletId: A })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(daySalesSummary(prisma, as("MANAGER"), { outletId: A })).resolves.toMatchObject({ sales: { orders: 2 } });
  });
});

describe("day sales summary: printed", () => {
  it("every section prints, bold, within the roll at 32 / 42 / 48 columns", async () => {
    const s = await daySalesSummary(prisma, sys, { outletId: A });
    for (const w of [32, 42, 48]) {
      const doc = daySummaryDoc(s, w, { printedAt: { date: "22/11/2026", time: "11:30 PM" } });
      for (const l of doc) {
        expect((l.text ?? "").length * (l.big ? 2 : 1), `"${l.text}" on ${w}`).toBeLessThanOrEqual(w);
        expect(l.bold, `"${l.text}"`).toBe(true);
      }
      const t = plain(doc).replace(/\s+/g, " ");
      for (const sec of ["SALES SUMMARY", "Net Sale Summary", "Tax Summary", "Payment Summary", "Sale Metrics", "Complimentary and Cancelled", "Channel Summary", "END OF SUMMARY"]) expect(t).toContain(sec);
      for (const v of ["Gross Sales 240.00", "Net Sales 220.00", "Total Revenue 231.00", "CGST 2.5% 6.00", "SGST 2.5% 6.00", "Cash (1) 231.00", "UPI refunded -21.00", "No. of Sales 2", "Avg Sale (ex-tax) 120.00", "No. of Open Orders 1", "Open Order Balance 105.00", "Cancelled Orders 1", "Dine-in (1) 220.00"]) expect(t).toContain(v);
    }
  });

  it("prints on the receipt printer as a REPORT job, every press a new print; no printer is a clear refusal", async () => {
    await expect(printDaySummary(sys, { outletId: A })).rejects.toThrow(/No receipt printer/);
    await createPrinter(sys, { outletId: A, name: `Counter ${RUN}`, role: "RECEIPT", transport: "SIMULATED" });
    const first = await printDaySummary(sys, { outletId: A });
    const again = await printDaySummary(sys, { outletId: A });
    expect(first).toMatchObject({ kind: "REPORT", status: "SIMULATED", duplicate: false });
    expect(again.id).not.toBe(first.id);
    const job = await prisma.printJob.findUniqueOrThrow({ where: { id: first.id } });
    expect(job.sourceType).toBe("DaySummary");
    expect(job.content).toContain("SALES SUMMARY");
    expect(job.content).toContain("Total Revenue");
  });
});
