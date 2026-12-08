/**
 * The owner's overview of one outlet over a period (UI phase 2, 2026-12-02): what came in by order type, how it was
 * paid, the tax charged, and the counters an owner watches for leakage. Read-only; every figure comes from stored
 * orders, payments, refunds, kitchen tickets, invoices and print jobs of the outlet in the period, nothing estimated.
 *
 * Period: the outlet's business days (its day calendar): today, yesterday, the last 7 days or the last 30 days.
 * Authorization: `dashboard.owner` at the outlet, as the headline figures (services/ownerDashboard.ts).
 *
 * Definitions:
 *  - Sales by order type: settled orders (PAID, REFUNDED) by order time; net = subtotal − discount (before tax and
 *    refunds, the bills' own value). Dine in = DINE_IN and QR; delivery = DELIVERY, ONLINE, AGGREGATOR and aggregator
 *    sources; takeaway = the rest.
 *  - Payments: money taken in the period (payments SUCCESS / PARTIAL / REFUNDED by payment time) by method, and the
 *    refunds made in the period.
 *  - Tax: on tax invoices issued in the period, by rate (CGST + SGST + IGST, or tax charged without a GSTIN).
 *  - Watch list: bills with a discount, complimentary bills (₹0 with items), cancelled orders, cancelled kitchen
 *    tickets, reprints, refunds.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { type AccessContext, assertOutletAccess, NotFoundError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { D, money } from "@/domain/money";
import { addDays, businessDayRange } from "@/domain/time";
import { outletDayCalendar } from "@/server/services/businessDay";

export const OVERVIEW_PERIODS = ["today", "yesterday", "week", "month"] as const;
export type OverviewPeriod = (typeof OVERVIEW_PERIODS)[number];

export type OwnerOverview = {
  period: OverviewPeriod;
  from: string;
  to: string;
  channels: Array<{ key: "DINE_IN" | "TAKEAWAY" | "DELIVERY"; label: string; orders: number; net: string }>;
  totals: { orders: number; net: string; tax: string; billed: string };
  payments: Array<{ method: string; amount: string }>;
  refunds: { count: number; amount: string };
  taxes: Array<{ ratePct: string; amount: string; registered: boolean }>;
  /** Values in rupees (UX plan §2): what was given away on complimentary bills and what cancelled orders were worth. */
  watch: { discountedBills: number; discountTotal: string; complimentaryBills: number; complimentaryValue?: string; cancelledOrders: number; cancelledValue?: string; cancelledKots: number; reprints: number };
};

const AGGREGATOR_SOURCES = new Set(["ZOMATO", "SWIGGY", "PETPOOJA"]);
const channelKey = (o: { channel: string; source: string }): "DINE_IN" | "TAKEAWAY" | "DELIVERY" => {
  if (o.channel === "DINE_IN" || o.channel === "QR") return "DINE_IN";
  if (o.channel === "DELIVERY" || o.channel === "ONLINE" || o.channel === "AGGREGATOR" || AGGREGATOR_SOURCES.has(o.source)) return "DELIVERY";
  return "TAKEAWAY";
};
const LABELS = { DINE_IN: "Dine in", TAKEAWAY: "Takeaway", DELIVERY: "Delivery" } as const;
const DAYS: Record<OverviewPeriod, number> = { today: 1, yesterday: 1, week: 7, month: 30 };

const inputSchema = z.object({ outletId: z.string().min(1).max(64), period: z.enum(OVERVIEW_PERIODS).default("today") });

