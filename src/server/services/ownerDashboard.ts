/**
 * Owner Dashboard headline query service (Phase 1, Slice 1A).
 *
 * Loads one outlet's figures for its current business day and hands them to the pure rules in
 * domain/dashboardHeadlines.ts. Nothing is estimated or filled in: every number comes from orders, order lines,
 * payments, refunds and day closes, and every figure that cannot be stated carries its state instead
 * ("No paying orders", "Not closed", "Insufficient data", H3 "Incomplete").
 *
 * Authorization: `dashboard.owner` at the outlet (an explicit grant, rbac.EXPLICIT_GRANT_ONLY / finding S-2), after
 * the outlet-access check. Every query is scoped by organizationId and outletId.
 *
 * Definitions (one source each):
 *  - Business day: the outlet's day calendar (businessDay.outletDayCalendar), [start, end).
 *  - H1 net sales: analytics salesSummary over the day: Σ subtotal − Σ discount − refunds ex-tax dated in the day,
 *    settled orders (PAID, REFUNDED) by order time. The same figure the sales reports show.
 *  - Comparison and trailing average: H1 net sales of the same weekday 7, 14, 21 and 28 days earlier, with that day's
 *    latest DayClose revision deciding "closed" (dayLock semantics: CLOSED while the latest revision is CLOSED). While
 *    today is open, each earlier day counts only up to the same time of its business day (h1.basis SAME_TIME).
 *  - AOV: settled orders of the day (domain averageOrderValue: ex-tax, after discount, zero-value orders excluded).
 *  - H2 coverage: Σ value of settled order lines with a recorded cost (OrderItem.lineCost not null, set when the sale
 *    consumed stock through its recipe) after the line's share of the order discount, ÷ today's sales before refunds
 *    (gross − discounts: the same basis as the numerator, so it never exceeds 100%; finding F1). Coverage reads
 *    the order line itself, never the inventory ledger: SALE_CONSUMPTION rows are not reliably linked to their order
 *    (finding V-14, see OWNER_DASHBOARD_IMPLEMENTATION_STATUS.md).
 *  - H2 gaps (roadmap G-24): the dishes behind the uncovered value, largest first (TOP_COVERAGE_GAPS of them), each with
 *    why it carries no cost: NO_RECIPE (the dish has no approved recipe), NOT_COSTED (it has one, but the sale did not
 *    record a cost: stock not consumed), OPEN_ITEM (typed at the counter, not on the menu: it can never carry a cost).
 *  - H3: orders of the day that reached the bill (BILLED, PAID, REFUNDED), excluding aggregator and manual orders and
 *    zero-due orders; their payments and the refunds on them dated in the day (domain collectedAgainstBilled).
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess, NotFoundError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { D, money } from "@/domain/money";
import { addDays, businessDayRange, businessDateKey, type DayCalendar } from "@/domain/time";
import { outletDayCalendar } from "@/server/services/businessDay";
import { analyticsInternals, SETTLED_ORDER_STATUSES } from "@/server/services/analytics";
import { closuresByDate } from "@/server/services/operatingCalendar";
import { targetForDate } from "@/server/services/salesTargets";
import { apportionOrderDiscount } from "@/server/services/orders";
import {
  averageOrderValue,
  classifyCoverage,
  collectedAgainstBilled,
  coverageRatio,
  displayPct,
  sameWeekdayChange,
  trailingWeekdayAverage,
  type AovResult,
  type ComparisonResult,
  type CoverageState,
  type H3Result,
  type PastDay,
  type TrailingResult,
  targetProgress,
  type TargetProgress,
  type PaceDay,
} from "@/domain/dashboardHeadlines";

/** Orders that reached the bill: the H3 population (CANCELLED and still-open orders are not billed). */
export const H3_ORDER_STATUSES = ["BILLED", "PAID", "REFUNDED"];
/** Excluded from H3: money for these is collected elsewhere (aggregator payouts) or entered as already settled. */
export const H3_EXCLUDED_CHANNELS = ["AGGREGATOR"];
export const H3_EXCLUDED_SOURCES = ["ZOMATO", "SWIGGY", "MANUAL"];
/** Dishes listed behind the recipe-coverage figure (roadmap G-24). */
export const TOP_COVERAGE_GAPS = 5;
export type CoverageGapReason = "NO_RECIPE" | "NOT_COSTED" | "OPEN_ITEM";
export type CoverageGap = { menuItemId: string | null; name: string; lines: number; value: number; reason: CoverageGapReason };

