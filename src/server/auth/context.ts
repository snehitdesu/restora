/**
 * Builds an AccessContext from a user's memberships. This is the object every
 * service authorizes against. It is derived server-side from the database —
 * never from anything the client sends.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import type { Role } from "@/constants/enums";
import type { AccessContext, RoleOverrides } from "@/server/db/scope";
import { NotFoundError } from "@/server/db/scope";

export const ORG_WIDE_ROLES: Role[] = ["SUPER_ADMIN", "OWNER", "ADMIN", "AREA_MANAGER"];
/** Roles that only exist organization-wide: never limited to one outlet. */
export const ORG_ONLY_ROLES: Role[] = ["SUPER_ADMIN", "OWNER", "ADMIN"];
/** Roles that only exist at an outlet: an organization-wide assignment of one is invalid. */
export const OUTLET_ROLES: Role[] = ["MANAGER", "STORE", "KITCHEN", "CAPTAIN", "CASHIER", "ACCOUNTANT"];

/**
 * Is this membership shaped validly? Owner and Admin are organization-wide; outlet roles name an outlet; Area manager
 * may be either (Stage A, A-D1 / A-D2). The API refuses invalid shapes (staff.ts); a legacy invalid row grants nothing
 * and is listed for the Owner (adminQueries.listAssignmentIssues).
 */
export function isValidMembershipShape(role: string, outletId: string | null): boolean {
  if (outletId === null) return !OUTLET_ROLES.includes(role as Role);
  return !ORG_ONLY_ROLES.includes(role as Role);
}

/** The organization's role changes (auth/roleOverrides.ts), as role -> { add, remove }. */
export async function loadRoleOverrides(db: PrismaClient | Prisma.TransactionClient, organizationId: string): Promise<RoleOverrides> {
  const rows = await db.rolePermissionOverride.findMany({ where: { organizationId }, select: { role: true, permission: true, granted: true } });
  const out: RoleOverrides = {};
  for (const r of rows) {
    const o = (out[r.role] ??= { add: [], remove: [] });
    (r.granted ? o.add : o.remove).push(r.permission);
  }
  return out;
}

/** Also usable inside a transaction (an approver's authority is re-read in the acting service's own transaction). */
export async function buildAccessContext(db: PrismaClient | Prisma.TransactionClient, userId: string): Promise<AccessContext> {
  const user = await db.user.findUnique({
    where: { id: userId },
    include: { memberships: { where: { active: true } } },
  });
  if (!user || !user.active) throw new NotFoundError("User not found or inactive");
  const outlets = await db.outlet.findMany({
    where: { organizationId: user.organizationId },
    select: { id: true, active: true, isTraining: true },
  });
  const overrides = await loadRoleOverrides(db, user.organizationId);
  return contextFromMemberships({ id: user.id, organizationId: user.organizationId, isSuperAdmin: user.isSuperAdmin }, user.memberships, outlets, overrides);
}

/**
 * The access context of a user from their active memberships and their organization's outlets: the pure part of
 * buildAccessContext (no database), shared by it and by the tests that build screens from real roles (Stage A5).
 */
export function contextFromMemberships(
  user: { id: string; organizationId: string; isSuperAdmin: boolean },
  memberships: ReadonlyArray<{ role: string; outletId: string | null }>,
  outlets: ReadonlyArray<{ id: string; active: boolean; isTraining?: boolean }>,
  roleOverrides?: RoleOverrides,
): AccessContext {
  const orgRoles: string[] = [];
  const outletRoles: Record<string, string[]> = {};
  const outletIdSet = new Set<string>();
  const roleSet = new Set<string>();

  for (const m of memberships) {
    if (!isValidMembershipShape(m.role, m.outletId)) continue; // an org-wide outlet role or an outlet-scoped Owner/Admin grants nothing
    roleSet.add(m.role);
    if (m.outletId === null) {
      orgRoles.push(m.role);
    } else {
      (outletRoles[m.outletId] ??= []).push(m.role);
      outletIdSet.add(m.outletId);
    }
  }

  const isOrgWide = user.isSuperAdmin || orgRoles.some((r) => ORG_WIDE_ROLES.includes(r as Role));

  // Org-wide actors implicitly have access to every outlet in their org.
  const outletIds = isOrgWide ? outlets.map((o) => o.id) : [...outletIdSet];

  return {
    userId: user.id,
    organizationId: user.organizationId,
    outletIds,
    roles: [...roleSet],
    outletRoles,
    orgRoles,
    isOrgWide,
    isSuperAdmin: user.isSuperAdmin,
    orgOutletIds: outlets.filter((o) => o.active).map((o) => o.id),
    trainingOutletIds: outlets.filter((o) => o.isTraining).map((o) => o.id),
    ...(roleOverrides && Object.keys(roleOverrides).length ? { roleOverrides } : {}),
  };
}

/**
 * A full-access context for trusted background jobs / seeding within one org.
 * Not reachable from any request path.
 */
export function systemContext(organizationId: string, outletIds: string[] = []): AccessContext {
  return {
    userId: "system",
    organizationId,
    outletIds,
    roles: ["SUPER_ADMIN"],
    outletRoles: {},
    orgRoles: ["SUPER_ADMIN"],
    isOrgWide: true,
    isSuperAdmin: true,
  };
}
