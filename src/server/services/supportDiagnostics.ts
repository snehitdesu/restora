/**
 * One-click support report for an outlet: what a support person needs to see before asking the owner for anything.
 * No personal data and no secrets: counts, states and the last few error texts (trimmed) only.
 * Needs outlet.manage (Owner, Admin, Area Manager, Manager).
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { EXPECTED_MIGRATION } from "@/server/ops/readiness";
import { countOnlineRequests } from "@/server/services/reservations";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const trim = (s: string | null, n = 140) => (s ? (s.length > n ? `${s.slice(0, n)}…` : s) : null);

/** Print jobs that failed since `since` (the dashboard's "Needs attention" count). */
export async function failedPrintCount(db: PrismaClient, ctx: AccessContext, outletId: string, since: Date) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  return db.printJob.count({ where: { organizationId: ctx.organizationId, outletId, status: "FAILED", createdAt: { gte: since } } });
}

export async function supportDiagnostics(db: PrismaClient, ctx: AccessContext, outletId: string, now: Date = new Date()) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  const org = ctx.organizationId;
  const since = new Date(now.getTime() - WEEK_MS);

  const [outlet, printers, failedJobs, lastFailures, lastOrder, ordersToday, onlineRequests] = await Promise.all([
    db.outlet.findFirst({ where: { id: outletId, organizationId: org }, select: { name: true, timezone: true, openTime: true, closeTime: true, onlineOrderingPaused: true, kdsEnabled: true } }),
    db.printer.findMany({ where: { organizationId: org, outletId, active: true }, select: { role: true, transport: true } }),
    db.printJob.count({ where: { organizationId: org, outletId, status: "FAILED", createdAt: { gte: since } } }),
    db.printJob.findMany({ where: { organizationId: org, outletId, status: "FAILED", createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 3, select: { kind: true, lastError: true, attempts: true, createdAt: true } }),
    db.order.findFirst({ where: { organizationId: org, outletId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    db.order.count({ where: { organizationId: org, outletId, createdAt: { gte: new Date(now.getTime() - 24 * 60 * 60 * 1000) } } }),
    countOnlineRequests(db, ctx, outletId),
  ]);

  const byTransport: Record<string, number> = {};
  for (const p of printers) byTransport[p.transport] = (byTransport[p.transport] ?? 0) + 1;
  const hasReceipt = printers.some((p) => p.role === "RECEIPT" || p.role === "BOTH");
  const hasKitchen = printers.some((p) => p.role === "KOT" || p.role === "BOTH");

  // Plain-language things worth checking first, most likely cause first.
  const hints: string[] = [];
  if (!outlet) hints.push("Outlet not found for this organization.");
  if (outlet?.onlineOrderingPaused) hints.push("Guest ordering and table requests are paused. If guests say they cannot order, resume it.");
  if (printers.length === 0) hints.push("No printer is set up: bills and kitchen tickets will not print.");
  else {
    if (!hasReceipt) hints.push("No receipt printer is set up.");
    if (!hasKitchen && outlet?.kdsEnabled === false) hints.push("Kitchen display is off and no kitchen printer is set up: the kitchen gets no tickets.");
  }
  if (failedJobs > 0) hints.push(`${failedJobs} print ${failedJobs === 1 ? "job" : "jobs"} failed in the last 7 days. Check the printer power, paper and connection.`);
  if (onlineRequests > 0) hints.push(`${onlineRequests} guest table ${onlineRequests === 1 ? "request is" : "requests are"} waiting for staff to confirm.`);
  if (!lastOrder) hints.push("This outlet has never taken an order.");

  return {
    generatedAt: now.toISOString(),
    expectedMigration: EXPECTED_MIGRATION,
    outlet: outlet ? { name: outlet.name, timezone: outlet.timezone, hours: outlet.openTime && outlet.closeTime ? `${outlet.openTime}-${outlet.closeTime}` : null, guestOrderingPaused: outlet.onlineOrderingPaused, kitchenDisplay: outlet.kdsEnabled } : null,
    printers: { active: printers.length, byTransport, hasReceiptPrinter: hasReceipt, hasKitchenPrinter: hasKitchen, failedJobsLast7Days: failedJobs, lastFailures: lastFailures.map((j) => ({ kind: j.kind, attempts: j.attempts, at: j.createdAt.toISOString(), error: trim(j.lastError) })) },
    orders: { last24Hours: ordersToday, lastOrderAt: lastOrder ? lastOrder.createdAt.toISOString() : null },
    guestTableRequestsWaiting: onlineRequests,
    hints,
  };
}
