import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import * as A from "@/server/services/analytics";
import { financeOverview } from "@/server/services/financeAnalytics";
import { businessInsights } from "@/server/services/insights";
import { menuEngineering, foodCostLeakage } from "@/server/services/menuEngineering";
import { departmentPnl, dailyCosting } from "@/server/services/departmentCosting";
import { consumptionVariance } from "@/server/services/variance";
import { countVarianceTrend } from "@/server/services/inventoryInsights";
import { NotFoundError, ValidationError } from "@/server/db/scope";
import { normalizeDates } from "@/server/services/reports";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { daySalesSummary } from "@/server/services/daySummary";
import { ownerDashboardHeadlines } from "@/server/services/ownerDashboard";
import { profitCockpit } from "@/server/services/profitCockpit";
import { OVERVIEW_PERIODS, ownerOverview } from "@/server/services/ownerOverview";
import { SUMMARY_SECTIONS, pageCounts, sectionSummary } from "@/server/services/sectionSummary";

export const runtime = "nodejs";

/** Longest period one analytics request may cover. */
const MAX_RANGE_DAYS = 400;

const filter = z
  .object({
    outletId: z.string().optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    utcOffsetMinutes: z.coerce.number().int().min(-720).max(840).optional(),
    granularity: z.enum(["day", "week", "month"]).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
    lookbackDays: z.coerce.number().int().min(1).max(365).optional(),
    departmentId: z.string().max(64).optional(),
  })
  .refine((f) => !f.from || !f.to || f.from <= f.to, { message: "`from` must be on or before `to`", path: ["from"] })
  .refine((f) => !f.from || !f.to || f.to.getTime() - f.from.getTime() <= MAX_RANGE_DAYS * 86400000, { message: `The period may cover at most ${MAX_RANGE_DAYS} days`, path: ["to"] });

const metrics = {
  dashboard: A.dashboardKPIs,
  "sales-summary": A.salesSummary,
  "daily-sales": A.dailySales,
  "sales-trend": A.salesTrend,
  "outlet-comparison": A.outletComparison,
  "day-parts": A.dayPartSales,
  items: A.itemSales,
  "menu-performance": A.menuPerformance,
  categories: A.categorySales,
  variants: A.variantSales,
  modifiers: A.modifierSales,
  payments: A.paymentsByMethod,
  refunds: A.refundsByMethod,
  "food-cost": A.foodCost,
  wastage: A.wastageCost,
  purchases: A.purchasesTotal,
  "purchase-trend": A.purchaseTrend,
  "vendor-purchasing": A.vendorPurchasing,
  expenses: A.expensesTotal,
  "inventory-value": A.inventoryValue,
  "stock-variance": A.stockVariance,
  consumption: A.materialConsumption,
  "inventory-movement": A.inventoryMovement,
  "stock-ageing": A.stockAgeing,
  "negative-stock": A.negativeStockReport,
  unmapped: A.unmappedSalesSummary,
  finance: financeOverview,
  "menu-engineering": menuEngineering,
  leakage: foodCostLeakage,
  "consumption-variance": consumptionVariance,
  "department-pnl": departmentPnl,
  "count-variance-trend": countVarianceTrend,
} as const;

async function parseFilter(ctx: Parameters<typeof normalizeDates>[1], query: Record<string, unknown>) {
  // Another tenant's outlet id is "not found" (reads are org-scoped anyway; this makes it explicit).
  if (typeof query.outletId === "string" && query.outletId) await assertOutletInOrg(prisma, ctx, query.outletId);
  // Date-only from/to = whole business days in the outlet's (or organization's) timezone, `to` inclusive.
  const parsed = filter.safeParse(await normalizeDates(prisma, ctx, query));
  if (!parsed.success) throw new ValidationError("Invalid analytics filters", parsed.error.flatten());
  return parsed.data;
}

