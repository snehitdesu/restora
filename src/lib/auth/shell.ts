/**
 * SERVER-ONLY: resolves the operator shell for server components (layouts /
 * pages). Uses the same session path as the API (getCurrentContext). Never
 * import from a client component.
 */
import { isDemoOrganization } from "@/server/services/demo";
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { prisma } from "@/server/db/client";
import { getCurrentContext } from "@/server/auth/current-user";
import type { Permission } from "@/server/auth/rbac";
import { shellPermissions } from "@/lib/auth/shellPermissions";
import { OUTLET_COOKIE } from "@/constants/auth";
import type { AccessContext } from "@/server/db/scope";
import { servedFeatures } from "@/server/config/edition";
import type { Feature } from "@/lib/edition";

/** kdsEnabled: the outlet uses a kitchen display screen (false = printed kitchen tickets only; services/kitchenDisplay.ts). */
export type ShellOutlet = { id: string; code: string; name: string; timezone: string; kdsEnabled: boolean; isTraining?: boolean };

export type ShellData = {
  user: { id: string; name: string; email: string };
  roles: string[];
  outlets: ShellOutlet[];
  outletId: string | null;
  /** The public demo restaurant (services/demo.ts): a banner says it is shared and rebuilt every night. */
  demo?: boolean;
  /** Permissions held at the selected outlet (UI hints only; the API re-checks). */
  permissions: Permission[];
  /**
   * Permissions as an organization-level check (no outlet named) sees them: rbac.can() without an outlet. This is
   * the check the services make for the shared catalogue (master.manage, vendor.manage, recipe.manage: an
   * organization-wide role, or the permission at every active outlet) and for organization administration. Screens
   * that edit organization-level data ask this, never an organization-wide flag (Stage A5).
   */
  orgPermissions: Permission[];
  /** Display only (labels such as "Organization (all)" vs "All my outlets"); never an authorization decision. */
  accessScope: "organization" | "outlets";
  /** Installed desktop app (loopback Next.js), not the hosted deployment. */
  desktop: boolean;
  /** rc.10: this is a cloud-mode counter's own engine, billing offline (AHAROS_OFFLINE_COUNTER=1). */
  offlineCounter?: boolean;
  /** Features this edition serves (lib/edition.ts): deferred ones are hidden; their APIs answer 404 anyway. */
  features: Feature[];
};

/**
 * Resolve the shell once per request: the (app) layout and the page both need
 * it, so React's request-scoped `cache` dedupes the session + outlet queries.
 */
const loadShell = cache(async (): Promise<{ shell: ShellData; ctx: AccessContext } | null> => {
  const current = await getCurrentContext();
  if (!current) return null;
  const { ctx, user } = current;
  const outlets = await prisma.outlet.findMany({
    where: { organizationId: ctx.organizationId, active: true, ...(ctx.isOrgWide || ctx.isSuperAdmin ? {} : { id: { in: ctx.outletIds } }) },
    orderBy: { code: "asc" },
    select: { id: true, code: true, name: true, timezone: true, kdsEnabled: true, isTraining: true },
  });
  const preferred = (await cookies()).get(OUTLET_COOKIE)?.value;
  const outletId = outlets.find((o) => o.id === preferred)?.id ?? outlets[0]?.id ?? null;
  return { ctx, shell: { user: { id: user.id, name: user.name, email: user.email }, roles: ctx.roles, outlets, outletId, ...shellPermissions(ctx, outletId), desktop: process.env.AHAROS_DESKTOP === "1", ...(process.env.AHAROS_OFFLINE_COUNTER === "1" ? { offlineCounter: true } : {}), features: servedFeatures(), ...((await isDemoOrganization(prisma, ctx.organizationId)) ? { demo: true } : {}) } };
});

/** Resolve the session or send the user to /login (with a return path). */
export async function requireShell(returnTo: string): Promise<{ shell: ShellData; ctx: AccessContext }> {
  const loaded = await loadShell();
  if (!loaded) redirect(`/login?next=${encodeURIComponent(returnTo)}`);
  return loaded;
}
