/**
 * Takeaway order-to-bill time for a business day (domain/orderWaitTime.ts holds the maths). Takeaway only: for
 * dine-in the bill comes after the meal, so that time measures how long guests stayed, not how fast service was
 * (kitchen speed has its own report, Analytics > Prep times).
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { summariseWait } from "@/domain/orderWaitTime";

const MAX_ORDERS = 2000;

export async function takeawayWaitSummary(db: PrismaClient, ctx: AccessContext, outletId: string, from: Date, to: Date) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "reports.view", outletId);
  const rows = await db.order.findMany({
    where: { organizationId: ctx.organizationId, outletId, channel: "TAKEAWAY", paidAt: { gte: from, lte: to } },
    select: { createdAt: true, paidAt: true },
    take: MAX_ORDERS,
  });
  return summariseWait(rows.map((r) => ({ placedAt: r.createdAt, billedAt: r.paidAt })));
}
