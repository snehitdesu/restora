/**
 * Owner profit cockpit (roadmap G-20): the week's profit picture on the first screen, composed read-only from the
 * services that already compute each figure. Nothing new is estimated here; each card states its basis and window, and
 * carries one action.
 *
 * Window: the last COCKPIT_DAYS completed business days of the outlet (today excluded: a partly traded day would always
 * look worse). Price rises use the purchasing rule's own window (INSIGHT_RULES.priceRecentDays), and say so.
 *
 *  - Food cost % and gross profit: from the settled order lines of the window (ownerDashboard.lineCoverage, the same
 *    arithmetic as the headline coverage), costed lines only: Σ lineCost ÷ Σ their value after discount. Settled orders
 *    include refunded ones, so the basis is "before refunds", as for the headline coverage. When less than
 *    COCKPIT_COVERAGE_MIN % of the sales carry a cost, no food-cost % is given ("not enough recipes yet"): a figure from a
 *    small part of the menu would mislead.
 *  - Best and weakest dishes: menuEngineering (margin at today's price and plate cost); only dishes sold in the window.
 *  - Stock missing at a count: the largest count loss in the window (consumptionVariance), never wastage (shown apart, so
 *    the same rupees are never counted twice). No approved count in the window is said as such, never as ₹0.
 *  - Wastage: recorded wastage, spoilage and staff meals at cost (consumptionVariance totals).
 *  - Price rises: insights.materialPriceChanges, rises only.
 *
 * Authorization: `dashboard.owner` at the outlet, then each underlying service applies its own permission; a section
 * the person may not see says so instead of failing the page.
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess, ForbiddenError, NotFoundError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { D, money, num } from "@/domain/money";
import { addDays, businessDayRange } from "@/domain/time";
import { coverageRatio, displayPct } from "@/domain/dashboardHeadlines";
import { outletDayCalendar } from "@/server/services/businessDay";
import { analyticsInternals } from "@/server/services/analytics";
import { lineCoverage, settledCostLines } from "@/server/services/ownerDashboard";
import { menuEngineering } from "@/server/services/menuEngineering";
import { consumptionVariance } from "@/server/services/variance";
import { INSIGHT_RULES, materialPriceChanges } from "@/server/services/insights";

/** Completed business days the cockpit looks back over. */
export const COCKPIT_DAYS = 7;
/** Below this share of sales carrying a recipe cost, no food-cost % is stated. */
export const COCKPIT_COVERAGE_MIN = 50;
/** Dishes listed as best and as weakest. */
export const COCKPIT_DISHES = 3;

type Section<T> = ({ state: "NOT_ALLOWED" }) | T;
export type CockpitDish = { menuItemId: string; name: string; sold: number; marginPct: number; totalMargin: number; highCost: boolean; label: string | null };

export type ProfitCockpit = {
  outlet: { id: string; name: string };
  asOf: string;
  /** Business dates covered (inclusive). */
  window: { from: string; to: string; days: number };
  foodCost:
    | { state: "NO_SALES" }
    | { state: "NOT_ENOUGH_RECIPES"; coveragePct: number; soldValue: number; costedSales: number }
    | { state: "OK"; pct: number; coveragePct: number; soldValue: number; costedSales: number; costedCost: number; grossProfit: number };
  dishes: Section<{ state: "OK"; best: CockpitDish[]; weakest: CockpitDish[] } | { state: "INSUFFICIENT"; reason: string }>;
  countLoss: Section<{ state: "NO_COUNT" } | { state: "NO_LOSS"; counts: number } | { state: "OK"; counts: number; top: { materialId: string; name: string; unit: string | null; qty: number; cost: number }; totalCost: number }>;
  wastage: Section<{ state: "NONE" } | { state: "OK"; cost: number; topName: string | null; topCost: number | null }>;
  priceRises: Section<{ state: "NONE"; days: number } | { state: "OK"; days: number; count: number; rises: Array<{ materialId: string; material: string; vendor: string; latest: number; prior: number; changePct: number }> }>;
};

/**
 * Best dishes by contribution (margin x portions sold), weakest by margin %, from dishes that sold: an unsold dish is
 * neither (it would always look weakest). A dish is never in both lists.
 */
export function pickDishes(rows: CockpitDish[], n = COCKPIT_DISHES): { best: CockpitDish[]; weakest: CockpitDish[] } {
  const sold = rows.filter((r) => r.sold > 0);
  const best = [...sold].sort((a, b) => b.totalMargin - a.totalMargin || a.name.localeCompare(b.name)).slice(0, n);
  const bestIds = new Set(best.map((d) => d.menuItemId));
  const weakest = sold.filter((d) => !bestIds.has(d.menuItemId)).sort((a, b) => a.marginPct - b.marginPct || a.name.localeCompare(b.name)).slice(0, n);
  return { best, weakest };
}

/** A section the person may not see says so; any other error still fails the request. */
async function allowed<T>(f: () => Promise<T>): Promise<T | { state: "NOT_ALLOWED" }> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof ForbiddenError) return { state: "NOT_ALLOWED" };
    throw e;
  }
}

