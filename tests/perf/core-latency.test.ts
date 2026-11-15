/**
 * V6 performance baseline (readiness matrix PERF-01): service-level latency of the core restaurant path, measured on the
 * database the suite runs against (SQLite by default, PostgreSQL with TEST_DATABASE_URL), one process, no network.
 *
 * What it measures, per operation, p50 / p95 / max in milliseconds over repeated runs with a 200-dish menu and a few
 * hundred orders of history: place and send an order (KOTs), take and confirm a cash payment (settlement + invoice), load
 * the bill, the day's sales summary, and the demand forecast. The numbers are printed (`PERF` lines) for the tracker.
 *
 * The budgets are deliberately generous ceilings that catch an order-of-magnitude regression (a lost index, an N+1
 * query); they are NOT the production targets, which depend on the hosted database's round-trip time and must be
 * measured there (docs/v6/RESTORA_V6_PRODUCTION_READINESS_MATRIX.md PERF-01).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { getOrderBill } from "@/server/services/bill";
import { salesSummary } from "@/server/services/analytics";
import { forecastOutlet } from "@/server/services/forecasting";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, ctx: AccessContext;
const dishes: string[] = [];

const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];
async function measure(label: string, n: number, fn: (i: number) => Promise<unknown>) {
  const times: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await fn(i);
    times.push(performance.now() - t);
  }
  const r = { label, n, p50: Math.round(pct(times, 50)), p95: Math.round(pct(times, 95)), max: Math.round(Math.max(...times)) };
  console.log(`PERF ${JSON.stringify({ ...r, db: process.env.TEST_DATABASE_URL?.startsWith("postgres") ? "postgresql" : "sqlite" })}`);
  return r;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Perf ${RUN}` } })).id;
  // The default (cyclic) token path is measured; 40 orders stay live during the place phase, so the range is the 1–50
  // preset (the 1–30 default would refuse order 31 by design: tests/db/order-token-cyclic.test.ts).
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PF${RUN}`.slice(0, 12), name: "Perf", timezone: "Asia/Kolkata", tokenMode: "CYCLIC", tokenRangeMin: 1, tokenRangeMax: 50 } })).id;
  ctx = systemContext(orgId, [outletId]);
  await prisma.menuItem.createMany({ data: Array.from({ length: 200 }, (_, i) => ({ organizationId: orgId, name: `Perf dish ${i} ${RUN}`, price: 50 + (i % 30) * 10, taxPct: 5, station: i % 5 === 0 ? "BAR" : "KITCHEN" })) });
  dishes.push(...(await prisma.menuItem.findMany({ where: { organizationId: orgId }, select: { id: true }, orderBy: { name: "asc" } })).map((d) => d.id));
}, 120_000);

afterAll(async () => {
  await prisma.$disconnect();
});

describe("core path latency (PERF-01 baseline)", () => {
  it("order with KOTs, cash payment + settlement, bill, sales summary, forecast", async () => {
    const orders: string[] = [];
    const place = await measure("placeOrder (3 lines, submit → KOTs)", 40, async (i) => {
      const o = await placeOrder(ctx, { outletId, channel: "TAKEAWAY", submit: true, items: [0, 1, 2].map((k) => ({ menuItemId: dishes[(i * 3 + k) % dishes.length], qty: 1 + (k % 2) })) } as Parameters<typeof placeOrder>[1]);
      orders.push(o.id);
    });
    const pay = await measure("createPayment + verifyPayment (cash, settles, invoice)", 40, async (i) => {
      const o = await prisma.order.findUniqueOrThrow({ where: { id: orders[i] }, select: { total: true } });
      const p = await createPayment(ctx, orders[i], { method: "CASH", amount: Number(o.total) });
      await verifyPayment(ctx, p.id);
    });
    const bill = await measure("getOrderBill", 40, (i) => getOrderBill(prisma, ctx, orders[i]));
    const sales = await measure("salesSummary (the day, outlet)", 10, () => salesSummary(prisma, ctx, { outletId }));
    const fc = await measure("forecastOutlet (7 days)", 5, () => forecastOutlet(prisma, ctx, { outletId, horizon: 7 }));

    // Ceilings for an order-of-magnitude regression on one local process, not production targets.
    expect(place.p95).toBeLessThan(3000);
    expect(pay.p95).toBeLessThan(3000);
    expect(bill.p95).toBeLessThan(1500);
    expect(sales.p95).toBeLessThan(3000);
    expect(fc.p95).toBeLessThan(5000);
  }, 300_000);
});
