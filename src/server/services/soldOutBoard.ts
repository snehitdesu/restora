/**
 * What is sold out right now at an outlet (everywhere, or at this outlet only), for the start-of-shift board on the
 * dashboard. Read-only. Needs menu.availability, the permission that changes it.
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";

const SHOW = 6;

export async function soldOutNow(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "menu.availability", outletId);
  const where = {
    organizationId: ctx.organizationId,
    active: true,
    OR: [{ soldOut: true }, { outletOverrides: { some: { outletId, soldOut: true } } }],
  };
  const [count, items] = await Promise.all([
    db.menuItem.count({ where: { ...where, organizationId: ctx.organizationId } }),
    db.menuItem.findMany({ where: { ...where, organizationId: ctx.organizationId }, select: { name: true }, orderBy: { name: "asc" }, take: SHOW }),
  ]);
  return { count, names: items.map((i) => i.name), more: Math.max(0, count - items.length) };
}
