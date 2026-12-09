/**
 * The morning summary (proposal pp. 11, 17: "daily business summary pushed at 9 AM"). One figure set per outlet for
 * the previous business day: paid orders, revenue, average order, new unhappy feedback, items at or below their
 * reorder level, open anomalies. Built from the same tables the reports read; shown in the app (notification and a
 * preview screen) and, if the owner set a number, sent as one message. Revenue is paid orders net of refunds.
 *
 * Roadmap G-32: each outlet also carries the profit cockpit's week (the 7 business days ending on the digest's day):
 * food cost % with the share of sales it rests on (or "not enough recipes yet"), wastage at cost, stock found missing at
 * counts, and supplier price rises. A cockpit that cannot be read leaves the line out; it never stops the summary.
 */
import type { PrismaClient } from "@prisma/client";
import { assertCan, can } from "@/server/auth/rbac";
import { type AccessContext } from "@/server/db/scope";
import { systemContext } from "@/server/auth/context";
import { businessDayRange } from "@/domain/time";
import { loadDayCalendars, orgDayZone } from "@/server/services/businessDay";
import { lowStock } from "@/server/services/inventory";
import { getGrowthSettings } from "@/server/services/growthSettings";
import { D, money } from "@/domain/money";
import { profitCockpit } from "@/server/services/profitCockpit";

/** The week behind the day (roadmap G-32). foodCostPct is null when too little of the sales carry a recipe cost. */
export type DigestProfit = { foodCostPct: number | null; coveragePct: number | null; wastage: number | null; countLoss: number | null; priceRises: number | null };
export type DigestOutlet = { outletId: string; name: string; orders: number; revenue: number; averageOrder: number; unhappyFeedback: number; itemsToReorder: number; openAnomalies: number; profit: DigestProfit | null };

