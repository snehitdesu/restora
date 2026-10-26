/**
 * Replenishment alerts (Phase 3): the reorder engine's recommendations turned into notifications that the people who buy
 * (purchase.create: owner, manager, store) can live with.
 *
 * Every hour, per active outlet (a JobRun claim per outlet and local hour, so any number of workers or restarts run it
 * once), the engine is evaluated and one ReplenishmentAlert row per (outlet, material) is brought up to date:
 *
 *   new item to order                 -> told
 *   priority rises (NORMAL->HIGH->CRITICAL) -> told again ("escalated")
 *   priority falls                    -> remembered silently, so a later rise is told
 *   snoozed                           -> silent until the snooze ends (then told once more), unless the priority rises
 *                                        above the one it was snoozed at
 *   no longer needed (stock arrived, an order or request covers it, settings changed) -> RESOLVED, silently; told again
 *                                        only if it comes back
 *
 * Staff get ONE notification per outlet per evaluation that has something new, listing the items by priority, never one
 * per item. Alerts never order anything: purchase documents are raised by a person from the reorder screen (automatic
 * draft indents are not part of this release).
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, assertOutletAccess, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, type Tx, runInTx } from "@/server/services/_workflow";
import { createNotificationTx } from "@/server/services/notifications";
import { computeReorder, type Priority, type ReorderRow } from "@/server/services/reorder";
import { claimJobRun, finishJobRun } from "@/server/ops/scheduled";
import { businessDayRange } from "@/domain/time";
import { safeMessage } from "@/integrations/http";
import { log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";

export const REPLENISHMENT_ALERTS = "REPLENISHMENT_ALERTS";
const RANK: Record<Priority, number> = { CRITICAL: 0, HIGH: 1, NORMAL: 2 };
const higher = (a: string, b: string | null) => b === null || RANK[a as Priority] < RANK[b as Priority];
const MAX_NAMES = 5;
/** Resolved alerts stay on the screen this long ("no longer needed"). */
const RESOLVED_SHOWN_MS = 7 * 86_400_000;

export type AlertEvaluation = { evaluated: number; open: number; told: number; escalated: number; resolved: number; snoozed: number; notificationId: string | null };

/**
 * Bring the outlet's alert rows in line with the engine's current recommendations and tell staff about what is new.
 * One SERIALIZABLE transaction: two evaluations of the same outlet at once (a scheduled run and a manual one) never both
 * announce the same item.
 */
export async function applyReplenishmentAlerts(db: Client, ctx: AccessContext, outletId: string, rows: ReorderRow[], now: Date): Promise<AlertEvaluation> {
  return runInTx(db, async (tx) => {
    const existing = await tx.replenishmentAlert.findMany({ where: { organizationId: ctx.organizationId, outletId } });
    const byMaterial = new Map(existing.map((a) => [a.materialId, a]));
    const result: AlertEvaluation = { evaluated: rows.length, open: rows.length, told: 0, escalated: 0, resolved: 0, snoozed: 0, notificationId: null };
    const announce: Array<{ row: ReorderRow; escalated: boolean }> = [];
    for (const r of rows) {
      const a = byMaterial.get(r.materialId);
      if (!a) {
        await tx.replenishmentAlert.create({ data: { organizationId: ctx.organizationId, outletId, materialId: r.materialId, priority: r.priority, notifiedPriority: r.priority, firstSeenAt: now, lastEvaluatedAt: now, lastNotifiedAt: now } });
        announce.push({ row: r, escalated: false });
        continue;
      }
      const reopened = a.status === "RESOLVED";
      const snoozeEnded = !!a.snoozedUntil && a.snoozedUntil <= now;
      const snoozeActive = !reopened && !!a.snoozedUntil && a.snoozedUntil > now;
      const escalated = !reopened && higher(r.priority, a.notifiedPriority);
      const breaksSnooze = snoozeActive && higher(r.priority, a.snoozedPriority ?? a.priority);
      const tell = reopened || (snoozeActive ? breaksSnooze : escalated || snoozeEnded);
      if (snoozeActive && !breaksSnooze) result.snoozed++;
      await tx.replenishmentAlert.update({
        where: { id: a.id },
        data: {
          status: "OPEN", priority: r.priority, lastEvaluatedAt: now,
          ...(reopened ? { firstSeenAt: now, resolvedAt: null } : {}),
          // A snooze ends when it runs out, when the priority rises above it, or when the item was resolved meanwhile.
          ...(reopened || snoozeEnded || breaksSnooze ? { snoozedUntil: null, snoozedPriority: null, snoozedById: null } : {}),
          ...(tell ? { notifiedPriority: r.priority, lastNotifiedAt: now }
            // Better than when staff were last told: remember it, so getting worse again is told.
            : !reopened && a.notifiedPriority && higher(a.notifiedPriority, r.priority) ? { notifiedPriority: r.priority } : {}),
        },
      });
      if (tell) announce.push({ row: r, escalated: escalated || breaksSnooze });
    }
    const still = new Set(rows.map((r) => r.materialId));
    for (const a of existing) {
      if (a.status !== "OPEN" || still.has(a.materialId)) continue;
      await tx.replenishmentAlert.update({ where: { id: a.id }, data: { status: "RESOLVED", resolvedAt: now, lastEvaluatedAt: now, snoozedUntil: null, snoozedPriority: null, snoozedById: null } });
      result.resolved++;
    }
    result.told = announce.length;
    result.escalated = announce.filter((x) => x.escalated).length;
    if (announce.length) {
      const parts = (["CRITICAL", "HIGH", "NORMAL"] as const).map((p) => {
        const items = announce.filter((x) => x.row.priority === p);
        if (!items.length) return null;
        const names = items.slice(0, MAX_NAMES).map((x) => `${x.row.name}${x.escalated ? " (worse)" : ""}`).join(", ");
        return `${items.length} ${p.toLowerCase()}: ${names}${items.length > MAX_NAMES ? ` and ${items.length - MAX_NAMES} more` : ""}`;
      }).filter(Boolean);
      const created = await createNotificationTx(tx, ctx, { outletId, type: "REPLENISHMENT", title: announce.some((x) => x.row.priority === "CRITICAL") ? "Stock to reorder now" : "Stock to reorder", body: `${parts.join(" · ")}. Open Purchasing › Reorder to raise an order or request.` });
      result.notificationId = created.notification.id;
    }
    return result;
  });
}

