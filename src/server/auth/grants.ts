/**
 * Who may give which role where (pure: no database). Moved here from services/staff.ts unchanged (Stage A5) so the
 * role matrix the staff screens read, and the tests that render those screens from real roles, use the very same
 * rules as the assignment services. services/staff.ts re-exports ROLE_RANK and mayGrant.
 */
import type { Role as RoleT } from "@/constants/enums";
import { Role } from "@/constants/enums";
import { type AccessContext, assertOutletAccess, ForbiddenError } from "@/server/db/scope";
import { assertCan, PERMISSIONS, rolePermissions } from "@/server/auth/rbac";
import { ORG_WIDE_ROLES, ORG_ONLY_ROLES, OUTLET_ROLES, isValidMembershipShape } from "@/server/auth/context";
import { ALL_PERMISSION_INFO } from "@/server/auth/permissionInfo";

/** Relative authority of roles. Higher can manage lower. */
export const ROLE_RANK: Record<RoleT, number> = {
  SUPER_ADMIN: 100, OWNER: 90, ADMIN: 80, AREA_MANAGER: 70, MANAGER: 50,
  STORE: 20, KITCHEN: 20, CAPTAIN: 20, CASHIER: 20, ACCOUNTANT: 20, CUSTOMER: 0,
};

const rank = (role: string) => ROLE_RANK[role as RoleT] ?? 0;

/**
 * The actor's highest rank that applies at `outletId`. For an organization-wide grant (null) only organization-wide
 * roles count: an outlet role, however senior, never ranks an organization-wide grant (Stage A, A-D2).
 */
export function actorRank(ctx: AccessContext, outletId?: string | null): number {
  if (ctx.isSuperAdmin) return ROLE_RANK.SUPER_ADMIN;
  const roles = outletId ? [...ctx.orgRoles, ...(ctx.outletRoles[outletId] ?? [])] : outletId === null ? ctx.orgRoles : ctx.orgRoles.length ? ctx.orgRoles : ctx.roles;
  return Math.max(0, ...roles.map(rank));
}

/** May the actor give/take `role` at `outletId` (null = org-wide membership)? */
export function assertCanGrant(ctx: AccessContext, role: RoleT, outletId: string | null) {
  if (role === "SUPER_ADMIN" && !ctx.isSuperAdmin) throw new ForbiddenError("Only a super admin can grant SUPER_ADMIN");
  if (outletId === null || ORG_WIDE_ROLES.includes(role)) {
    assertCan(ctx, "role.manage");
  } else {
    assertOutletAccess(ctx, outletId);
    assertCan(ctx, "staff.manage", outletId);
  }
  const mine = actorRank(ctx, outletId);
  const ceiling = mine >= ROLE_RANK.OWNER ? mine : mine - 1;
  if (rank(role) > ceiling) throw new ForbiddenError(`Cannot grant ${role}: exceeds your authority`);
}

/**
 * Could the actor give `role` at `outletId` (null = organization-wide)? The same rules as assertCanGrant plus the
 * assignment shape, answered instead of thrown: the staff screens offer only these choices (Stage A5). A UI hint;
 * every assignment is still checked by assertCanGrant and the shape check in services/staff.ts.
 */
export function mayGrant(ctx: AccessContext, role: RoleT, outletId: string | null): boolean {
  if (!isValidMembershipShape(role, outletId)) return false;
  try {
    assertCanGrant(ctx, role, outletId);
    return true;
  } catch {
    return false;
  }
}

/** Where a role may be assigned (context.isValidMembershipShape): Owner / Admin organization-wide, outlet roles at an outlet. */
export type AssignmentScope = "organization" | "outlet";
export function roleScopes(role: RoleT): AssignmentScope[] {
  if (ORG_ONLY_ROLES.includes(role)) return ["organization"];
  if (OUTLET_ROLES.includes(role)) return ["outlet"];
  return ["organization", "outlet"];
}

/**
 * The (code-defined) role → permission matrix, described for the staff screens (Stage A5):
 *  - permissionInfo: each permission's label, scope class, sensitivity and condition;
 *  - per role: its permissions, the scopes it may be assigned at, and where THIS actor may grant it (organization-wide,
 *    and which of the actor's outlets), computed with the rules the assignment services enforce.
 * The roles are fixed by the platform; what each may do is the default plus the Owner's changes (Roles & permissions).
 * Every hint is re-checked when an assignment is made.
 */
export function buildRoleMatrix(ctx: AccessContext) {
  const roles = Role.values.filter((r) => r !== "SUPER_ADMIN" && r !== "CUSTOMER");
  const outlets = ctx.isOrgWide || ctx.isSuperAdmin ? (ctx.orgOutletIds ?? ctx.outletIds) : ctx.outletIds;
  return {
    permissions: [...PERMISSIONS],
    permissionInfo: ALL_PERMISSION_INFO,
    roles: roles.map((r) => {
      const scopes = roleScopes(r);
      const organization = scopes.includes("organization") && mayGrant(ctx, r, null);
      const outletIds = scopes.includes("outlet") ? outlets.filter((o) => mayGrant(ctx, r, o)) : [];
      // What the role can do in THIS organization (the Owner's changes included: auth/roleOverrides.ts).
      return { role: r, rank: ROLE_RANK[r], permissions: [...rolePermissions(r, ctx.roleOverrides)], scopes, grantableAt: { organization, outletIds }, grantable: organization || outletIds.length > 0 };
    }),
  };
}