const rs = (n: number) => `Rs.${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The week ending on business date `date` at one outlet, from the profit cockpit; null when there is nothing to say. */
async function weekProfit(db: PrismaClient, organizationId: string, outletId: string, dayEnd: Date): Promise<DigestProfit | null> {
  try {
    const c = await profitCockpit(db, systemContext(organizationId, [outletId]), { outletId, now: dayEnd });
    if (c.foodCost.state === "NO_SALES") return null;
    return {
      foodCostPct: c.foodCost.state === "OK" ? c.foodCost.pct : null,
      coveragePct: c.foodCost.coveragePct,
      wastage: c.wastage.state === "OK" ? c.wastage.cost : c.wastage.state === "NONE" ? 0 : null,
      countLoss: c.countLoss.state === "OK" ? c.countLoss.totalCost : c.countLoss.state === "NO_LOSS" ? 0 : null,
      priceRises: c.priceRises.state === "OK" ? c.priceRises.count : c.priceRises.state === "NONE" ? 0 : null,
    };
  } catch {
    return null;
  }
}

/** "Last 7 days: food cost 30% (70% of sales costed), wastage Rs.70.00, ..." */
export function profitLine(p: DigestProfit): string {
  const parts = [
    p.foodCostPct !== null ? `food cost ${p.foodCostPct}% (${p.coveragePct}% of sales costed)` : `food cost: not enough recipes yet (${p.coveragePct}% of sales costed)`,
    p.wastage ? `wastage ${rs(p.wastage)}` : null,
    p.countLoss ? `stock missing at counts ${rs(p.countLoss)}` : null,
    p.priceRises ? `${p.priceRises} supplier price rise${p.priceRises === 1 ? "" : "s"}` : null,
  ].filter(Boolean);
  return `  Last 7 days: ${parts.join(", ")}`;
}
export type Digest = { date: string; restaurant: string; outlets: DigestOutlet[]; text: string };

/**
 * Build the digest for business date `date` (YYYY-MM-DD). Each outlet is summed over ITS business day of that date
 * (its day-start calendar), so the digest agrees with the outlet's day close and reports. Internal: callers authorize.
 */
/**
 * Whose digest: the scheduled one (sent to the owner) covers every outlet with the week's profit lines; a preview
 * covers only `outletIds`, with profit lines only where `profit(outletId)` allows them.
 */
export type DigestScope = { outletIds?: string[]; profit?: (outletId: string) => boolean };

export async function buildDigest(db: PrismaClient, organizationId: string, date: string, scope: DigestScope = {}): Promise<Digest> {
  const ctx = systemContext(organizationId);
  const settings = await getGrowthSettings(db, organizationId);
  const org = await db.organization.findUnique({ where: { id: organizationId }, select: { name: true } });
  const outlets = await db.outlet.findMany({ where: { organizationId, active: true, isTraining: false, ...(scope.outletIds ? { id: { in: scope.outletIds } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  const rows: DigestOutlet[] = [];
  const cals = await loadDayCalendars(db, outlets.map((o) => o.id));
  for (const o of outlets) {
    const { start, end } = businessDayRange(date, cals.get(o.id)!);
    const paid = await db.order.aggregate({ where: { organizationId, outletId: o.id, status: "PAID", paidAt: { gte: start, lt: end } }, _sum: { total: true }, _count: true });
    const refunded = await db.refund.aggregate({ where: { payment: { order: { organizationId, outletId: o.id, status: "PAID", paidAt: { gte: start, lt: end } } } }, _sum: { amount: true } });
    const revenue = money(D(paid._sum.total ?? 0).minus(D(refunded._sum.amount ?? 0)));
    const orders = paid._count;
    const unhappy = await db.feedback.count({ where: { organizationId, outletId: o.id, createdAt: { gte: start, lt: end }, rating: { lte: settings.lowRatingMax } } });
    const itemsToReorder = (await lowStock(db, ctx, o.id)).length;
    const anomalies = await db.anomaly.count({ where: { organizationId, outletId: o.id, status: "OPEN" } });
    const profit = !scope.profit || scope.profit(o.id) ? await weekProfit(db, organizationId, o.id, end) : null;
    rows.push({ outletId: o.id, name: o.name, orders, revenue: revenue.toNumber(), averageOrder: orders ? money(revenue.div(orders)).toNumber() : 0, unhappyFeedback: unhappy, itemsToReorder, openAnomalies: anomalies, profit });
  }
  const inr = rs;
  const lines = rows.flatMap((r) => [
    `${r.name}: ${r.orders} orders, ${inr(r.revenue)}${r.orders ? ` (avg ${inr(r.averageOrder)})` : ""}${r.unhappyFeedback ? `, ${r.unhappyFeedback} unhappy feedback` : ""}${r.itemsToReorder ? `, ${r.itemsToReorder} items to reorder` : ""}${r.openAnomalies ? `, ${r.openAnomalies} open alerts` : ""}`,
    ...(r.profit ? [profitLine(r.profit)] : []),
  ]);
  return { date, restaurant: org?.name ?? "", outlets: rows, text: [`${org?.name ?? "RESTORA"} summary for ${date}`, ...lines].join("\n") };
}

/** The same figures for a screen: reports.view at the org level. */
export async function digestPreview(db: PrismaClient, ctx: AccessContext, date?: string): Promise<Digest> {
  assertCan(ctx, "reports.view");
  // Yesterday's business date (the org's single outlet calendar, or midnight in the org zone for several outlets).
  const zone = await orgDayZone(db, ctx);
  const d = date ?? businessDayRange(new Date(businessDayRange(new Date(), zone).start.getTime() - 1), zone).date;
  // The preview shows what the caller may see elsewhere: the outlets where they hold reports.view (every outlet for an
  // organization-wide role), and the week's profit lines (food cost, wastage, stock losses, supplier prices) only where
  // they hold the owner dashboard. The scheduled digest itself goes to the owner and covers everything.
  const outletIds = ctx.isOrgWide ? undefined : ctx.outletIds.filter((id) => can(ctx, "reports.view", id));
  return buildDigest(db, ctx.organizationId, d, { outletIds, profit: (outletId) => can(ctx, "dashboard.owner", outletId) });
}

// ---------------------------------------------------------------- weekly

/** One outlet's finished week (Monday to Sunday business days) against the week before. */
export type WeeklyOutlet = {
  outletId: string; name: string;
  orders: number; revenue: number; averageOrder: number;
  ordersBefore: number; revenueBefore: number;
  /** Change in revenue against the week before, in percent (one decimal); null when the week before had none. */
  revenueChangePct: number | null;
  topDishes: Array<{ name: string; qty: number }>;
  discounts: number; refunds: number; failedPrints: number; unhappyFeedback: number;
};
export type WeeklyDigest = { weekStart: string; weekEnd: string; restaurant: string; outlets: WeeklyOutlet[]; text: string };

const addDays = (date: string, n: number) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Monday of the week that contains `date` (YYYY-MM-DD). */
export const mondayOf = (date: string) => addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

/**
 * The weekly owner digest (must-do, customer success): for the week starting Monday `weekStart`, each real outlet's
 * paid orders, revenue net of refunds, average order, change against the week before, top three dishes, discounts,
 * refunds, failed prints and unhappy feedback. Training outlets are left out. Internal: callers authorize.
 */
export async function buildWeeklyDigest(db: PrismaClient, organizationId: string, weekStart: string): Promise<WeeklyDigest> {
  const settings = await getGrowthSettings(db, organizationId);
  const org = await db.organization.findUnique({ where: { id: organizationId }, select: { name: true } });
  const outlets = await db.outlet.findMany({ where: { organizationId, active: true, isTraining: false }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  const cals = await loadDayCalendars(db, outlets.map((o) => o.id));
  const weekEnd = addDays(weekStart, 6);
  const rows: WeeklyOutlet[] = [];
  for (const o of outlets) {
    const cal = cals.get(o.id)!;
    const range = (from: string) => ({ gte: businessDayRange(from, cal).start, lt: businessDayRange(addDays(from, 6), cal).end });
    const now = range(weekStart);
    const before = range(addDays(weekStart, -7));
    const paidWhere = (paidAt: { gte: Date; lt: Date }) => ({ organizationId, outletId: o.id, status: "PAID", paidAt });
    const sums = async (paidAt: { gte: Date; lt: Date }) => {
      // tenant-scope: paidWhere names the organization and the outlet
      const paid = await db.order.aggregate({ where: paidWhere(paidAt), _sum: { total: true, discount: true }, _count: true });
      // tenant-scope: filtered through the order, which carries the organization and outlet
      const refunded = await db.refund.aggregate({ where: { payment: { order: paidWhere(paidAt) } }, _sum: { amount: true } });
      return { orders: paid._count, revenue: money(D(paid._sum.total ?? 0).minus(D(refunded._sum.amount ?? 0))), discounts: money(D(paid._sum.discount ?? 0)), refunds: money(D(refunded._sum.amount ?? 0)) };
    };
    const [cur, prev] = [await sums(now), await sums(before)];
    // tenant-scope: filtered through the order, which carries the organization and outlet
    const top = await db.orderItem.groupBy({ by: ["name"], where: { kind: "ITEM", order: paidWhere(now) }, _sum: { qty: true }, orderBy: { _sum: { qty: "desc" } }, take: 3 });
    const failedPrints = await db.printJob.count({ where: { organizationId, outletId: o.id, status: "FAILED", createdAt: now } });
    const unhappyFeedback = await db.feedback.count({ where: { organizationId, outletId: o.id, createdAt: now, rating: { lte: settings.lowRatingMax } } });
    rows.push({
      outletId: o.id, name: o.name,
      orders: cur.orders, revenue: cur.revenue.toNumber(), averageOrder: cur.orders ? money(cur.revenue.div(cur.orders)).toNumber() : 0,
      ordersBefore: prev.orders, revenueBefore: prev.revenue.toNumber(),
      revenueChangePct: prev.revenue.isZero() ? null : Number(cur.revenue.minus(prev.revenue).div(prev.revenue).times(100).toDecimalPlaces(1).toString()),
      topDishes: top.map((t) => ({ name: t.name, qty: Number(D(t._sum.qty ?? 0).toDecimalPlaces(2).toString()) })),
      discounts: cur.discounts.toNumber(), refunds: cur.refunds.toNumber(), failedPrints, unhappyFeedback,
    });
  }
  const inr = (n: number) => `Rs.${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const lines = rows.map((r) => {
    const change = r.revenueChangePct === null ? "" : ` (${r.revenueChangePct >= 0 ? "+" : ""}${r.revenueChangePct}% vs the week before)`;
    const parts = [`${r.name}: ${r.orders} orders, ${inr(r.revenue)}${change}${r.orders ? `, avg ${inr(r.averageOrder)}` : ""}`];
    if (r.topDishes.length) parts.push(`Top: ${r.topDishes.map((t) => `${t.name} ${t.qty}`).join(", ")}`);
    const watch = [r.discounts ? `discounts ${inr(r.discounts)}` : "", r.refunds ? `refunds ${inr(r.refunds)}` : "", r.failedPrints ? `${r.failedPrints} failed prints` : "", r.unhappyFeedback ? `${r.unhappyFeedback} unhappy reviews` : ""].filter(Boolean);
    if (watch.length) parts.push(`Watch: ${watch.join(", ")}`);
    return parts.join(". ");
  });
  return { weekStart, weekEnd, restaurant: org?.name ?? "", outlets: rows, text: [`${org?.name ?? "RESTORA"} week ${weekStart} to ${weekEnd}`, ...lines].join("\n") };
}