// GET /api/analytics/:metric?outletId&from&to  (every metric enforces its permission + outlet scope)
// GET /api/analytics/insights?outletId          (deterministic business rules; per-rule permissions)
// GET /api/analytics/owner-headlines?outletId   (Owner Dashboard Slice 1A: today's headlines at one outlet)
export const { GET } = createRouter([
  {
    // Day sales summary (Owner 2026-11-22): one outlet, one business day; the figures the printed summary carries.
    method: "GET",
    path: "day-summary", permission: "reports.view",
    handler: async ({ ctx, query }) => {
      const q = z.object({ outletId: z.string().min(1, "outletId is required").max(64), businessDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "businessDate is YYYY-MM-DD").optional() }).safeParse(query);
      if (!q.success) throw new ValidationError("Invalid day summary filters", q.error.flatten());
      await assertOutletInOrg(prisma, ctx, q.data.outletId);
      return daySalesSummary(prisma, ctx, q.data);
    },
  },
  {
    // Badges on the section tiles (UI pass 4): what waits on each page the user may open.
    method: "GET",
    path: "page-counts", access: "signed-in",
    handler: async ({ ctx, query }) => {
      const q = z.object({ outletId: z.string().min(1, "outletId is required").max(64) }).safeParse(query);
      if (!q.success) throw new ValidationError("Invalid outlet", q.error.flatten());
      await assertOutletInOrg(prisma, ctx, q.data.outletId);
      return pageCounts(prisma, ctx, q.data.outletId);
    },
  },
  {
    // A section page's key figures (UI phase 5): each section checks the permission of the pages it links to.
    method: "GET",
    path: "section-summary", access: "signed-in",
    handler: async ({ ctx, query }) => {
      const q = z.object({ outletId: z.string().min(1, "outletId is required").max(64), section: z.enum(SUMMARY_SECTIONS) }).safeParse(query);
      if (!q.success) throw new ValidationError("Invalid section", q.error.flatten());
      await assertOutletInOrg(prisma, ctx, q.data.outletId);
      return sectionSummary(prisma, ctx, q.data);
    },
  },
  {
    // Owner overview (UI phase 2): sales by order type, payment modes, tax and the watch list over a period.
    method: "GET",
    path: "owner-overview", permission: "dashboard.owner",
    handler: async ({ ctx, query }) => {
      const q = z.object({ outletId: z.string().min(1, "outletId is required").max(64), period: z.enum(OVERVIEW_PERIODS).optional() }).safeParse(query);
      if (!q.success) throw new ValidationError("Invalid overview filters", q.error.flatten());
      await assertOutletInOrg(prisma, ctx, q.data.outletId);
      return ownerOverview(prisma, ctx, q.data);
    },
  },
  {
    method: "GET",
    path: "owner-headlines", permission: "dashboard.owner",
    handler: async ({ ctx, query }) => {
      const q = z.object({ outletId: z.string().min(1, "outletId is required").max(64) }).safeParse(query);
      if (!q.success) throw new ValidationError("Invalid dashboard filters", q.error.flatten());
      await assertOutletInOrg(prisma, ctx, q.data.outletId);
      return ownerDashboardHeadlines(prisma, ctx, { outletId: q.data.outletId });
    },
  },
  {
    // Owner profit cockpit (roadmap G-20): the last 7 completed days' food cost, dishes, count loss, wastage, price rises.
    method: "GET",
    path: "owner-profit", permission: "dashboard.owner",
    handler: async ({ ctx, query }) => {
      const q = z.object({ outletId: z.string().min(1, "outletId is required").max(64) }).safeParse(query);
      if (!q.success) throw new ValidationError("Invalid dashboard filters", q.error.flatten());
      await assertOutletInOrg(prisma, ctx, q.data.outletId);
      return profitCockpit(prisma, ctx, { outletId: q.data.outletId });
    },
  },
  {
    method: "GET",
    path: "insights", permission: ["reports.view", "inventory.view", "purchase.view", "finance.view"],
    handler: async ({ ctx, query }) => {
      const q = z.object({ outletId: z.string().min(1, "outletId is required") }).safeParse(query);
      if (!q.success) throw new ValidationError("Invalid insight filters", q.error.flatten());
      return businessInsights(prisma, ctx, { outletId: q.data.outletId });
    },
  },
  {
    // Business days as "YYYY-MM-DD" in the outlet's timezone (not normalized to instants).
    method: "GET",
    path: "daily-costing", permission: "reports.view",
    handler: async ({ ctx, query }) => {
      if (typeof query.outletId === "string" && query.outletId) await assertOutletInOrg(prisma, ctx, query.outletId);
      return dailyCosting(prisma, ctx, query as never);
    },
  },
  {
    method: "GET",
    path: ":metric", permission: ["reports.view", "purchase.view", "finance.view"],
    handler: async ({ ctx, params, query }) => {
      const fn = metrics[params.metric as keyof typeof metrics] as ((db: typeof prisma, c: typeof ctx, f: z.infer<typeof filter>) => Promise<unknown>) | undefined;
      if (!fn) throw new NotFoundError(`Unknown metric "${params.metric}"`);
      return fn(prisma, ctx, await parseFilter(ctx, query));
    },
  },
]);