/** Local "YYYY-MM-DDTHH" at the outlet: the run key that makes the evaluation hourly. */
function hourKey(now: Date, tz: string) {
  const h = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(now);
  return `${businessDayRange(now, tz).date}T${h}`;
}

export type ReplenishmentRunResult = { outlets: number; started: number; succeeded: number; failed: number; skipped: number; told: number };

/** The hourly re-evaluation for every active outlet (or one, for tests). Cheap when an outlet was already done this hour. */
export async function runReplenishmentAlerts(db: PrismaClient = prisma, now = new Date(), onlyOutletId?: string): Promise<ReplenishmentRunResult> {
  const result: ReplenishmentRunResult = { outlets: 0, started: 0, succeeded: 0, failed: 0, skipped: 0, told: 0 };
  const outlets = await db.outlet.findMany({ where: { active: true, organization: { active: true }, ...(onlyOutletId ? { id: onlyOutletId } : {}) }, select: { id: true, organizationId: true, timezone: true } });
  const keys = new Map(outlets.map((o) => [o.id, hourKey(now, o.timezone)]));
  const done = outlets.length
    ? new Set((await db.jobRun.findMany({ where: { name: REPLENISHMENT_ALERTS, status: "SUCCESS", scopeKey: { in: outlets.map((o) => o.id) }, runDate: { in: [...new Set(keys.values())] } }, select: { scopeKey: true, runDate: true } })).map((r) => `${r.scopeKey}:${r.runDate}`))
    : new Set<string>();
  for (const outlet of outlets) {
    result.outlets++;
    const key = keys.get(outlet.id)!;
    if (done.has(`${outlet.id}:${key}`) || !(await claimJobRun(db, REPLENISHMENT_ALERTS, outlet.id, key, now))) { result.skipped++; continue; }
    result.started++;
    try {
      const ctx = systemContext(outlet.organizationId, [outlet.id]);
      const rec = await computeReorder(db, ctx, { outletId: outlet.id }, now);
      const r = await applyReplenishmentAlerts(db, ctx, outlet.id, rec.rows, now);
      await finishJobRun(db, REPLENISHMENT_ALERTS, outlet.id, key, "SUCCESS", { open: r.open, told: r.told, escalated: r.escalated, resolved: r.resolved, snoozed: r.snoozed }, now);
      result.succeeded++;
      result.told += r.told;
      inc("restora_job_runs_total", { job: REPLENISHMENT_ALERTS, status: "success" });
    } catch (e) {
      const why = safeMessage(e);
      await finishJobRun(db, REPLENISHMENT_ALERTS, outlet.id, key, "FAILED", { error: why }, now);
      result.failed++;
      inc("restora_job_runs_total", { job: REPLENISHMENT_ALERTS, status: "failed" });
      inc("restora_job_failures_total", { type: "replenishment_alerts" });
      log.warn("replenishment alerts failed", { event: "replenishment_alerts_failed", outletId: outlet.id, error: why });
    }
  }
  return result;
}