/** Weeks looked back for the trailing same-weekday average. */
export const TRAILING_WEEKS = 4;

export type DayCloseState = "OPEN" | "CLOSED";

export type OwnerDashboardHeadlines = {
  outlet: { id: string; name: string; timezone: string };
  businessDate: string;
  /** When these figures were read (ISO instant). Every figure is "as of" this moment. */
  asOf: string;
  /** The business day's close state: an OPEN day's figures are still changing. */
  dayStatus: DayCloseState;
  /** True when the day has no settled order and no billed order: nothing to show yet. */
  empty: boolean;
  h1: {
    netSales: number;
    grossSales: number;
    discounts: number;
    refundsExTax: number;
    settledOrders: number;
    /** PLANNED_CLOSURE: the comparison day was a planned closure (operating calendar, Slice 1B), with its reason. */
    comparison: (ComparisonResult | { state: "PLANNED_CLOSURE"; reason: string }) & { date: string };
    trailing: TrailingResult & { dates: string[] };
    /** Today is a planned closure (Slice 1B), with its reason; null otherwise. */
    todayClosure: string | null;
    /**
     * SAME_TIME while today is open: each earlier day counts only up to the same time of day as now (today's figures
     * are partial, so a whole earlier day would always look bigger). FULL_DAY once today is closed.
     */
    basis: "SAME_TIME" | "FULL_DAY";
  };
  aov: AovResult;
  h2: {
    state: CoverageState;
    /** Unrounded coverage % (classification uses this), null when there are no sales. */
    pct: number | null;
    /** One-decimal display value. */
    displayPct: number | null;
    coveredValue: number;
    /**
     * The denominator: today's sales before refunds (gross − discounts, ex-tax), the same basis as coveredValue, so
     * coverage can never exceed 100%. (H1 net sales also subtracts refunds, which are not attributed to lines.)
     */
    soldValue: number;
    /** Settled lines with no recorded cost (no recipe, unmapped, or stock not consumed). */
    uncoveredLines: number;
    /** The dishes behind the uncovered value, largest first (at most TOP_COVERAGE_GAPS), and how many there are in all. */
    gaps: CoverageGap[];
    gapDishes: number;
  };
  h3: H3Result & { ordersConsidered: number; excludedOrders: number };
  /** Slice 1C: today's net sales (H1) against the day's sales target; NONE when no target is set. */
  target: TargetProgress;
};

/** One settled order line as the coverage figures read it (kind ITEM only; charges are never cooked). */
export type CoverageOrder = { discount: Prisma.Decimal.Value; items: Array<{ lineTotal: Prisma.Decimal.Value; lineCost: Prisma.Decimal.Value | null; menuItemId: string | null; name: string }> };
type GapAcc = { menuItemId: string | null; name: string; lines: number; value: Prisma.Decimal };

/** Settled orders of a window with the line fields the coverage figures need (organization and outlet scoped). */
export function settledCostLines(db: PrismaClient, ctx: AccessContext, outletId: string, window: { gte: Date; lt: Date }) {
  return db.order.findMany({
    where: { organizationId: ctx.organizationId, outletId, status: { in: SETTLED_ORDER_STATUSES }, createdAt: window },
    select: { id: true, subtotal: true, discount: true, items: { where: { kind: "ITEM" }, select: { lineTotal: true, lineCost: true, menuItemId: true, name: true }, orderBy: { id: "asc" } } },
  });
}

/**
 * H2 arithmetic for any window (the headlines' day, the profit cockpit's week: one definition, so they never disagree).
 * Each line's value is after its share of the order discount. A line with a recorded cost (lineCost, set when the sale
 * consumed stock through its recipe) adds its value to `covered` and its cost to `costedCost`; any other line is a gap,
 * grouped by dish (an open item by the name typed for it).
 */
export function lineCoverage(orders: CoverageOrder[]) {
  let covered = D(0);
  let costedCost = D(0);
  let uncoveredLines = 0;
  const gapBy = new Map<string, GapAcc>();
  for (const o of orders) {
    const nets = o.items.map((it) => D(it.lineTotal));
    const shares = apportionOrderDiscount(nets, o.discount);
    o.items.forEach((it, i) => {
      const value = nets[i].minus(shares[i]);
      if (it.lineCost === null) {
        uncoveredLines++;
        const key = it.menuItemId ?? `open:${it.name}`;
        const g = gapBy.get(key) ?? gapBy.set(key, { menuItemId: it.menuItemId, name: it.name, lines: 0, value: D(0) }).get(key)!;
        g.lines++;
        g.value = g.value.plus(value);
      } else {
        covered = covered.plus(value);
        costedCost = costedCost.plus(D(it.lineCost));
      }
    });
  }
  return { covered, costedCost, uncoveredLines, gapBy };
}

