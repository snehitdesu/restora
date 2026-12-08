/**
 * Wastage trend for the owner (roadmap G-21): wastage, spoilage and staff meals at cost from the stock ledger (the cost
 * truth), by business day, week (Monday to Sunday) or month in each outlet's own calendar, with the item that cost the
 * most in each period. Only those three movement types count; sales consumption, production and counts are other
 * reports (CONSUMPTION_VARIANCE, COUNT_VARIANCE_TREND).
 *
 * Costs are shown, so it needs reports.view (the kitchen records wastage but does not see what it cost).
 */
import type { PrismaClient } from "@prisma/client";
import type { AccessContext } from "@/server/db/scope";
import { D, money, num } from "@/domain/money";
import { businessDayRange } from "@/domain/time";
import { authorizedOutletIds, bucketOf, type Granularity } from "@/server/services/analytics";
import { loadDayCalendars } from "@/server/services/businessDay";

export const WASTAGE_TREND_TYPES = ["WASTAGE", "SPOILAGE", "STAFF_MEAL"] as const;
/** Ledger rows read at most (wastage entries, not sales lines: a year of a busy outlet is far below this). */
export const WASTAGE_TREND_SCAN = 50_000;

export type WastageTrendRow = { period: string; wastage: number; spoilage: number; staffMeals: number; total: number; entries: number; topMaterial: string | null; topCost: number | null };

export async function wastageTrend(db: PrismaClient, ctx: AccessContext, f: { outletId?: string; from?: Date; to?: Date; granularity?: Granularity }): Promise<WastageTrendRow[]> {
  const ids = authorizedOutletIds(ctx, { outletId: f.outletId }, "reports.view");
  if (!ids.length) return [];
  const createdAt = f.from || f.to ? { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } : undefined;
  const [rows, calendars] = await Promise.all([
    db.inventoryLedger.findMany({
      where: { organizationId: ctx.organizationId, outletId: { in: ids }, txnType: { in: [...WASTAGE_TREND_TYPES] }, ...(createdAt ? { createdAt } : {}) },
      select: { outletId: true, createdAt: true, txnType: true, amount: true, materialId: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: WASTAGE_TREND_SCAN,
    }),
    loadDayCalendars(db, ids),
  ]);
  type Acc = { wastage: ReturnType<typeof D>; spoilage: ReturnType<typeof D>; staffMeals: ReturnType<typeof D>; entries: number; byMaterial: Map<string, ReturnType<typeof D>> };
  const buckets = new Map<string, Acc>();
  for (const r of rows) {
    const cal = calendars.get(r.outletId);
    if (!cal) continue;
    const key = bucketOf(businessDayRange(r.createdAt, cal).date, f.granularity ?? "week");
    const a = buckets.get(key) ?? buckets.set(key, { wastage: D(0), spoilage: D(0), staffMeals: D(0), entries: 0, byMaterial: new Map() }).get(key)!;
    const cost = D(r.amount).abs();
    if (r.txnType === "WASTAGE") a.wastage = a.wastage.plus(cost);
    else if (r.txnType === "SPOILAGE") a.spoilage = a.spoilage.plus(cost);
    else a.staffMeals = a.staffMeals.plus(cost);
    a.entries++;
    a.byMaterial.set(r.materialId, (a.byMaterial.get(r.materialId) ?? D(0)).plus(cost));
  }
  const tops = new Map([...buckets].map(([k, a]) => [k, [...a.byMaterial].sort((x, y) => y[1].comparedTo(x[1]) || x[0].localeCompare(y[0]))[0] ?? null]));
  const materialIds = [...new Set([...tops.values()].flatMap((t) => (t ? [t[0]] : [])))];
  const names = new Map(
    materialIds.length ? (await db.material.findMany({ where: { organizationId: ctx.organizationId, id: { in: materialIds } }, select: { id: true, name: true } })).map((m) => [m.id, m.name]) : [],
  );
  return [...buckets.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([period, a]) => {
      const top = tops.get(period) ?? null;
      return {
        period,
        wastage: num(money(a.wastage)),
        spoilage: num(money(a.spoilage)),
        staffMeals: num(money(a.staffMeals)),
        total: num(money(a.wastage.plus(a.spoilage).plus(a.staffMeals))),
        entries: a.entries,
        topMaterial: top ? names.get(top[0]) ?? null : null,
        topCost: top ? num(money(top[1])) : null,
      };
    });
}
