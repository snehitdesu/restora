/**
 * The permission view a shell hands to the screens (Stage A5): one source, the server's own rbac.can().
 *
 *  - permissions: held at the selected outlet (what an outlet-level action checks).
 *  - orgPermissions: as an organization-level check sees them (can() with no outlet): the shared catalogue
 *    (an organization-wide role, or the permission at every active outlet) and organization administration.
 *  - accessScope: display only.
 *
 * Pure (no request, cookie or database access), so the UI tests build shells from real access contexts with it.
 */
import { PERMISSIONS, can, effectivePermissions, type Permission } from "@/server/auth/rbac";
import type { AccessContext } from "@/server/db/scope";

export function shellPermissions(ctx: AccessContext, outletId: string | null): { permissions: Permission[]; orgPermissions: Permission[]; accessScope: "organization" | "outlets" } {
  return {
    permissions: PERMISSIONS.filter((p) => can(ctx, p, outletId ?? undefined)),
    orgPermissions: effectivePermissions(ctx),
    accessScope: ctx.isOrgWide || ctx.isSuperAdmin ? "organization" : "outlets",
  };
}
