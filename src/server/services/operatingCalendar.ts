/**
 * Operating calendar (Owner Dashboard Slice 1B, approved engineering proposal 2026-11-22): the business days an
 * outlet plans to be closed (a holiday, renovation, weekly off), with the reason.
 *
 * Why it exists: the owner view compares today with the same weekday in earlier weeks (services/ownerDashboard.ts). A
 * day the outlet was closed on purpose is not a bad day; it must leave the comparison with its reason ("SD-10 stage
 * two": stage one only skipped zero-sales days). Nothing else in RESTORA blocks on a closure: orders are never refused.
 *
 * Rules:
 *  - One row per outlet and business date (unique): adding a date that is already closed is reported, not duplicated,
 *    so a retried or double-clicked add changes nothing.
 *  - A range is at most MAX_CLOSURE_RANGE_DAYS business days.
 *  - A day the outlet traded (a settled order that business day) cannot be marked as a planned closure: the record would
 *    contradict the sales. The conflict names the dates.
 *  - Reading: outlet.manage or dashboard.owner at the outlet. Adding / removing: outlet.manage (Owner, Admin, Area
 *    manager, the outlet's Manager). Every change is audited (CREATE with the dates; VOID with what was removed).
 *  - Business dates follow the outlet's own day calendar (services/businessDay.ts), as the day close and reports do.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertCan, can } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, runInTx } from "@/server/services/_workflow";
import { addDays, businessDateKey, businessDayRange, toBusinessDate } from "@/domain/time";
import { outletDayCalendar } from "@/server/services/businessDay";
import { SETTLED_ORDER_STATUSES } from "@/server/services/analytics";

export const MAX_CLOSURE_RANGE_DAYS = 62;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const businessDate = z.string().regex(DATE, "Use a date like 2026-12-25").refine((d) => {
  try {
    return toBusinessDate(d, "UTC") === d;
  } catch {
    return false;
  }
}, "Not a real calendar date");

const addSchema = z
  .object({
    outletId: z.string().min(1).max(64),
    from: businessDate,
    to: businessDate.optional(),
    reason: z.string().trim().min(2, "Say why the outlet is closed").max(120),
  })
  .strict();

export type ClosureView = { id: string; date: string; reason: string; createdAt: string };
const view = (r: { id: string; businessDate: Date; reason: string; createdAt: Date }): ClosureView => ({ id: r.id, date: r.businessDate.toISOString().slice(0, 10), reason: r.reason, createdAt: r.createdAt.toISOString() });

async function outletInOrg(db: Client, ctx: AccessContext, outletId: string) {
  const o = await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { id: true } });
  if (!o) throw new NotFoundError("Outlet not found");
}

/** Every business date from `from` to `to` inclusive ("YYYY-MM-DD"). */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length <= MAX_CLOSURE_RANGE_DAYS; d = addDays(d, 1)) out.push(d);
  return out;
}

export async function listClosures(db: PrismaClient, ctx: AccessContext, input: { outletId?: unknown; from?: unknown; to?: unknown }): Promise<ClosureView[]> {
  const q = z.object({ outletId: z.string().min(1).max(64), from: businessDate.optional(), to: businessDate.optional() }).parse(input);
  assertOutletAccess(ctx, q.outletId);
  if (!can(ctx, "outlet.manage", q.outletId) && !can(ctx, "dashboard.owner", q.outletId)) throw new ForbiddenError('Missing permission "outlet.manage"');
  await outletInOrg(db, ctx, q.outletId);
  const range = { ...(q.from ? { gte: new Date(`${q.from}T00:00:00.000Z`) } : {}), ...(q.to ? { lte: new Date(`${q.to}T00:00:00.000Z`) } : {}) };
  const rows = await db.outletClosure.findMany({
    where: { organizationId: ctx.organizationId, outletId: q.outletId, ...(q.from || q.to ? { businessDate: range } : {}) },
    orderBy: { businessDate: "asc" },
    take: 500,
  });
  return rows.map(view);
}

