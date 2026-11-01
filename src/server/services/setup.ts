/**
 * Restaurant setup state and completion management
 */
import type { PrismaClient } from "@prisma/client";
import type { AccessContext } from "@/server/db/scope";
import { ForbiddenError } from "@/server/db/scope";

/**
 * Check if an organization's setup is complete
 */
export async function isSetupComplete(db: PrismaClient, organizationId: string): Promise<boolean> {
  const org = await db.organization.findUnique({
    where: { id: organizationId },
    select: { setupCompleted: true },
  });
  return org?.setupCompleted ?? false;
}

/**
 * Mark organization setup as complete
 * Requires OWNER role
 */
export async function completeSetup(ctx: AccessContext, db: PrismaClient): Promise<boolean> {
  // Only org-wide OWNER can mark setup complete
  const owner = ctx.memberships.find((m) => m.role === "OWNER" && !m.outletId);
  if (!owner) throw new ForbiddenError("Only Owner can complete setup");

  await db.organization.update({
    where: { id: ctx.organizationId },
    data: { setupCompleted: true },
  });
  return true;
}

/**
 * Reset setup state (for testing/recovery)
 * Requires SUPER_ADMIN or Owner
 */
export async function resetSetup(ctx: AccessContext, db: PrismaClient): Promise<boolean> {
  const isSuperAdmin = ctx.isSuperAdmin;
  const isOwner = ctx.memberships.some((m) => m.role === "OWNER" && !m.outletId);

  if (!isSuperAdmin && !isOwner) throw new ForbiddenError("Only Owner or Super Admin can reset setup");

  await db.organization.update({
    where: { id: ctx.organizationId },
    data: { setupCompleted: false },
  });
  return true;
}
