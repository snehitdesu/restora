/**
 * BUG-01 — one clock per comparison in the money and stock paths.
 *
 * Prisma fills @default(now()) in its query engine from the precise OS clock; Node's Date.now() on Windows runs a few
 * milliseconds behind it (docs/production-hardening/rc5-release-qualification.md, F9/F10). Any check or read that
 * compares an engine-stamped column with a JavaScript "now" can see time go backwards. These tests hold the JavaScript
 * clock 5 s behind AND 5 s ahead of the engine's (only Date is faked; the engine keeps the real clock), so a mixed
 * comparison fails deterministically in one direction or the other, and a fixed path passes in both.
 *
 * Paths: cash-drawer expected cash (close and pay-out), petty cash / petty-cash expenses / expense voids (day check vs
 * stamp, and a closed day's figures), stock on hand at "now" for reorder (receipt and correction), stock ageing, and the
 * vendor price-change insight.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { openCashDrawer, closeCashDrawer, recordDrawerMovement, recordPettyCash, createExpense, voidExpense, saveDailyReconciliation } from "@/server/services/finance";
import { getMoneyDesk, declareSales, closeDay } from "@/server/services/moneyDesk";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { createPayment, verifyPayment, refundPayment } from "@/server/services/payment";
import { createGRN, postGRN } from "@/server/services/procurement";
import { recordCorrection } from "@/server/services/inventory";
import { computeReorder } from "@/server/services/reorder";
import { stockAgeing } from "@/server/services/analytics";
import { businessInsights } from "@/server/services/insights";
import { businessDayRange } from "@/domain/time";

const RUN = Date.now().toString(36);
const TZ = "Asia/Kolkata";
const OFFSETS = [["5 s behind", -5_000], ["5 s ahead", 5_000]] as const;
let orgId: string, kg: string, sys: AccessContext;
let n = 0;
const key = () => `cs-${RUN}-${++n}`;

/** Run `fn` with the JavaScript clock frozen at real time + offsetMs; returns the frozen instant to `fn`. */
async function withJsClock<T>(offsetMs: number, fn: (jsNow: Date) => Promise<T>): Promise<T> {
  const jsNow = new Date(Date.now() + offsetMs);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(jsNow);
  try {
    return await fn(jsNow);
  } finally {
    vi.useRealTimers();
  }
}

async function outlet(code: string) {
  const id = (await prisma.outlet.create({ data: { organizationId: orgId, code: `${code}${RUN}${++n}`, name: code, timezone: TZ } })).id;
  return { id, ctx: systemContext(orgId, [id]) };
}
async function cashSale(ctx: AccessContext, outletId: string, amount: number) {
  const o = await createOrder(ctx, { outletId, channel: "TAKEAWAY" });
  await addOrderItem(ctx, o.id, { name: "Meal", qty: 1, unitPrice: amount, taxPct: 0 });
  const p = await createPayment(ctx, o.id, { method: "CASH", amount });
  await verifyPayment(ctx, p.id);
  return p.id;
}
const material = async (name: string, data: { reorderLevel?: number; parLevel?: number } = {}) =>
  (await prisma.material.create({ data: { organizationId: orgId, sku: `CS-${RUN}-${++n}`, name: `${name} ${RUN}`, baseUnitId: kg, ...data } })).id;