/** The largest gaps (G-24), each with why it has no cost: no approved recipe, not costed at the sale, or an open item. */
export async function coverageGaps(db: PrismaClient, ctx: AccessContext, gapBy: Map<string, GapAcc>, top = TOP_COVERAGE_GAPS): Promise<CoverageGap[]> {
  const topGaps = [...gapBy.values()].sort((a, b) => b.value.comparedTo(a.value) || a.name.localeCompare(b.name)).slice(0, top);
  const gapMenuIds = topGaps.flatMap((g) => (g.menuItemId ? [g.menuItemId] : []));
  const withRecipe = new Set(
    gapMenuIds.length
      ? (await db.recipe.findMany({ where: { organizationId: ctx.organizationId, menuItemId: { in: gapMenuIds }, active: true, versions: { some: { status: "APPROVED" } } }, select: { menuItemId: true } })).map((r) => r.menuItemId)
      : [],
  );
  return topGaps.map((g) => ({
    menuItemId: g.menuItemId, name: g.name, lines: g.lines, value: money(g.value).toNumber(),
    reason: g.menuItemId === null ? "OPEN_ITEM" : withRecipe.has(g.menuItemId) ? "NOT_COSTED" : "NO_RECIPE",
  }));
}

type Day = { date: string; start: Date; end: Date };

const dayOf = (date: string, cal: DayCalendar): Day => businessDayRange(date, cal);
/** The day as an inclusive analytics filter (salesSummary filters with lte). */
const inclusive = (d: Day) => ({ from: d.start, to: new Date(d.end.getTime() - 1) });