export async function profitCockpit(db: PrismaClient, ctx: AccessContext, input: { outletId: string; now?: Date }): Promise<ProfitCockpit> {
  const { outletId } = input;
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "dashboard.owner", outletId);
  const outlet = await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { id: true, name: true } });
  if (!outlet) throw new NotFoundError("Outlet not found");

  const now = input.now ?? new Date();
  const cal = await outletDayCalendar(db, outletId);
  const today = businessDayRange(now, cal);
  const first = businessDayRange(addDays(today.date, -COCKPIT_DAYS), cal);
  const window = { gte: first.start, lt: today.start };
  const inclusive = { from: first.start, to: new Date(today.start.getTime() - 1) };

  const [orders, summary, dishes, variance, counts, rises] = await Promise.all([
    settledCostLines(db, ctx, outletId, window),
    analyticsInternals.salesSummary(db, ctx, [outletId], inclusive),
    allowed(() => menuEngineering(db, ctx, { outletId, ...inclusive })),
    allowed(() => consumptionVariance(db, ctx, { outletId, ...inclusive })),
    db.stockCount.count({ where: { organizationId: ctx.organizationId, outletId, status: "APPROVED", approvedAt: { gte: window.gte, lt: window.lt } } }),
    allowed(() => materialPriceChanges(db, ctx, outletId, now)),
  ]);

  // Food cost % and gross profit on the costed lines; coverage on the headline's basis (sales before refunds).
  const { covered, costedCost } = lineCoverage(orders);
  const soldValue = D(summary.grossSales).minus(D(summary.discounts));
  const coverage = coverageRatio(covered, soldValue);
  const foodCost: ProfitCockpit["foodCost"] =
    coverage === null ? { state: "NO_SALES" }
    : coverage < COCKPIT_COVERAGE_MIN ? { state: "NOT_ENOUGH_RECIPES", coveragePct: displayPct(coverage)!, soldValue: num(money(soldValue)), costedSales: num(money(covered)) }
    : {
        state: "OK", pct: num(money(costedCost.div(covered).times(100))), coveragePct: displayPct(coverage)!, soldValue: num(money(soldValue)),
        costedSales: num(money(covered)), costedCost: num(money(costedCost)), grossProfit: num(money(covered.minus(costedCost))),
      };

  // Best by contribution this week, weakest by margin %; only dishes that sold.
  let dishSection: ProfitCockpit["dishes"];
  if ("state" in dishes) dishSection = dishes;
  else if (!dishes.sufficient) dishSection = { state: "INSUFFICIENT", reason: dishes.insufficientReason ?? "Not enough costed dishes to compare." };
  else dishSection = { state: "OK", ...pickDishes(dishes.rows.map((r) => ({ menuItemId: r.menuItemId, name: r.name, sold: r.sold, marginPct: r.marginPct, totalMargin: r.totalMargin, highCost: r.highCost, label: r.label }))) };

  // Count loss and wastage, kept apart.
  let countLoss: ProfitCockpit["countLoss"];
  let wastage: ProfitCockpit["wastage"];
  if ("state" in variance) {
    countLoss = variance;
    wastage = variance;
  } else {
    const losses = variance.rows.filter((r) => r.countLossCost > 0).sort((a, b) => b.countLossCost - a.countLossCost || a.name.localeCompare(b.name));
    countLoss = counts === 0 ? { state: "NO_COUNT" }
      : !losses.length ? { state: "NO_LOSS", counts }
      : { state: "OK", counts, top: { materialId: losses[0].materialId, name: losses[0].name, unit: losses[0].unit, qty: losses[0].countLossQty, cost: losses[0].countLossCost }, totalCost: num(money(losses.reduce((a, r) => a.plus(r.countLossCost), D(0)))) };
    const wasted = variance.rows.filter((r) => r.wastageCost > 0).sort((a, b) => b.wastageCost - a.wastageCost || a.name.localeCompare(b.name));
    wastage = variance.totals.wastageCost > 0 ? { state: "OK", cost: variance.totals.wastageCost, topName: wasted[0]?.name ?? null, topCost: wasted[0]?.wastageCost ?? null } : { state: "NONE" };
  }

  const priceRises: ProfitCockpit["priceRises"] = "state" in rises ? rises : (() => {
    const up = rises.filter((c) => c.changePct > 0).sort((a, b) => b.changePct - a.changePct || a.material.localeCompare(b.material));
    return up.length
      ? { state: "OK" as const, days: INSIGHT_RULES.priceRecentDays, count: up.length, rises: up.slice(0, 3).map((c) => ({ materialId: c.materialId, material: c.material, vendor: c.vendor, latest: c.latest, prior: c.prior, changePct: c.changePct })) }
      : { state: "NONE" as const, days: INSIGHT_RULES.priceRecentDays };
  })();

  return {
    outlet,
    asOf: now.toISOString(),
    window: { from: first.date, to: addDays(today.date, -1), days: COCKPIT_DAYS },
    foodCost,
    dishes: dishSection,
    countLoss,
    wastage,
    priceRises,
  };
}
