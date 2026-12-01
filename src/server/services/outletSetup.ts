/**
 * What an outlet has set up so far, for the dashboard's "Getting ready" card (domain/outletSetupReadiness.ts holds
 * the rules). Read-only counts; needs outlet.manage.
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess, NotFoundError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { outletSetupSteps, outletReadyToOpen, type SetupFacts } from "@/domain/outletSetupReadiness";

export async function outletSetupStatus(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  const org = ctx.organizationId;
  const outlet = await db.outlet.findFirst({ where: { id: outletId, organizationId: org }, select: { openTime: true, closeTime: true, guestQrToken: true } });
  if (!outlet) throw new NotFoundError("Outlet not found");
  const [menuItemsActive, tables, staff, printers, payment] = await Promise.all([
    db.menuItem.count({ where: { organizationId: org, active: true } }),
    db.restaurantTable.count({ where: { organizationId: org, outletId } }),
    db.user.count({ where: { organizationId: org, active: true } }),
    db.printer.count({ where: { organizationId: org, outletId, active: true } }),
    db.integrationConnection.count({ where: { organizationId: org, kind: "PAYMENT", status: "CONNECTED" } }),
  ]);
  const facts: SetupFacts = {
    menuItemsActive,
    tablesOrQr: tables + (outlet.guestQrToken ? 1 : 0),
    staffWithRole: staff,
    printersConfigured: printers,
    openingHoursSet: Boolean(outlet.openTime && outlet.closeTime),
    onlinePaymentConnected: payment > 0,
  };
  return { steps: outletSetupSteps(facts), readyToOpen: outletReadyToOpen(facts) };
}
