/**
 * Setup state check for authenticated routes
 */
import { redirect } from "next/navigation";
import { prisma } from "@/server/db/client";
import type { AccessContext } from "@/server/db/scope";

/**
 * Check if setup is required and redirect if needed
 * Call this from app layout after requireShell
 *
 * Pages that don't require setup check can be excluded with SETUP_EXEMPT_PATHS
 */
export async function checkSetupRequired(
  ctx: AccessContext,
  currentPath: string
): Promise<void> {
  // Exempt paths that don't require setup (setup page itself, settings, logout, etc)
  const SETUP_EXEMPT_PATHS = [
    "/setup",
    "/account",
    "/forgot-password",
    "/recover",
    "/verify-email",
    "/lock",
    "/api/",
  ];

  // Only check for OWNER role (non-owners don't need to complete setup)
  const isOwner = ctx.roles.includes("OWNER");
  if (!isOwner) return;

  // Skip check if path is exempt
  if (SETUP_EXEMPT_PATHS.some((path) => currentPath.startsWith(path))) {
    return;
  }

  // Check if setup is complete
  const org = await prisma.organization.findUnique({
    where: { id: ctx.organizationId },
    select: { setupCompleted: true },
  });

  if (!org?.setupCompleted) {
    // Redirect to setup
    redirect(`/setup?next=${encodeURIComponent(currentPath)}`);
  }
}