/** Re-evaluate one outlet now (Purchasing › Reorder "Check now"), outside the hourly schedule. */
export async function evaluateReplenishmentNow(ctx: AccessContext, outletId: string, db: PrismaClient = prisma, now = new Date()) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "purchase.create", outletId);
  await assertOutletInOrg(db, ctx, outletId);
  const org = await db.outlet.findUniqueOrThrow({ where: { id: outletId }, select: { organizationId: true } });
  const sys = systemContext(org.organizationId, [outletId]);
  const rec = await computeReorder(db, sys, { outletId }, now);
  return applyReplenishmentAlerts(db, sys, outletId, rec.rows, now);
}

/** Open alerts (and the ones resolved in the last week) at an outlet, with the material's name. */
export async function listReplenishmentAlerts(db: PrismaClient, ctx: AccessContext, outletId: string, now = new Date()) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "purchase.view", outletId);
  const rows = await db.replenishmentAlert.findMany({
    where: { organizationId: ctx.organizationId, outletId, OR: [{ status: "OPEN" }, { status: "RESOLVED", resolvedAt: { gte: new Date(now.getTime() - RESOLVED_SHOWN_MS) } }] },
    orderBy: [{ status: "asc" }, { lastEvaluatedAt: "desc" }],
    take: 500,
  });
  const materials = rows.length ? await db.material.findMany({ where: { organizationId: ctx.organizationId, id: { in: rows.map((r) => r.materialId) } }, select: { id: true, name: true, sku: true } }) : [];
  const meta = new Map(materials.map((m) => [m.id, m]));
  return rows
    .map((r) => ({ ...r, name: meta.get(r.materialId)?.name ?? "Material", sku: meta.get(r.materialId)?.sku ?? "", snoozed: !!r.snoozedUntil && r.snoozedUntil > now }))
    .sort((a, b) => (a.status === b.status ? RANK[a.priority as Priority] - RANK[b.priority as Priority] || a.name.localeCompare(b.name) : a.status === "OPEN" ? -1 : 1));
}

const snoozeSchema = z.object({ hours: z.number().int().min(1).max(168) }).strict();

async function loadAlert(tx: Tx, ctx: AccessContext, id: string) {
  const a = await tx.replenishmentAlert.findUnique({ where: { id } });
  if (!a || a.organizationId !== ctx.organizationId) throw new NotFoundError("Alert not found");
  assertOutletAccess(ctx, a.outletId);
  assertCan(ctx, "purchase.create", a.outletId);
  return a;
}

/** Quiet an open alert for some hours. It still shows on the screen, and a rise in priority ends the snooze. */
export async function snoozeReplenishmentAlert(ctx: AccessContext, id: string, input: z.input<typeof snoozeSchema>, db: Client = prisma, now = new Date()) {
  const data = snoozeSchema.parse(input);
  return runInTx(db, async (tx) => {
    const a = await loadAlert(tx, ctx, id);
    if (a.status !== "OPEN") throw new ValidationError("Only an open alert can be snoozed");
    const until = new Date(now.getTime() + data.hours * 3600_000);
    const updated = await tx.replenishmentAlert.update({ where: { id }, data: { snoozedUntil: until, snoozedPriority: a.priority, snoozedById: ctx.userId === "system" ? null : ctx.userId } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "ReplenishmentAlert", entityId: id, outletId: a.outletId, after: { snoozedUntil: until, priority: a.priority, materialId: a.materialId } });
    return updated;
  });
}

export async function unsnoozeReplenishmentAlert(ctx: AccessContext, id: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const a = await loadAlert(tx, ctx, id);
    const updated = await tx.replenishmentAlert.update({ where: { id }, data: { snoozedUntil: null, snoozedPriority: null, snoozedById: null } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "ReplenishmentAlert", entityId: id, outletId: a.outletId, after: { snoozedUntil: null, materialId: a.materialId } });
    return updated;
  });
}
