/**
 * Stock demand forecasting (V6 increment 10; docs/v6/FORECASTING_SPECIFICATION.md). The model is domain/forecast.ts
 * (pure); this service feeds it from the inventory ledger, applies overrides, records forecasts for accuracy, and turns
 * a shortfall into a DRAFT indent (never a purchase order: the indent goes through the normal approval workflow).
 *
 *  - Usage = −Σ qty of the usage movements (reorder.USAGE_TYPES), bucketed by the outlet's business day (increment 1),
 *    from the first day the material was used, up to 56 days, ending yesterday.
 *  - inventory.view to read; inventory.adjust or purchase.create to override or record; indent.create for a draft
 *    indent. Tenant-scoped: another organization's outlet is not found.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError, NotFoundError, ValidationError, assertOutletAccess } from "@/server/db/scope";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { assertCan, can } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { runInTx } from "@/server/services/_workflow";
import { outletCalendar } from "@/server/services/businessDay";
import { USAGE_TYPES } from "@/server/services/reorder";
import { createIndentInTx } from "@/server/services/procurement";
import { businessDayRange } from "@/domain/time";
import { MAX_HISTORY_DAYS, MAX_HORIZON_DAYS, dailySeries, forecastAccuracy, forecastDemand, type Forecast } from "@/domain/forecast";

export const FORECAST_MODEL_VERSION = "v6-weekday-level-1";

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function access(db: PrismaClient, ctx: AccessContext, outletId: string) {
  await assertOutletInOrg(db, ctx, outletId); // another organization's outlet: 404
  assertOutletAccess(ctx, outletId);
}
function assertPlanner(ctx: AccessContext, outletId: string) {
  if (!can(ctx, "inventory.adjust", outletId) && !can(ctx, "purchase.create", outletId)) throw new ForbiddenError("Missing permission to change forecasts (inventory.adjust or purchase.create)");
}

/** Daily usage per material at the outlet, from `from` to `to` (business dates, inclusive). */
async function usageByDay(db: PrismaClient, ctx: AccessContext, outletId: string, from: string, to: string, materialIds?: string[]) {
  const cal = await outletCalendar(db, ctx, outletId);
  const start = businessDayRange(from, cal).start;
  const end = businessDayRange(to, cal).end;
  const rows = await db.inventoryLedger.findMany({
    where: { organizationId: ctx.organizationId, outletId, txnType: { in: [...USAGE_TYPES] }, createdAt: { gte: start, lt: end }, ...(materialIds ? { materialId: { in: materialIds } } : {}) },
    select: { materialId: true, qty: true, createdAt: true },
  });
  const by = new Map<string, Array<{ date: string; qty: number }>>();
  for (const r of rows) {
    const list = by.get(r.materialId) ?? [];
    list.push({ date: businessDayRange(r.createdAt, cal).date, qty: -Number(r.qty) }); // usage rows are negative stock movements
    by.set(r.materialId, list);
  }
  return { by, cal };
}

const forecastQuery = z.object({ outletId: z.string().min(1), horizon: z.coerce.number().int().min(1).max(MAX_HORIZON_DAYS).default(7), materialId: z.string().optional() });

export type ForecastRow = {
  material: { id: string; name: string; unit: string };
  startDate: string;
  forecast: Forecast;
  onHand: number;
  /** The total the plan uses: the override when there is one, else the model's. */
  plannedTotal: number | null;
  shortfall: number | null;
  override: { total: number; reason: string; createdAt: Date } | null;
};

