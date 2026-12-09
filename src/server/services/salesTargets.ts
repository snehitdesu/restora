/**
 * Daily sales targets (Owner Dashboard Slice 1C, approved engineering proposal 2026-11-22): a net-sales target
 * (ex-tax, the owner view's H1 basis) per outlet, per weekday, with optional per-date overrides.
 *
 * Rules:
 *  - Reading and setting: dashboard.owner at the outlet (Owner, Admin). Targets are the owner's figures, not staff's.
 *  - A target is a positive money amount (at most 2 decimals); null removes it. A date override wins over the weekday.
 *  - One row per outlet and key ("dow:0".."dow:6", "date:YYYY-MM-DD"), so saving the same values twice changes nothing
 *    and writes no audit row. Every real change is audited (UPDATE, with before / after of the changed keys only).
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, runInTx } from "@/server/services/_workflow";
import { type Decimalish, money, moneyAmount } from "@/domain/money";
import { toBusinessDate } from "@/domain/time";
import { type TargetSource, weekdayOf } from "@/domain/dashboardHeadlines";

export const MAX_TARGET_OVERRIDES_PER_SAVE = 62;
const amount = moneyAmount(z.number().positive("A target must be more than zero")).nullable();
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-25")
  .refine((d) => {
    try {
      return toBusinessDate(d, "UTC") === d;
    } catch {
      return false;
    }
  }, "Not a real calendar date");

const saveSchema = z
  .object({
    outletId: z.string().min(1).max(64),
    weekdays: z.array(amount).length(7).optional(),
    overrides: z.array(z.object({ date, amount }).strict()).max(MAX_TARGET_OVERRIDES_PER_SAVE).optional(),
  })
  .strict();

/** weekdays[0] = Sunday … weekdays[6] = Saturday; null = no target that weekday. */
export type SalesTargetsView = { weekdays: (number | null)[]; overrides: { date: string; amount: number }[] };

async function authorize(db: Client, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "dashboard.owner", outletId);
  const o = await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { id: true } });
  if (!o) throw new NotFoundError("Outlet not found");
}

function toView(rows: { key: string; amount: Decimalish }[]): SalesTargetsView {
  const weekdays: (number | null)[] = [null, null, null, null, null, null, null];
  const overrides: { date: string; amount: number }[] = [];
  for (const r of rows) {
    const v = money(r.amount).toNumber();
    if (r.key.startsWith("dow:")) weekdays[Number(r.key.slice(4))] = v;
    else if (r.key.startsWith("date:")) overrides.push({ date: r.key.slice(5), amount: v });
  }
  overrides.sort((a, b) => a.date.localeCompare(b.date));
  return { weekdays, overrides };
}

export async function getSalesTargets(db: PrismaClient, ctx: AccessContext, input: { outletId?: unknown }): Promise<SalesTargetsView> {
  const { outletId } = z.object({ outletId: z.string().min(1).max(64) }).parse(input);
  await authorize(db, ctx, outletId);
  const rows = await db.outletSalesTarget.findMany({ where: { organizationId: ctx.organizationId, outletId }, select: { key: true, amount: true } });
  return toView(rows);
}

export async function saveSalesTargets(ctx: AccessContext, input: unknown, db: Client = prisma): Promise<SalesTargetsView & { changed: number }> {
  const d = saveSchema.parse(input);
  const wanted = new Map<string, number | null>();
  d.weekdays?.forEach((v, i) => wanted.set(`dow:${i}`, v));
  for (const o of d.overrides ?? []) {
    if (wanted.has(`date:${o.date}`)) throw new ValidationError(`${o.date} is listed twice`);
    wanted.set(`date:${o.date}`, o.amount);
  }
  await authorize(db, ctx, d.outletId);
  const by = ctx.userId === "system" ? null : ctx.userId;

  return runInTx(db, async (tx) => {
    const current = await tx.outletSalesTarget.findMany({ where: { organizationId: ctx.organizationId, outletId: d.outletId }, select: { key: true, amount: true } });
    const have = new Map(current.map((r) => [r.key, money(r.amount).toNumber()]));
    const before: Record<string, number | null> = {};
    const after: Record<string, number | null> = {};
    for (const [key, v] of wanted) {
      const old = have.get(key) ?? null;
      if (old === v) continue;
      before[key] = old;
      after[key] = v;
      if (v === null) {
        await tx.outletSalesTarget.deleteMany({ where: { organizationId: ctx.organizationId, outletId: d.outletId, key } });
      } else {
        // tenant-scope: looked up by its unique (outletId, key); authorize() above proved this outlet is in the caller's organization.
        await tx.outletSalesTarget.upsert({
          where: { outletId_key: { outletId: d.outletId, key } },
          create: { organizationId: ctx.organizationId, outletId: d.outletId, key, amount: v, updatedById: by },
          update: { amount: v, updatedById: by },
        });
      }
    }
    const changed = Object.keys(after).length;
    if (changed) await writeAudit(tx, ctx, { action: "UPDATE", entityType: "OutletSalesTarget", entityId: d.outletId, outletId: d.outletId, before, after });
    const rows = await tx.outletSalesTarget.findMany({ where: { organizationId: ctx.organizationId, outletId: d.outletId }, select: { key: true, amount: true } });
    return { ...toView(rows), changed };
  });
}

/** Internal (the caller has authorized): the target for one business date, a date override winning over the weekday. */
export async function targetForDate(db: Client, organizationId: string, outletId: string, businessDate: string): Promise<{ amount: number; source: TargetSource } | null> {
  const rows = await db.outletSalesTarget.findMany({
    where: { organizationId, outletId, key: { in: [`date:${businessDate}`, `dow:${weekdayOf(businessDate)}`] } },
    select: { key: true, amount: true },
  });
  const byDate = rows.find((r) => r.key.startsWith("date:"));
  const pick = byDate ?? rows.find((r) => r.key.startsWith("dow:"));
  return pick ? { amount: money(pick.amount).toNumber(), source: byDate ? "DATE" : "WEEKDAY" } : null;
}