export async function ownerDashboardHeadlines(db: PrismaClient, ctx: AccessContext, input: { outletId: string; now?: Date }): Promise<OwnerDashboardHeadlines> {
  const { outletId } = input;
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "dashboard.owner", outletId);
  const outlet = await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { id: true, name: true, timezone: true } });
  if (!outlet) throw new NotFoundError("Outlet not found");

  const now = input.now ?? new Date();
  const cal = await outletDayCalendar(db, outletId);
  const today = businessDayRange(now, cal);
  const past = Array.from({ length: TRAILING_WEEKS }, (_, i) => dayOf(addDays(today.date, -7 * (i + 1)), cal));
  const ids = [outletId];
  const window = { gte: today.start, lt: today.end };

  // Latest revision per business date decides closed (rows come newest revision first).
  const dayKeys = [today, ...past].map((d) => businessDateKey(d.date, cal));
  const [closes, closures] = await Promise.all([
    db.dayClose.findMany({
      where: { organizationId: ctx.organizationId, outletId, businessDate: { in: dayKeys } },
      orderBy: { revision: "desc" },
      select: { businessDate: true, status: true },
    }),
    // Operating calendar (Slice 1B): planned closures leave the comparisons with their reason.
    closuresByDate(db, ctx.organizationId, outletId, dayKeys),
  ]);
  const dayTarget = await targetForDate(db, ctx.organizationId, outletId, today.date);
  const latest = new Map<string, string>();
  for (const c of closes) {
    const k = c.businessDate.toISOString().slice(0, 10);
    if (!latest.has(k)) latest.set(k, c.status);
  }
  const isClosed = (date: string) => latest.get(date) === "CLOSED";
  const todayClosed = isClosed(today.date);
  // While today is open, earlier days are compared up to the same point of their business day (finding F2).
  const elapsedMs = Math.max(0, Math.min(now.getTime(), today.end.getTime()) - today.start.getTime());
  const pastWindow = (d: Day) => (todayClosed ? inclusive(d) : { from: d.start, to: new Date(Math.min(d.start.getTime() + elapsedMs, d.end.getTime()) - 1) });

  const [summaries, settled, h3Orders] = await Promise.all([
    Promise.all([analyticsInternals.salesSummary(db, ctx, ids, inclusive(today)), ...past.map((d) => analyticsInternals.salesSummary(db, ctx, ids, pastWindow(d)))]),
    settledCostLines(db, ctx, outletId, window),
    db.order.findMany({
      where: { organizationId: ctx.organizationId, outletId, status: { in: H3_ORDER_STATUSES }, createdAt: window },
      select: {
        id: true, channel: true, source: true, total: true,
        payments: { select: { status: true, amount: true, refunds: { where: { createdAt: window }, select: { amount: true } } } },
      },
    }),
  ]);

  // H1, comparison and trailing average.
  const [todaySummary, ...pastSummaries] = summaries;
  const pastDays: PastDay[] = past.map((d, i) => ({ date: d.date, netSales: pastSummaries[i].netSales, closed: isClosed(d.date), plannedClosure: closures.has(d.date) }));
  const lastWeek = pastDays[0];
  const comparison: OwnerDashboardHeadlines["h1"]["comparison"] = closures.has(lastWeek.date)
    ? { state: "PLANNED_CLOSURE", reason: closures.get(lastWeek.date)!, date: lastWeek.date }
    : { ...sameWeekdayChange(todaySummary.netSales, { netSales: lastWeek.netSales, closed: lastWeek.closed }), date: lastWeek.date };
  const trailingRaw = trailingWeekdayAverage(pastDays);
  // Name the closure's own reason ("Planned closure: Diwali").
  const named = (x: { date: string; reason: string }) => (x.reason === "Planned closure" && closures.has(x.date) ? { ...x, reason: `Planned closure: ${closures.get(x.date)}` } : x);
  const trailing = { ...trailingRaw, excluded: trailingRaw.excluded.map(named), dates: pastDays.map((d) => d.date) };

  // Slice 1C pace: while today is open and has a target, how much of a whole day earlier same weekdays had sold by now.
  // Their same-time figures are pastSummaries; whole days are read only here (FULL_DAY basis already has them).
  let paceDays: PaceDay[] | null = null;
  if (dayTarget && !todayClosed) {
    const fullDays = await Promise.all(past.map((d) => analyticsInternals.salesSummary(db, ctx, ids, inclusive(d))));
    paceDays = past.map((d, i) => ({ sameTime: pastSummaries[i].netSales, fullDay: fullDays[i].netSales, closed: isClosed(d.date), plannedClosure: closures.has(d.date) }));
  }

  // AOV.
  const aov = averageOrderValue(settled.map((o) => ({ subtotal: o.subtotal, discount: o.discount })));

  // H2: covered line value after each line's share of the order discount.
  const { covered, uncoveredLines, gapBy } = lineCoverage(settled);
  const gaps = await coverageGaps(db, ctx, gapBy);
  // Same basis on both sides (finding F1): sales before refunds. Refunds are not attributed to lines.
  const soldValue = D(todaySummary.grossSales).minus(D(todaySummary.discounts));
  const pct = coverageRatio(covered, soldValue);

  // H3.
  const eligible = (o: (typeof h3Orders)[number]) => !H3_EXCLUDED_CHANNELS.includes(o.channel) && !H3_EXCLUDED_SOURCES.includes(o.source) && D(o.total).gt(0);
  const h3Input = h3Orders.map((o) => ({ id: o.id, eligible: eligible(o), total: o.total, payments: o.payments.map((p) => ({ status: p.status, amount: p.amount })) }));
  const h3Refunds = h3Orders.flatMap((o) => o.payments.flatMap((p) => p.refunds.map((r) => ({ orderId: o.id, amount: r.amount }))));
  const h3 = collectedAgainstBilled(h3Input, h3Refunds);
  const eligibleCount = h3Input.filter((o) => o.eligible).length;

  return {
    outlet,
    businessDate: today.date,
    asOf: now.toISOString(),
    dayStatus: todayClosed ? "CLOSED" : "OPEN",
    empty: settled.length === 0 && h3Orders.length === 0,
    h1: {
      netSales: todaySummary.netSales,
      grossSales: todaySummary.grossSales,
      discounts: todaySummary.discounts,
      refundsExTax: todaySummary.refundsExTax,
      settledOrders: todaySummary.orders,
      comparison,
      trailing,
      todayClosure: closures.get(today.date) ?? null,
      basis: todayClosed ? "FULL_DAY" : "SAME_TIME",
    },
    aov,
    h2: {
      state: classifyCoverage(pct),
      pct,
      displayPct: displayPct(pct),
      coveredValue: money(covered).toNumber(),
      soldValue: money(soldValue).toNumber(),
      uncoveredLines,
      gaps,
      gapDishes: gapBy.size,
    },
    h3: { ...h3, ordersConsidered: eligibleCount, excludedOrders: h3Input.length - eligibleCount },
    target: targetProgress(todaySummary.netSales, dayTarget, paceDays),
  };
}