/** Forecasts for the outlet's materials that were used in the last 56 days. */
export async function forecastOutlet(db: PrismaClient, ctx: AccessContext, input: z.input<typeof forecastQuery>): Promise<{ startDate: string; horizon: number; modelVersion: string; rows: ForecastRow[] }> {
  const q = forecastQuery.parse(input);
  await access(db, ctx, q.outletId);
  assertCan(ctx, "inventory.view", q.outletId);
  const cal = await outletCalendar(db, ctx, q.outletId);
  const today = businessDayRange(new Date(), cal).date;
  const yesterday = addDays(today, -1);
  const from = addDays(today, -MAX_HISTORY_DAYS);
  const { by } = await usageByDay(db, ctx, q.outletId, from, yesterday, q.materialId ? [q.materialId] : undefined);
  const ids = [...by.keys()];
  if (!ids.length) return { startDate: today, horizon: q.horizon, modelVersion: FORECAST_MODEL_VERSION, rows: [] };
  const [materials, stock, overrides] = await Promise.all([
    db.material.findMany({ where: { organizationId: ctx.organizationId, id: { in: ids } }, select: { id: true, name: true, baseUnit: { select: { code: true } } } }),
    db.inventoryLedger.groupBy({ by: ["materialId"], where: { organizationId: ctx.organizationId, outletId: q.outletId, materialId: { in: ids } }, _sum: { qty: true } }),
    db.forecastOverride.findMany({ where: { organizationId: ctx.organizationId, outletId: q.outletId, materialId: { in: ids }, startDate: today, horizon: q.horizon }, orderBy: { createdAt: "desc" } }),
  ]);
  const rows: ForecastRow[] = [];
  for (const m of materials.sort((a, b) => a.name.localeCompare(b.name))) {
    const usage = by.get(m.id) ?? [];
    const first = usage.reduce((a, u) => (u.date < a ? u.date : a), yesterday);
    const forecast = forecastDemand(dailySeries(usage, first, yesterday), q.horizon, m.baseUnit?.code ?? "");
    const onHand = Number(stock.find((s) => s.materialId === m.id)?._sum.qty ?? 0);
    const o = overrides.find((x) => x.materialId === m.id) ?? null;
    const plannedTotal = o ? o.total : forecast.status === "OK" ? forecast.total : null;
    rows.push({
      material: { id: m.id, name: m.name, unit: m.baseUnit?.code ?? "" }, startDate: today, forecast, onHand,
      plannedTotal, shortfall: plannedTotal === null ? null : Math.max(0, Math.round((plannedTotal - Math.max(0, onHand)) * 1000) / 1000),
      override: o ? { total: o.total, reason: o.reason, createdAt: o.createdAt } : null,
    });
  }
  return { startDate: today, horizon: q.horizon, modelVersion: FORECAST_MODEL_VERSION, rows };
}

const overrideSchema = z.object({ outletId: z.string().min(1), materialId: z.string().min(1), horizon: z.number().int().min(1).max(MAX_HORIZON_DAYS), total: z.number().nonnegative().max(1e9), reason: z.string().trim().min(3).max(300) }).strict();

/** Override the forecast total for today's horizon, with a reason (audited; the model's number is kept). */
export async function saveForecastOverride(ctx: AccessContext, input: z.input<typeof overrideSchema>, db: PrismaClient = prisma) {
  const d = overrideSchema.parse(input);
  await access(db, ctx, d.outletId);
  assertPlanner(ctx, d.outletId);
  const material = await db.material.findFirst({ where: { id: d.materialId, organizationId: ctx.organizationId }, select: { id: true } });
  if (!material) throw new NotFoundError("Material not found");
  const current = await forecastOutlet(db, ctx, { outletId: d.outletId, horizon: d.horizon, materialId: d.materialId });
  const row = current.rows[0];
  const modelTotal = row?.forecast.status === "OK" ? row.forecast.total : null;
  return runInTx(db, async (tx) => {
    const o = await tx.forecastOverride.create({ data: { organizationId: ctx.organizationId, outletId: d.outletId, materialId: d.materialId, startDate: current.startDate, horizon: d.horizon, total: d.total, modelTotal, reason: d.reason, createdById: ctx.userId === "system" ? null : ctx.userId } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "ForecastOverride", entityId: o.id, outletId: d.outletId, before: { modelTotal, previous: row?.override?.total ?? null }, after: { total: d.total, reason: d.reason, horizon: d.horizon, startDate: current.startDate } });
    return o;
  });
}

const recordSchema = z.object({ outletId: z.string().min(1), horizon: z.number().int().min(1).max(MAX_HORIZON_DAYS).default(7) }).strict();

