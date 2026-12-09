/**
 * Owner Dashboard query service (Slice 1A) over the test database.
 *
 * Rows are inserted at fixed instants so every expected figure is hand-computed below. "Now" is
 * 2026-04-15 13:30 IST (a Wednesday); the outlet's business day is the IST calendar day, so the same-weekday days
 * are 04-08, 04-01, 03-25 and 03-18.
 *
 * Today at outlet A:
 *  A  PAID     subtotal 200, discount 20, tax 9, total 189. Lines: 150 (cost recorded), 50 (no cost). Cash 189.
 *  B  PAID     subtotal 100, tax 5, total 105. Line 100 (cost). UPI 105, refund 21 today (no credit note).
 *  C  PAID     AGGREGATOR / ZOMATO, subtotal 300, total 300. Line 300 (cost). Online 300.
 *  D  CANCELLED subtotal 999 (never counted).
 *  E  PAID     subtotal 50, discount 50, total 0. Line 50 (cost). No payment (nothing due).
 *
 *  H1 net = (200+100+300+50) − (20+50) − refund ex-tax 21×100/105 = 650 − 70 − 20 = 560.
 *  AOV: nets A 180, B 100, C 300, E 0 → 3 paying orders, 580 / 3 = 193.33; E is a zero-value order.
 *  H2: discount 20 on A apportioned 15 to the 150 line (largest) and 5 to the 50 line. Covered = (150−15) + 100 + 300
 *      + (50−50) = 535, over today's sales before refunds (650 − 70 = 580; F1): 535 / 580 = 92.2414…% → PARTIAL, shown
 *      92.2. One uncovered line.
 *  H3: eligible A and B (C aggregator, E nothing due). Billed 189+105−21 = 273, collected 294, refunded 21,
 *      net collected 273, gap 0.
 *  Past: 04-08 net 400 CLOSED; 04-01 net 300, revision 1 REOPENED then revision 2 CLOSED; 03-25 net 250, only a
 *      REOPENED revision (not closed); 03-18 net 200 CLOSED.
 *  Comparison with 04-08: (560 − 400) / 400 = +40%. Trailing: 400, 300, 200 eligible → 300; 03-25 "Not closed".
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { contextFromMemberships } from "@/server/auth/context";
import { ownerDashboardHeadlines } from "@/server/services/ownerDashboard";
import { ForbiddenError, NotFoundError } from "@/server/db/scope";

const RUN = Date.now().toString(36);
const NOW = new Date("2026-04-15T08:00:00Z"); // 13:30 IST
let orgId: string, A: string, B: string, otherOrg: string, otherOutlet: string;

type Line = { lineTotal: number; lineCost: number | null };
type Pay = { status: string; amount: number; refunds?: { amount: number; at: Date }[] };
async function order(outletId: string, at: Date, o: { status?: string; channel?: string; source?: string; subtotal: number; discount?: number; tax?: number; total: number; lines?: Line[]; payments?: Pay[] }) {
  const row = await prisma.order.create({
    data: {
      organizationId: orgId, outletId, status: o.status ?? "PAID", channel: o.channel ?? "DINE_IN", source: o.source ?? "POS",
      subtotal: o.subtotal, discount: o.discount ?? 0, tax: o.tax ?? 0, total: o.total, createdAt: at,
      items: { create: (o.lines ?? [{ lineTotal: o.subtotal, lineCost: null }]).map((l, i) => ({ organizationId: orgId, outletId, name: `Item ${i}`, lineTotal: l.lineTotal, unitPrice: l.lineTotal, lineCost: l.lineCost })) },
    },
  });
  for (const p of o.payments ?? []) {
    const pay = await prisma.payment.create({ data: { organizationId: orgId, outletId, orderId: row.id, method: "CASH", status: p.status, amount: p.amount, createdAt: at } });
    for (const r of p.refunds ?? []) await prisma.refund.create({ data: { organizationId: orgId, outletId, paymentId: pay.id, amount: r.amount, createdAt: r.at } });
  }
  return row.id;
}
async function dayClose(outletId: string, date: string, revision: number, status: string) {
  await prisma.dayClose.create({ data: { organizationId: orgId, outletId, businessDate: new Date(`${date}T00:00:00.000Z`), revision, status, snapshot: "{}" } });
}
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

const outlets = () => [{ id: A, active: true }, { id: B, active: true }];
const user = () => ({ id: "u", organizationId: orgId, isSuperAdmin: false });
const asRole = (role: string, outletId: string | null = null) => contextFromMemberships(user(), [{ role, outletId }], outlets());

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `OD ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ODA${RUN}`, name: "Andheri", timezone: "Asia/Kolkata" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ODB${RUN}`, name: "Bandra", timezone: "Asia/Kolkata" } })).id;
  otherOrg = (await prisma.organization.create({ data: { name: `OD other ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  otherOutlet = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `ODX${RUN}`, name: "Elsewhere", timezone: "Asia/Kolkata" } })).id;

  // Today (2026-04-15 IST) at A.
  await order(A, ist("2026-04-15", "09:00"), { subtotal: 200, discount: 20, tax: 9, total: 189, lines: [{ lineTotal: 150, lineCost: 40 }, { lineTotal: 50, lineCost: null }], payments: [{ status: "SUCCESS", amount: 189 }] });
  await order(A, ist("2026-04-15", "10:00"), { subtotal: 100, tax: 5, total: 105, lines: [{ lineTotal: 100, lineCost: 30 }], payments: [{ status: "SUCCESS", amount: 105, refunds: [{ amount: 21, at: ist("2026-04-15", "11:00") }] }] });
  await order(A, ist("2026-04-15", "11:30"), { channel: "AGGREGATOR", source: "ZOMATO", subtotal: 300, total: 300, lines: [{ lineTotal: 300, lineCost: 100 }], payments: [{ status: "SUCCESS", amount: 300 }] });
  await order(A, ist("2026-04-15", "12:00"), { status: "CANCELLED", subtotal: 999, total: 999 });
  await order(A, ist("2026-04-15", "12:30"), { subtotal: 50, discount: 50, total: 0, lines: [{ lineTotal: 50, lineCost: 10 }] });
  // Just outside today: 23:59 IST the day before, and 00:00 IST the day after "now".
  await order(A, ist("2026-04-14", "23:59"), { subtotal: 7000, total: 7000, payments: [{ status: "SUCCESS", amount: 7000 }] });
  await order(A, ist("2026-04-16", "00:00"), { subtotal: 8000, total: 8000, payments: [{ status: "SUCCESS", amount: 8000 }] });

  // Same weekday, previous four weeks.
  await order(A, ist("2026-04-08", "13:00"), { subtotal: 400, total: 400, payments: [{ status: "SUCCESS", amount: 400 }] });
  await dayClose(A, "2026-04-08", 1, "CLOSED");
  await order(A, ist("2026-04-01", "13:00"), { subtotal: 300, total: 300, payments: [{ status: "SUCCESS", amount: 300 }] });
  await dayClose(A, "2026-04-01", 1, "REOPENED");
  await dayClose(A, "2026-04-01", 2, "CLOSED");
  await order(A, ist("2026-03-25", "13:00"), { subtotal: 250, total: 250, payments: [{ status: "SUCCESS", amount: 250 }] });
  await dayClose(A, "2026-03-25", 1, "REOPENED");
  await order(A, ist("2026-03-18", "13:00"), { subtotal: 200, total: 200, payments: [{ status: "SUCCESS", amount: 200 }] });
  await dayClose(A, "2026-03-18", 1, "CLOSED");

  // Outlet B today: one billed order with nothing collected, one paid → H3 incomplete.
  await order(B, ist("2026-04-15", "09:00"), { status: "BILLED", subtotal: 50, total: 50 });
  await order(B, ist("2026-04-15", "09:30"), { subtotal: 80, total: 80, payments: [{ status: "SUCCESS", amount: 80 }] });
});

afterAll(async () => { await prisma.$disconnect(); });

describe("ownerDashboardHeadlines: figures", () => {
  it("H1 net sales, AOV, H2 coverage and H3 match the hand-computed values", async () => {
    const r = await ownerDashboardHeadlines(prisma, asRole("OWNER"), { outletId: A, now: NOW });
    expect(r.businessDate).toBe("2026-04-15");
    expect(r.asOf).toBe(NOW.toISOString());
    expect(r.outlet).toEqual({ id: A, name: "Andheri", timezone: "Asia/Kolkata" });
    expect(r.dayStatus).toBe("OPEN");
    expect(r.empty).toBe(false);

    expect(r.h1).toMatchObject({ netSales: 560, grossSales: 650, discounts: 70, refundsExTax: 20, settledOrders: 4 });
    expect(r.aov).toEqual({ aov: 193.33, orders: 4, zeroValueOrders: 1, payingOrders: 3, numerator: 580 });

    expect(r.h2.state).toBe("PARTIAL");
    expect(r.h2.pct).toBeCloseTo((535 / 580) * 100, 10);
    expect(r.h2.displayPct).toBe(92.2);
    expect(r.h2.coveredValue).toBe(535);
    expect(r.h2.soldValue).toBe(580);
    expect(r.h2.uncoveredLines).toBe(1);
    // G-24: the uncovered line is an open item of ₹50 that carried ₹5 of the order's ₹20 discount.
    expect(r.h2.gaps).toEqual([{ menuItemId: null, name: "Item 1", lines: 1, value: 45, reason: "OPEN_ITEM" }]);
    expect(r.h2.gapDishes).toBe(1);

    expect(r.h3).toEqual({ state: "COMPLETE", billed: 273, collected: 294, refunded: 21, netCollected: 273, gap: 0, incompleteOrders: 0, ordersConsidered: 2, excludedOrders: 2 });
  });

  it("same-weekday comparison and trailing average follow each day's latest close revision", async () => {
    const r = await ownerDashboardHeadlines(prisma, asRole("OWNER"), { outletId: A, now: NOW });
    // Today is open: earlier days count up to 13:30 (their orders are at 13:00, so whole).
    expect(r.h1.basis).toBe("SAME_TIME");
    expect(r.h1.comparison).toEqual({ state: "OK", changePct: 40, comparison: 400, date: "2026-04-08" });
    expect(r.h1.trailing).toEqual({
      state: "OK", average: 300, sample: 3, eligible: 3,
      excluded: [{ date: "2026-03-25", reason: "Not closed" }],
      dates: ["2026-04-08", "2026-04-01", "2026-03-25", "2026-03-18"],
    });
  });

  it("a billed order with no payment record makes H3 Incomplete and withholds the gap", async () => {
    const r = await ownerDashboardHeadlines(prisma, asRole("OWNER"), { outletId: B, now: NOW });
    expect(r.h3).toEqual({ state: "INCOMPLETE", incompleteOrders: 1, ordersConsidered: 2, excludedOrders: 0 });
    // No closed comparison day and no history: stated, never zero or 100%.
    expect(r.h1.comparison).toEqual({ state: "NOT_CLOSED", date: "2026-04-08" });
    expect(r.h1.trailing.state).toBe("INSUFFICIENT_DATA");
    // B's line has no recorded cost: 0% covered.
    expect(r.h2).toMatchObject({ state: "INCOMPLETE", coveredValue: 0, soldValue: 80, uncoveredLines: 1 });
  });

  it("a day with no orders is empty: no paying orders, no sales coverage, H3 complete at zero", async () => {
    const r = await ownerDashboardHeadlines(prisma, asRole("OWNER"), { outletId: A, now: new Date("2026-06-01T08:00:00Z") });
    expect(r.empty).toBe(true);
    expect(r.h1.netSales).toBe(0);
    expect(r.aov.aov).toBeNull();
    expect(r.h2).toMatchObject({ state: "NO_SALES", pct: null, displayPct: null });
    expect(r.h3).toMatchObject({ state: "COMPLETE", billed: 0, collected: 0, gap: 0 });
  });

  it("a closed business day reads CLOSED", async () => {
    await dayClose(A, "2026-04-08", 2, "CLOSED"); // a later revision of an already-closed past day: still closed
    const r = await ownerDashboardHeadlines(prisma, asRole("OWNER"), { outletId: A, now: new Date("2026-04-08T10:00:00Z") });
    expect(r.businessDate).toBe("2026-04-08");
    expect(r.dayStatus).toBe("CLOSED");
    expect(r.h1.netSales).toBe(400);
    expect(r.h1.basis).toBe("FULL_DAY");
  });

  it("F1: refunds can no longer push coverage above 100% (both sides before refunds)", async () => {
    const C = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ODC${RUN}`, name: "Refunds", timezone: "Asia/Kolkata" } })).id;
    // One fully costed order of 100, half of it refunded today. Old basis: 100 / (100 − ~50 ex-tax) ≈ 200%.
    await order(C, ist("2026-04-15", "09:00"), { subtotal: 100, total: 100, lines: [{ lineTotal: 100, lineCost: 30 }], payments: [{ status: "PARTIAL", amount: 100, refunds: [{ amount: 50, at: ist("2026-04-15", "10:00") }] }] });
    const ctx = contextFromMemberships({ id: "u", organizationId: orgId, isSuperAdmin: false }, [{ role: "OWNER", outletId: null }], [{ id: A, active: true }, { id: B, active: true }, { id: C, active: true }]);
    const r = await ownerDashboardHeadlines(prisma, ctx, { outletId: C, now: NOW });
    expect(r.h1.netSales).toBe(50);
    expect(r.h2).toMatchObject({ state: "COMPLETE", pct: 100, displayPct: 100, coveredValue: 100, soldValue: 100 });
  });

  it("F2: while today is open, an earlier day counts only up to the same time; once today is closed, the whole day", async () => {
    const E = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ODE${RUN}`, name: "Evenings", timezone: "Asia/Kolkata" } })).id;
    const ctx = contextFromMemberships({ id: "u", organizationId: orgId, isSuperAdmin: false }, [{ role: "OWNER", outletId: null }], [{ id: A, active: true }, { id: B, active: true }, { id: E, active: true }]);
    // Today (open) by 13:30: 200. Last week: 100 by 13:00 and 300 more at 20:00, day closed.
    await order(E, ist("2026-04-15", "12:00"), { subtotal: 200, total: 200, payments: [{ status: "SUCCESS", amount: 200 }] });
    await order(E, ist("2026-04-08", "13:00"), { subtotal: 100, total: 100, payments: [{ status: "SUCCESS", amount: 100 }] });
    await order(E, ist("2026-04-08", "20:00"), { subtotal: 300, total: 300, payments: [{ status: "SUCCESS", amount: 300 }] });
    await dayClose(E, "2026-04-08", 1, "CLOSED");
    const open = await ownerDashboardHeadlines(prisma, ctx, { outletId: E, now: NOW });
    expect(open.h1.basis).toBe("SAME_TIME");
    expect(open.h1.comparison).toMatchObject({ state: "OK", comparison: 100, changePct: 100 }); // 200 vs 100 by 13:30
    // Today closed: the whole earlier day (400) is the comparison.
    await dayClose(E, "2026-04-15", 1, "CLOSED");
    const closed = await ownerDashboardHeadlines(prisma, ctx, { outletId: E, now: NOW });
    expect(closed.h1.basis).toBe("FULL_DAY");
    expect(closed.h1.comparison).toMatchObject({ state: "OK", comparison: 400, changePct: -50 });
  });
});

describe("ownerDashboardHeadlines: authorization (S-2)", () => {
  it("OWNER and ADMIN (organization-wide) may read it", async () => {
    await expect(ownerDashboardHeadlines(prisma, asRole("OWNER"), { outletId: A, now: NOW })).resolves.toMatchObject({ businessDate: "2026-04-15" });
    await expect(ownerDashboardHeadlines(prisma, asRole("ADMIN"), { outletId: A, now: NOW })).resolves.toMatchObject({ businessDate: "2026-04-15" });
  });

  it.each([
    ["AREA_MANAGER", null],
    ["AREA_MANAGER", "A"],
    ["MANAGER", "A"],
    ["ACCOUNTANT", "A"],
    ["CASHIER", "A"],
  ])("%s (%s) is refused even though it may hold reports.view / finance.view", async (role, at) => {
    const ctx = asRole(role, at === "A" ? A : null);
    await expect(ownerDashboardHeadlines(prisma, ctx, { outletId: A, now: NOW })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("another organization's outlet is not found (its existence is not disclosed), before any figure is read", async () => {
    await expect(ownerDashboardHeadlines(prisma, asRole("OWNER"), { outletId: otherOutlet, now: NOW })).rejects.toBeInstanceOf(NotFoundError);
  });
});