export async function addClosures(ctx: AccessContext, input: unknown, db: Client = prisma): Promise<{ added: ClosureView[]; alreadyClosed: string[] }> {
  const d = addSchema.parse(input);
  const to = d.to ?? d.from;
  if (to < d.from) throw new ValidationError("The last day must be on or after the first day");
  const dates = datesBetween(d.from, to);
  if (dates.length > MAX_CLOSURE_RANGE_DAYS) throw new ValidationError(`Add at most ${MAX_CLOSURE_RANGE_DAYS} days at a time`);
  assertOutletAccess(ctx, d.outletId);
  assertCan(ctx, "outlet.manage", d.outletId);
  await outletInOrg(db, ctx, d.outletId);
  const cal = await outletDayCalendar(db, d.outletId);

  try {
    return await runInTx(db, async (tx) => {
      // A planned closure on a day the outlet traded would contradict its sales: refuse, naming the days.
      const traded: string[] = [];
      for (const date of dates) {
        const day = businessDayRange(date, cal);
        const sold = await tx.order.count({ where: { organizationId: ctx.organizationId, outletId: d.outletId, status: { in: SETTLED_ORDER_STATUSES }, createdAt: { gte: day.start, lt: day.end } } });
        if (sold > 0) traded.push(date);
      }
      if (traded.length) throw new ConflictError(`The outlet sold on ${traded.join(", ")}: a day it traded cannot be a planned closure`);

      const keys = dates.map((date) => businessDateKey(date, cal));
      const existing = await tx.outletClosure.findMany({ where: { organizationId: ctx.organizationId, outletId: d.outletId, businessDate: { in: keys } }, select: { businessDate: true } });
      const have = new Set(existing.map((e) => e.businessDate.toISOString().slice(0, 10)));
      const added: ClosureView[] = [];
      for (const date of dates) {
        if (have.has(date)) continue;
        const row = await tx.outletClosure.create({ data: { organizationId: ctx.organizationId, outletId: d.outletId, businessDate: businessDateKey(date, cal), reason: d.reason, createdById: ctx.userId === "system" ? null : ctx.userId } });
        added.push(view(row));
      }
      if (added.length) await writeAudit(tx, ctx, { action: "CREATE", entityType: "OutletClosure", entityId: d.outletId, outletId: d.outletId, after: { dates: added.map((a) => a.date), reason: d.reason } });
      return { added, alreadyClosed: dates.filter((x) => have.has(x)) };
    });
  } catch (e) {
    // Two people adding the same day at once: the unique index lets one through.
    if ((e as { code?: string })?.code === "P2002") throw new ConflictError("Someone else just added a closure for one of these days; reload and try again");
    throw e;
  }
}

export async function removeClosure(ctx: AccessContext, id: string, db: Client = prisma): Promise<{ removed: string }> {
  return runInTx(db, async (tx) => {
    const row = await tx.outletClosure.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!row) throw new NotFoundError("Closure not found");
    assertOutletAccess(ctx, row.outletId);
    assertCan(ctx, "outlet.manage", row.outletId);
    await tx.outletClosure.deleteMany({ where: { id: row.id, organizationId: ctx.organizationId } });
    const date = row.businessDate.toISOString().slice(0, 10);
    await writeAudit(tx, ctx, { action: "VOID", entityType: "OutletClosure", entityId: row.outletId, outletId: row.outletId, before: { date, reason: row.reason } });
    return { removed: date };
  });
}

/** Internal (the caller has authorized): planned closures of an outlet by business date ("YYYY-MM-DD" → reason). */
export async function closuresByDate(db: Client, organizationId: string, outletId: string, keys: Date[]): Promise<Map<string, string>> {
  if (!keys.length) return new Map();
  const rows = await db.outletClosure.findMany({ where: { organizationId, outletId, businessDate: { in: keys } }, select: { businessDate: true, reason: true } });
  return new Map(rows.map((r) => [r.businessDate.toISOString().slice(0, 10), r.reason]));
}