/** Record today's forecasts (one per material and horizon; recording again the same day keeps the first). */
export async function recordForecasts(ctx: AccessContext, input: z.input<typeof recordSchema>, db: PrismaClient = prisma) {
  const d = recordSchema.parse(input);
  await access(db, ctx, d.outletId);
  assertPlanner(ctx, d.outletId);
  const f = await forecastOutlet(db, ctx, { outletId: d.outletId, horizon: d.horizon });
  let recorded = 0;
  for (const r of f.rows) {
    if (r.forecast.status !== "OK") continue;
    if (await db.forecastSnapshot.findFirst({ where: { organizationId: ctx.organizationId, outletId: d.outletId, materialId: r.material.id, startDate: f.startDate, horizon: d.horizon } })) continue;
    try {
      await db.forecastSnapshot.create({ data: { organizationId: ctx.organizationId, outletId: d.outletId, materialId: r.material.id, startDate: f.startDate, horizon: d.horizon, days: JSON.stringify(r.forecast.days), modelVersion: f.modelVersion, createdById: ctx.userId === "system" ? null : ctx.userId } });
      recorded++;
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e; // recorded concurrently: keep the first
    }
  }
  return { recorded, startDate: f.startDate };
}

/** Accuracy of recorded forecasts: evaluates every snapshot whose horizon has fully passed; pending ones say so. */
export async function forecastAccuracyReport(db: PrismaClient, ctx: AccessContext, input: { outletId?: unknown }) {
  const outletId = z.string().min(1).parse(input.outletId);
  await access(db, ctx, outletId);
  assertCan(ctx, "inventory.view", outletId);
  const cal = await outletCalendar(db, ctx, outletId);
  const today = businessDayRange(new Date(), cal).date;
  const snaps = await db.forecastSnapshot.findMany({ where: { organizationId: ctx.organizationId, outletId }, orderBy: { createdAt: "desc" }, take: 500 });
  const out = [];
  for (const s of snaps) {
    const end = addDays(s.startDate, s.horizon - 1);
    if (end >= today) {
      out.push({ id: s.id, materialId: s.materialId, startDate: s.startDate, horizon: s.horizon, status: "PENDING" as const, mape: null, wape: null });
      continue;
    }
    if (!s.evaluatedAt) {
      const { by } = await usageByDay(db, ctx, outletId, s.startDate, end, [s.materialId]);
      const actual = dailySeries(by.get(s.materialId) ?? [], s.startDate, end);
      const days = JSON.parse(s.days) as Array<{ date: string; qty: number }>;
      const acc = forecastAccuracy(days.map((d) => ({ forecast: d.qty, actual: actual.find((a) => a.date === d.date)?.qty ?? 0 })));
      const evaluatedAt = new Date();
      await db.forecastSnapshot.updateMany({ where: { id: s.id, organizationId: ctx.organizationId, evaluatedAt: null }, data: { mape: acc.mape, wape: acc.wape, evaluatedAt } });
      out.push({ id: s.id, materialId: s.materialId, startDate: s.startDate, horizon: s.horizon, status: "EVALUATED" as const, mape: acc.mape, wape: acc.wape });
    } else out.push({ id: s.id, materialId: s.materialId, startDate: s.startDate, horizon: s.horizon, status: "EVALUATED" as const, mape: s.mape, wape: s.wape });
  }
  return out;
}

const draftSchema = z.object({ outletId: z.string().min(1), horizon: z.number().int().min(1).max(MAX_HORIZON_DAYS).default(7), materialIds: z.array(z.string().min(1)).min(1).max(200) }).strict();

/** A DRAFT indent for the shortfall of the chosen materials (never a purchase order; approval is unchanged). */
export async function draftIndentFromForecast(ctx: AccessContext, input: z.input<typeof draftSchema>, db: PrismaClient = prisma) {
  const d = draftSchema.parse(input);
  await access(db, ctx, d.outletId);
  assertCan(ctx, "indent.create", d.outletId);
  const f = await forecastOutlet(db, ctx, { outletId: d.outletId, horizon: d.horizon });
  const lines = f.rows.filter((r) => d.materialIds.includes(r.material.id) && (r.shortfall ?? 0) > 0).map((r) => ({ materialId: r.material.id, qty: Math.ceil(r.shortfall! * 1000) / 1000 }));
  if (!lines.length) throw new ValidationError("None of the chosen materials is short for this horizon");
  return runInTx(db, (tx) => createIndentInTx(tx, ctx, { outletId: d.outletId, lines }, { source: "FORECAST", notes: `From the ${d.horizon}-day forecast of ${f.startDate} (estimate; check before approving)` }));
}
