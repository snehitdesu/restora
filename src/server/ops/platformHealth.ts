/**
 * The operator's view across restaurants (must-do: health score per restaurant, product analytics). Reached only from
 * the operator command scripts/ops/platform-health.ts, which runs with the host's database credentials: no API route
 * and no screen serve it, so no restaurant user can read another restaurant through it. Counts only: no names of
 * guests or staff, no amounts.
 */
import type { PrismaClient } from "@prisma/client";
import { HEALTH_WINDOW_DAYS, healthScore, type Health } from "@/domain/healthScore";

export type RestaurantHealth = Health & {
  organizationId: string; name: string; createdAt: Date; openDays: number; signInDays: number; paidOrders: number; cancelledOrders: number;
  daysSinceLastOrder: number | null; hoursToFirstOrder: number | null; topFeatures: Array<{ feature: string; count: number }>;
};

const DAY = 86_400_000;
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

export async function platformHealth(db: PrismaClient, now = new Date()): Promise<RestaurantHealth[]> {
  const since = new Date(now.getTime() - HEALTH_WINDOW_DAYS * DAY);
  // tenant-scope: operator report across every restaurant, served only by an operator command (see header)
  const orgs = await db.organization.findMany({ select: { id: true, name: true, createdAt: true }, orderBy: { createdAt: "asc" } });
  const out: RestaurantHealth[] = [];
  for (const org of orgs) {
    // tenant-scope: training outlets are left out; each query below is scoped to this organization
    const training = (await db.outlet.findMany({ where: { organizationId: org.id, isTraining: true }, select: { id: true } })).map((o) => o.id);
    const notTraining = training.length ? { outletId: { notIn: training } } : {};
    const [paid, cancelled, last, first, sessions, usage] = await Promise.all([
      db.order.findMany({ where: { organizationId: org.id, ...notTraining, status: { in: ["PAID", "REFUNDED"] }, createdAt: { gte: since } }, select: { createdAt: true } }),
      db.order.count({ where: { organizationId: org.id, ...notTraining, status: "CANCELLED", createdAt: { gte: since } } }),
      db.order.findFirst({ where: { organizationId: org.id, ...notTraining, status: { in: ["PAID", "REFUNDED"] } }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
      db.order.findFirst({ where: { organizationId: org.id, ...notTraining, status: { in: ["PAID", "REFUNDED"] } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
      db.session.findMany({ where: { user: { organizationId: org.id }, createdAt: { gte: since } }, select: { createdAt: true } }),
      db.featureUsage.groupBy({ by: ["feature"], where: { organizationId: org.id, day: { gte: dayOf(since) } }, _sum: { count: true } }),
    ]);
    const input = {
      openDays: new Set(paid.map((o) => dayOf(o.createdAt))).size,
      signInDays: new Set(sessions.map((s) => dayOf(s.createdAt))).size,
      paidOrders: paid.length,
      cancelledOrders: cancelled,
      daysSinceLastOrder: last ? Math.floor((now.getTime() - last.createdAt.getTime()) / DAY) : null,
    };
    out.push({
      organizationId: org.id, name: org.name, createdAt: org.createdAt, ...input, ...healthScore(input),
      hoursToFirstOrder: first ? Math.round((first.createdAt.getTime() - org.createdAt.getTime()) / 3_600_000) : null,
      topFeatures: usage.map((u) => ({ feature: u.feature, count: u._sum.count ?? 0 })).sort((a, b) => b.count - a.count).slice(0, 5),
    });
  }
  return out.sort((a, b) => a.score - b.score);
}
