/**
 * Restaurant setup (onboarding) state.
 *
 * `Organization.setupCompleted` gates the owner's back office (lib/auth/setupCheck.ts).
 * Completion is an explicit owner decision: no step is mandatory (an owner may
 * add recipes or stock later), so `setupStatus` reports what exists and the
 * owner decides. Changing the flag needs org-wide `org.manage` (the OWNER
 * role; ADMIN deliberately lacks it) and is audited.
 */
import type { AccessContext } from "@/server/db/scope";
import { ForbiddenError, NotFoundError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { prisma } from "@/server/db/client";
import { runInTx, type Client } from "@/server/services/_workflow";

export async function isSetupComplete(db: Client, organizationId: string): Promise<boolean> {
  const org = await db.organization.findUnique({ where: { id: organizationId }, select: { setupCompleted: true } });
  return org?.setupCompleted ?? false;
}

/**
 * What the organization already has, for the setup screen. Counts only; scoped to the caller's organization.
 * Roadmap G-40 adds the path to a first bill: tables, printers, when the first bill was paid and when the restaurant
 * was created (so the screen can say how long the first bill took).
 */
export async function setupStatus(db: Client, ctx: AccessContext) {
  const organizationId = ctx.organizationId;
  const [org, menuItems, recipes, approvedRecipes, openingStockLines, people, tables, printers, firstBill] = await Promise.all([
    db.organization.findUnique({ where: { id: organizationId }, select: { setupCompleted: true, createdAt: true } }),
    db.menuItem.count({ where: { organizationId } }),
    db.recipe.count({ where: { organizationId } }),
    db.recipe.count({ where: { organizationId, versions: { some: { status: "APPROVED" } } } }),
    db.inventoryLedger.count({ where: { organizationId, txnType: "OPENING_BALANCE" } }),
    db.user.count({ where: { organizationId, active: true } }),
    db.restaurantTable.count({ where: { organizationId } }),
    db.printer.count({ where: { organizationId } }),
    db.order.findFirst({ where: { organizationId, status: { in: ["PAID", "REFUNDED"] }, paidAt: { not: null } }, orderBy: { paidAt: "asc" }, select: { paidAt: true } }),
  ]);
  if (!org) throw new NotFoundError("Organization not found");
  return {
    setupCompleted: org.setupCompleted, menuItems, recipes, approvedRecipes, draftRecipes: recipes - approvedRecipes, openingStockLines, people,
    tables, printers, firstBillAt: firstBill?.paidAt?.toISOString() ?? null, startedAt: org.createdAt.toISOString(),
  };
}

function assertOwner(ctx: AccessContext) {
  assertCan(ctx, "org.manage");
  if (!ctx.isSuperAdmin && !ctx.isOrgWide) throw new ForbiddenError("Setup is organization-wide; it needs an org-wide owner");
}

async function setFlag(ctx: AccessContext, value: boolean, db: Client) {
  assertOwner(ctx);
  return runInTx(db, async (tx) => {
    const before = await tx.organization.findUnique({ where: { id: ctx.organizationId }, select: { setupCompleted: true } });
    if (!before) throw new NotFoundError("Organization not found");
    if (before.setupCompleted !== value) {
      await tx.organization.update({ where: { id: ctx.organizationId }, data: { setupCompleted: value } });
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "OrganizationSetup", entityId: ctx.organizationId, before: { setupCompleted: before.setupCompleted }, after: { setupCompleted: value } });
    }
    return { setupCompleted: value, changed: before.setupCompleted !== value };
  });
}

/** Mark setup complete (idempotent: completing twice changes nothing and writes one audit row). */
export function completeSetup(ctx: AccessContext, db: Client = prisma) {
  return setFlag(ctx, true, db);
}

/** Re-open setup (recovery). */
export function resetSetup(ctx: AccessContext, db: Client = prisma) {
  return setFlag(ctx, false, db);
}