const vendor = async () => (await prisma.vendor.create({ data: { organizationId: orgId, name: `CS vendor ${RUN} ${++n}`, status: "ACTIVE", active: true } })).id;
async function receive(ctx: AccessContext, outletId: string, vendorId: string, materialId: string, qty: number, rate = 1) {
  const g = await createGRN(ctx, { outletId, vendorId, lines: [{ materialId, qty, rate }] }, undefined, key());
  await postGRN(ctx, g.id);
  return g.id;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Clock skew ${RUN}`, timezone: TZ } })).id;
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg" } })).id;
  sys = systemContext(orgId, []);
});

afterAll(async () => { await prisma.$disconnect(); });

describe.each(OFFSETS)("BUG-01 money paths, JavaScript clock %s", (_label, offset) => {
  it("closing a drawer counts the cash sale and refund recorded just before it", async () => {
    await withJsClock(offset, async () => {
      const { id, ctx } = await outlet("CSK");
      const session = await openCashDrawer(ctx, { outletId: id, openingFloat: 2000 });
      const paymentId = await cashSale(ctx, id, 800);
      await refundPayment(ctx, paymentId, { reason: "Guest refund (clock test)", amount: 100 });
      expect(await closeCashDrawer(ctx, session.id, 2700)).toMatchObject({ expectedCash: 2700, variance: 0 });
    });
  });

  it("a pay-out may use the cash of a sale taken just before it, and no more", async () => {
    await withJsClock(offset, async () => {
      const { id, ctx } = await outlet("CSP");
      const session = await openCashDrawer(ctx, { outletId: id, openingFloat: 1000 });
      await cashSale(ctx, id, 800);
      await expect(recordDrawerMovement(ctx, session.id, { type: "PAY_OUT", amount: 1500, reason: "Supplier paid from the till" })).resolves.toMatchObject({ type: "PAY_OUT" });
      await expect(recordDrawerMovement(ctx, session.id, { type: "PAY_OUT", amount: 400, reason: "Second supplier" })).rejects.toThrow(/exceeds/);
    });
  });

  it("petty cash, a petty-cash expense and its void are stamped with the instant whose business day was checked", async () => {
    await withJsClock(offset, async (jsNow) => {
      const { id, ctx } = await outlet("CSC");
      await recordPettyCash(ctx, { outletId: id, type: "OPENING", amount: 1000 });
      await recordPettyCash(ctx, { outletId: id, type: "EXPENSE", amount: 50, category: "MISC" });
      const expense = await createExpense(ctx, { outletId: id, category: "GAS", amount: 200, paidVia: "PETTY_CASH" });
      const voided = await voidExpense(ctx, expense.id, "Entered twice");
      const rows = await prisma.pettyCashTxn.findMany({ where: { outletId: id }, select: { type: true, createdAt: true } });
      expect(rows.map((r) => r.type).sort()).toEqual(["ADJUST", "EXPENSE", "EXPENSE", "OPENING"]);
      for (const r of rows) expect(r.createdAt.toISOString()).toBe(jsNow.toISOString());
      expect(expense.spentAt.toISOString()).toBe(jsNow.toISOString());
      expect(voided.voidedAt?.toISOString()).toBe(jsNow.toISOString());
    });
  });
});

describe("BUG-01 a closed business day is not changed by petty cash checked against the next day", () => {
  it("petty cash recorded when the clock says tomorrow lands in tomorrow, and the closed day's figures stay frozen", async () => {
    // Midnight cannot be crossed deterministically with a 5 s offset, so the JavaScript clock is set just past the next
    // midnight: the day check then names tomorrow (open) while @default(now()) would stamp the row into today (closed).
    const { id, ctx } = await outlet("CSD");
    const today = businessDayRange(new Date(), TZ);
    const day = { outletId: id, businessDate: today.date };
    await recordPettyCash(ctx, { outletId: id, type: "OPENING", amount: 500 });
    await saveDailyReconciliation(ctx, { ...day, actuals: [{ method: "CASH", actual: 0 }] });
    await declareSales(ctx, { ...day, declared: [{ channel: "DINE_IN", amount: 0 }] });
    await closeDay(ctx, day);
    const frozen = await getMoneyDesk(prisma, ctx, day);
    expect(frozen.status).toBe("CLOSED");

    const tomorrowJustStarted = new Date(today.end.getTime() + 2_000);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(tomorrowJustStarted);
    try {
      await recordPettyCash(ctx, { outletId: id, type: "ADD", amount: 300 });
      await createExpense(ctx, { outletId: id, category: "GAS", amount: 40, paidVia: "PETTY_CASH" });
    } finally {
      vi.useRealTimers();
    }

    const late = await prisma.pettyCashTxn.findMany({ where: { outletId: id, type: { in: ["ADD", "EXPENSE"] } }, select: { createdAt: true } });
    expect(late).toHaveLength(2);
    for (const r of late) expect(r.createdAt.getTime()).toBeGreaterThanOrEqual(today.end.getTime());
    const after = await getMoneyDesk(prisma, ctx, day);
    expect(after.pettyCash).toEqual(frozen.pettyCash);
    expect(after.changedSinceClose).toEqual([]);
  });
});

describe.each(OFFSETS)("BUG-01 stock at 'now', JavaScript clock %s", (_label, offset) => {
  it("stock received just now is on hand for reorder at the default asOf", async () => {
    await withJsClock(offset, async (jsNow) => {
      const { id, ctx } = await outlet("CSR");
      const m = await material("Received now", { reorderLevel: 10, parLevel: 20 });
      expect((await computeReorder(prisma, ctx, { outletId: id })).rows.some((r) => r.materialId === m)).toBe(true);
      await receive(ctx, id, await vendor(), m, 15);
      const ledger = await prisma.inventoryLedger.findMany({ where: { outletId: id, materialId: m } });
      expect(ledger.map((l) => l.createdAt.toISOString())).toEqual([jsNow.toISOString()]);
      expect((await computeReorder(prisma, ctx, { outletId: id })).rows.some((r) => r.materialId === m)).toBe(false);
    });
  });

  it("a stock correction just made is reflected for reorder at the default asOf", async () => {
    await withJsClock(offset, async () => {
      const { id, ctx } = await outlet("CSX");
      const m = await material("Corrected now", { reorderLevel: 10, parLevel: 20 });
      await receive(ctx, id, await vendor(), m, 15);
      expect((await computeReorder(prisma, ctx, { outletId: id })).rows.some((r) => r.materialId === m)).toBe(false);
      const receipt = await prisma.inventoryLedger.findFirstOrThrow({ where: { outletId: id, materialId: m } });
      await recordCorrection(ctx, receipt.id, "Receipt keyed against the wrong outlet");
      // 15 - 15 = 0 on hand: below the reorder level again.
      expect((await computeReorder(prisma, ctx, { outletId: id })).rows.find((r) => r.materialId === m)).toMatchObject({ onHand: 0 });
    });
  });

  it("stock ageing at the default asOf includes stock received just now", async () => {
    await withJsClock(offset, async () => {
      const { id, ctx } = await outlet("CSA");
      const m = await material("Aged now");
      await receive(ctx, id, await vendor(), m, 12, 3);
      expect((await stockAgeing(prisma, ctx, { outletId: id })).find((r) => r.materialId === m)).toMatchObject({ onHand: 12 });
    });
  });

  it("the vendor price-change insight sees receipts posted just now", async () => {
    await withJsClock(offset, async (jsNow) => {
      const { id, ctx } = await outlet("CSI");
      const m = await material("Priced now");
      const v = await vendor();
      await receive(ctx, id, v, m, 10, 100);
      vi.setSystemTime(new Date(jsNow.getTime() + 1_000)); // the second receipt is the newer one
      await receive(ctx, id, v, m, 10, 150);
      const grns = await prisma.goodsReceipt.findMany({ where: { outletId: id }, select: { createdAt: true, receivedAt: true } });
      for (const g of grns) expect(g.receivedAt.getTime()).toBe(g.createdAt.getTime());
      const r = await businessInsights(prisma, ctx, { outletId: id });
      expect(r.insights.find((i) => i.code === "VENDOR_PRICE_CHANGE")).toMatchObject({ evidence: { materials: 1, increases: 1 } });
    });
  });
});
