/**
 * Owner onboarding guard for the back-office layout ((app)/layout.tsx).
 *
 * An OWNER whose organization has not completed setup is sent to /setup.
 * The current path comes from PATH_HEADER, which the middleware sets (and
 * overwrites) for every PROTECTED_PAGES entry. Without it the guard does
 * nothing rather than guess, so it can never redirect /setup to itself.
 *
 * Pages that setup itself depends on stay reachable: materials and units
 * (/master) must exist before recipes and opening stock can be imported, and
 * the menu, recipe, inventory and staff screens are where the imported data
 * is reviewed and corrected.
 */
import { redirect } from "next/navigation";
import { prisma } from "@/server/db/client";
import type { AccessContext } from "@/server/db/scope";

export const SETUP_EXEMPT_PATHS = ["/setup", "/account", "/settings", "/master", "/menu", "/recipes", "/inventory", "/staff"];

const exempt = (path: string) => SETUP_EXEMPT_PATHS.some((p) => path === p || path.startsWith(`${p}/`));

/** Where the guard sends the caller, or null to let the page render. Exposed for tests. */
export async function setupRedirectFor(ctx: AccessContext, currentPath: string | null): Promise<string | null> {
  if (!ctx.roles.includes("OWNER") && !ctx.orgRoles.includes("OWNER")) return null; // only owners run setup
  if (!currentPath || !currentPath.startsWith("/") || exempt(currentPath)) return null;
  const org = await prisma.organization.findUnique({ where: { id: ctx.organizationId }, select: { setupCompleted: true } });
  if (!org || org.setupCompleted) return null;
  return `/setup?next=${encodeURIComponent(currentPath)}`;
}

export async function checkSetupRequired(ctx: AccessContext, currentPath: string | null): Promise<void> {
  const target = await setupRedirectFor(ctx, currentPath);
  if (target) redirect(target);
}