export async function ownerOverview(db: PrismaClient, ctx: AccessContext, input: z.input<typeof inputSchema>, now = new Date()): Promise<OwnerOverview> {
  const { outletId, period } = inputSchema.parse(input);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "dashboard.owner", outletId);
  const outlet = await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { id: true } });
  if (!outlet) throw new NotFoundError("Outlet not found");

  const cal = await outletDayCalendar(db, outletId);
  const today = businessDayRange(now, cal);
  const lastDay = period === "yesterday" ? businessDayRange(addDays(today.date, -1), cal) : today;
  const firstDay = businessDayRange(addDays(lastDay.date, -(DAYS[period] - 1)), cal);
  const window = { gte: firstDay.start, lt: lastDay.end };
  const scope = { organizationId: ctx.organizationId, outletId };

  const [orders, payments, refunds, invoices, cancelledOrders, cancelledKots, reprints] = await Promise.all([
    db.order.findMany({ where: { ...scope, status: { in: ["PAID", "REFUNDED"] }, createdAt: window }, select: { channel: true, source: true, subtotal: true, discount: true, tax: true, total: true } }),
    db.payment.groupBy({ by: ["method"], where: { ...scope, status: { in: ["SUCCESS", "PARTIAL", "REFUNDED"] }, createdAt: window }, _sum: { amount: true } }),
    db.refund.aggregate({ where: { ...scope, createdAt: window }, _sum: { amount: true }, _count: true }),
    db.taxInvoice.findMany({ where: { ...scope, kind: "INVOICE", issuedAt: window }, select: { lines: { select: { ratePct: true, cgst: true, sgst: true, igst: true, unclassifiedTax: true } } } }),
    db.order.aggregate({ where: { ...scope, status: "CANCELLED", createdAt: window }, _count: true, _sum: { subtotal: true } }),
    db.kot.count({ where: { ...scope, status: "CANCELLED", createdAt: window } }),
    db.printJob.count({ where: { ...scope, reprintOfId: { not: null }, createdAt: window } }),
  ]);

  const byChannel = new Map<string, { orders: number; net: ReturnType<typeof D> }>();
  let net = D(0), tax = D(0), billed = D(0), discountTotal = D(0), discountedBills = 0, complimentaryBills = 0, complimentaryValue = D(0);
  for (const o of orders) {
    const k = channelKey(o);
    const n = D(o.subtotal).minus(D(o.discount));
    const c = byChannel.get(k) ?? { orders: 0, net: D(0) };
    c.orders++;
    c.net = c.net.plus(n);
    byChannel.set(k, c);
    net = net.plus(n);
    tax = tax.plus(D(o.tax));
    billed = billed.plus(D(o.total));
    if (D(o.discount).gt(0)) { discountedBills++; discountTotal = discountTotal.plus(D(o.discount)); }
    if (D(o.total).isZero() && D(o.subtotal).gt(0)) { complimentaryBills++; complimentaryValue = complimentaryValue.plus(D(o.subtotal)); }
  }

  const rates = new Map<string, { amount: ReturnType<typeof D>; registered: boolean }>();
  for (const inv of invoices) for (const l of inv.lines) {
    const key = D(l.ratePct).toString();
    const r = rates.get(key) ?? { amount: D(0), registered: true };
    r.amount = r.amount.plus(D(l.cgst)).plus(D(l.sgst)).plus(D(l.igst)).plus(D(l.unclassifiedTax));
    if (D(l.unclassifiedTax).gt(0)) r.registered = false;
    rates.set(key, r);
  }

  const m2 = (v: Parameters<typeof D>[0]) => money(D(v)).toFixed(2);
  return {
    period,
    from: firstDay.date,
    to: lastDay.date,
    channels: (["DINE_IN", "TAKEAWAY", "DELIVERY"] as const).map((k) => ({ key: k, label: LABELS[k], orders: byChannel.get(k)?.orders ?? 0, net: m2(byChannel.get(k)?.net ?? 0) })),
    totals: { orders: orders.length, net: m2(net), tax: m2(tax), billed: m2(billed) },
    payments: payments.map((p) => ({ method: p.method, amount: m2(p._sum.amount ?? 0) })).filter((p) => D(p.amount).gt(0)).sort((a, b) => Number(b.amount) - Number(a.amount)),
    refunds: { count: refunds._count, amount: m2(refunds._sum.amount ?? 0) },
    taxes: [...rates].filter(([k]) => D(k).gt(0)).map(([k, r]) => ({ ratePct: k, amount: m2(r.amount), registered: r.registered })).sort((a, b) => Number(a.ratePct) - Number(b.ratePct)),
    watch: { discountedBills, discountTotal: m2(discountTotal), complimentaryBills, complimentaryValue: m2(complimentaryValue), cancelledOrders: cancelledOrders._count, cancelledValue: m2(cancelledOrders._sum.subtotal ?? 0), cancelledKots, reprints },
  };
}
