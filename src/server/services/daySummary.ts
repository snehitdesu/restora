/**
 * Day sales summary (Owner request 2026-11-22: "print a day sales report like Petpooja's on the receipt printer").
 *
 * One outlet, one business day (the outlet's own day calendar, as the day close and reports use). Every figure comes
 * from recorded data through the same definitions as the sales reports (analytics.ts), so the paper and the Reports
 * screen agree:
 *  - Sales: gross (Σ subtotal), discounts, net sales ex-tax (gross − discounts − refunds ex-tax), tax, refunds (by
 *    refund date), total revenue incl. tax. Settled orders = PAID + REFUNDED, by order time.
 *  - Net sales by category (order lines after their share of the order discount; analytics.categorySales).
 *  - Tax by rate from the tax invoices issued for the day's settled orders (CGST / SGST / IGST / unclassified tax).
 *  - Payments by method: collected, refunded, net (analytics.paymentsByMethod, by payment date).
 *  - Sale metrics: number of sales, average sale and average per person on net sales before refunds (ex-tax).
 *  - Open orders placed that day and not yet settled or cancelled: count, total, paid so far, balance.
 *  - Complimentary bills: settled orders with nothing to pay (a full discount), and the value given away.
 *  - Cancelled orders, and channel summary (net amount and orders per channel).
 * Nothing is estimated: a section with no data says so.
 *
 * Authorization: reports.view at the outlet (as the sales reports).
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess, NotFoundError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { D, money } from "@/domain/money";
import { outletBusinessDay } from "@/server/services/businessDay";
import { categorySales, COLLECTED_PAYMENT_STATUSES, paymentsByMethod, salesSummary, SETTLED_ORDER_STATUSES } from "@/server/services/analytics";

const m2 = (v: Parameters<typeof D>[0]) => money(D(v)).toNumber();
const OPEN_STATUSES = ["OPEN", "SENT", "PREPARING", "READY", "SERVED", "BILLED"];

export type DaySummary = {
  outlet: { id: string; name: string; address: string | null };
  businessDate: string;
  generatedAt: string;
  sales: { orders: number; covers: number; grossSales: number; discounts: number; refunds: number; refundsExTax: number; netSales: number; taxes: number; revenue: number };
  categories: Array<{ category: string; netSales: number }>;
  taxes: Array<{ ratePct: number; cgst: number; sgst: number; igst: number; unclassified: number; total: number }>;
  payments: Array<{ method: string; count: number; collected: number; refunded: number; net: number }>;
  paymentsTotal: number;
  metrics: { sales: number; averageSale: number | null; people: number; averagePerPerson: number | null };
  open: { orders: number; total: number; paid: number; balance: number };
  complimentary: { bills: number; value: number };
  cancelled: { orders: number; value: number };
  channels: Array<{ channel: string; orders: number; netAmount: number }>;
};

export async function daySalesSummary(db: PrismaClient, ctx: AccessContext, input: { outletId: string; businessDate?: string; now?: Date }): Promise<DaySummary> {
  const { outletId } = input;
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "reports.view", outletId);
  const outlet = await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { id: true, name: true, address: true } });
  if (!outlet) throw new NotFoundError("Outlet not found");
  const day = await outletBusinessDay(db, ctx, outletId, input.businessDate ?? input.now ?? new Date());
  const filter = { outletId, from: day.start, to: new Date(day.end.getTime() - 1) };
  const window = { gte: day.start, lt: day.end };
  const scope = { organizationId: ctx.organizationId, outletId };

  const [summary, cats, pays, settled, openOrders, cancelled] = await Promise.all([
    salesSummary(db, ctx, filter),
    categorySales(db, ctx, filter),
    paymentsByMethod(db, ctx, filter),
    db.order.findMany({ where: { ...scope, status: { in: SETTLED_ORDER_STATUSES }, createdAt: window }, select: { id: true, channel: true, subtotal: true, discount: true, total: true } }),
    db.order.findMany({ where: { ...scope, status: { in: OPEN_STATUSES }, createdAt: window }, select: { total: true, payments: { where: { status: { in: ["SUCCESS", "PARTIAL"] } }, select: { amount: true } } } }),
    db.order.aggregate({ where: { ...scope, status: "CANCELLED", createdAt: window }, _count: true, _sum: { total: true } }),
  ]);

  // Tax by rate: the invoices issued for the day's settled orders (frozen at issue).
  const invoices = settled.length
    ? await db.taxInvoice.findMany({ where: { organizationId: ctx.organizationId, kind: "INVOICE", orderId: { in: settled.map((o) => o.id) } }, select: { lines: { select: { ratePct: true, cgst: true, sgst: true, igst: true, unclassifiedTax: true } } } })
    : [];
  const byRate = new Map<string, { cgst: ReturnType<typeof D>; sgst: ReturnType<typeof D>; igst: ReturnType<typeof D>; unclassified: ReturnType<typeof D> }>();
  for (const l of invoices.flatMap((i) => i.lines)) {
    const k = D(l.ratePct).toString();
    const a = byRate.get(k) ?? { cgst: D(0), sgst: D(0), igst: D(0), unclassified: D(0) };
    byRate.set(k, { cgst: a.cgst.plus(D(l.cgst)), sgst: a.sgst.plus(D(l.sgst)), igst: a.igst.plus(D(l.igst)), unclassified: a.unclassified.plus(D(l.unclassifiedTax)) });
  }
  const taxes = [...byRate.entries()]
    .map(([rate, a]) => ({ ratePct: Number(rate), cgst: m2(a.cgst), sgst: m2(a.sgst), igst: m2(a.igst), unclassified: m2(a.unclassified), total: m2(a.cgst.plus(a.sgst).plus(a.igst).plus(a.unclassified)) }))
    .filter((t) => t.total !== 0)
    .sort((a, b) => a.ratePct - b.ratePct);

  // Channels: net amount (ex-tax, after discount, before refunds) and orders.
  const ch = new Map<string, { orders: number; net: ReturnType<typeof D> }>();
  for (const o of settled) {
    const a = ch.get(o.channel) ?? { orders: 0, net: D(0) };
    ch.set(o.channel, { orders: a.orders + 1, net: a.net.plus(D(o.subtotal)).minus(D(o.discount)) });
  }
  const comp = settled.filter((o) => D(o.total).lte(0) && D(o.subtotal).gt(0));
  const netBeforeRefunds = D(summary.grossSales).minus(D(summary.discounts));

  return {
    outlet,
    businessDate: day.date,
    generatedAt: (input.now ?? new Date()).toISOString(),
    sales: {
      orders: summary.orders, covers: summary.covers, grossSales: summary.grossSales, discounts: summary.discounts,
      refunds: summary.refunds, refundsExTax: summary.refundsExTax, netSales: summary.netSales, taxes: summary.taxes, revenue: summary.revenue,
    },
    categories: cats.map((c) => ({ category: c.category, netSales: c.netRevenue })),
    taxes,
    payments: pays.map((p) => ({ method: p.method, count: p.count, collected: p.collected, refunded: p.refunded, net: p.net })),
    paymentsTotal: m2(pays.reduce((a, p) => a.plus(D(p.net)), D(0))),
    metrics: {
      sales: summary.orders,
      averageSale: summary.orders ? m2(netBeforeRefunds.div(summary.orders)) : null,
      people: summary.covers,
      averagePerPerson: summary.covers ? m2(netBeforeRefunds.div(summary.covers)) : null,
    },
    open: (() => {
      const total = openOrders.reduce((a, o) => a.plus(D(o.total)), D(0));
      const paid = openOrders.reduce((a, o) => a.plus(o.payments.reduce((b, p) => b.plus(D(p.amount)), D(0))), D(0));
      return { orders: openOrders.length, total: m2(total), paid: m2(paid), balance: m2(total.minus(paid)) };
    })(),
    complimentary: { bills: comp.length, value: m2(comp.reduce((a, o) => a.plus(D(o.discount)), D(0))) },
    cancelled: { orders: cancelled._count, value: m2(cancelled._sum.total ?? 0) },
    channels: [...ch.entries()].map(([channel, a]) => ({ channel, orders: a.orders, netAmount: m2(a.net) })).sort((a, b) => b.netAmount - a.netAmount),
  };
}

export { COLLECTED_PAYMENT_STATUSES };
