/**
 * Roles & permissions, set by the Owner (Owner request 2026-11-25). Every role starts with the platform default
 * (rbac.ROLE_PERMISSIONS); the Owner may add permissions to a role or take them away, for their own organization only.
 * The changes are stored as RolePermissionOverride rows, loaded into every AccessContext (auth/context.ts) and applied by
 * rbac.rolePermissions, so the services, the routes, the shell and the staff screens all see the same answer.
 *
 * Rules:
 *  - Only the Owner (org.manage) changes them, with the password re-entered (the route's re-auth), and every change is
 *    audited with what was added and removed.
 *  - Owner and Super admin are never changed (the Owner always keeps everything); Customer has no staff permissions.
 *  - Owner-only permissions (rbac.OWNER_ONLY: the organization, customer export, supplier approval, recipe approval)
 *    are never given to another role.
 *  - An organization-administration permission (rbac PERMISSION_SCOPE "org-admin") only works through an
 *    organization-wide role, so it cannot be given to an outlet-only role (it would do nothing).
 *  - Changes apply on each person's next request: an access context is built per request.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, ValidationError } from "@/server/db/scope";
import { CUSTOMIZABLE_ROLES, OWNER_ONLY, PERMISSIONS, ROLE_PERMISSIONS, assertCan, permissionScope, rolePermissions, type Permission } from "@/server/auth/rbac";
import { OUTLET_ROLES, loadRoleOverrides } from "@/server/auth/context";
import { ALL_PERMISSION_INFO } from "@/server/auth/permissionInfo";
import { writeAudit } from "@/server/audit/log";
import { type Client, runInTx } from "@/server/services/_workflow";
import type { Role } from "@/constants/enums";

export { loadRoleOverrides };

/** Why the Owner cannot give `permission` to `role`, or null when they can. */
export function grantBlockedReason(role: string, permission: Permission): string | null {
  if (OWNER_ONLY.includes(permission)) return "Only the Owner can have this";
  if (permissionScope(permission) === "org-admin" && OUTLET_ROLES.includes(role as Role)) return "Works only for an organization-wide role (Admin or Area manager)";
  return null;
}

export type RolePermissionsView = {
  permissions: typeof ALL_PERMISSION_INFO;
  roles: Array<{
    role: string;
    /** The platform default. */
    defaults: Permission[];
    /** What the role has in this organization now. */
    effective: Permission[];
    added: Permission[];
    removed: Permission[];
    /** permission -> why it cannot be given to this role. */
    blocked: Partial<Record<Permission, string>>;
  }>;
};

/** Every customizable role: its default, its current permissions and what may not be given to it. */
export async function rolePermissionsView(db: PrismaClient, ctx: AccessContext): Promise<RolePermissionsView> {
  assertCan(ctx, "org.manage");
  const overrides = await loadRoleOverrides(db, ctx.organizationId);
  return {
    permissions: ALL_PERMISSION_INFO,
    roles: CUSTOMIZABLE_ROLES.map((role) => {
      const defaults = new Set(ROLE_PERMISSIONS[role]);
      const effective = rolePermissions(role, overrides);
      const blocked: Partial<Record<Permission, string>> = {};
      for (const p of PERMISSIONS) {
        const why = grantBlockedReason(role, p);
        if (why && !defaults.has(p)) blocked[p] = why;
      }
      return {
        role,
        defaults: [...defaults],
        effective: [...effective],
        added: [...effective].filter((p) => !defaults.has(p)),
        removed: [...defaults].filter((p) => !effective.has(p)),
        blocked,
      };
    }),
  };
}

const roleSchema = z.enum(CUSTOMIZABLE_ROLES as [Role, ...Role[]]);
const setSchema = z.object({ permissions: z.array(z.enum(PERMISSIONS)).max(PERMISSIONS.length) }).strict();

/**
 * Set exactly what `role` may do in the Owner's organization. Stored as the difference from the default, so a role set
 * back to its default has no rows (and later platform changes to the default reach it).
 */
export async function setRolePermissions(ctx: AccessContext, roleInput: string, input: z.input<typeof setSchema>, db: Client = prisma) {
  assertCan(ctx, "org.manage");
  const role = roleSchema.safeParse(roleInput);
  if (!role.success) throw new ValidationError("The Owner's and Super admin's permissions cannot be changed; choose a staff role");
  const wanted = new Set(setSchema.parse(input).permissions);
  const defaults = new Set(ROLE_PERMISSIONS[role.data]);
  const refused = [...wanted].filter((p) => !defaults.has(p) && grantBlockedReason(role.data, p)).map((p) => `${p}: ${grantBlockedReason(role.data, p)}`);
  if (refused.length) throw new ValidationError(`These cannot be given to ${role.data}: ${refused.join("; ")}`, { fieldErrors: { permissions: refused } });
  const rows = PERMISSIONS.filter((p) => wanted.has(p) !== defaults.has(p)).map((p) => ({ permission: p, granted: wanted.has(p) }));
  return runInTx(db, async (tx) => {
    const before = rolePermissions(role.data, await loadRoleOverrides(tx, ctx.organizationId));
    await tx.rolePermissionOverride.deleteMany({ where: { organizationId: ctx.organizationId, role: role.data } });
    if (rows.length) {
      await tx.rolePermissionOverride.createMany({ data: rows.map((r) => ({ organizationId: ctx.organizationId, role: role.data, permission: r.permission, granted: r.granted, updatedById: ctx.userId === "system" ? null : ctx.userId })) });
    }
    const added = [...wanted].filter((p) => !before.has(p));
    const removed = [...before].filter((p) => !wanted.has(p));
    await writeAudit(tx, ctx, {
      action: "UPDATE", entityType: "RolePermissions", entityId: role.data,
      before: { permissions: [...before].sort() }, after: { permissions: [...wanted].sort(), added, removed, fromDefault: rows.length },
    });
    return { role: role.data, effective: [...wanted], added, removed, isDefault: rows.length === 0 };
  });
}

/** Put a role back to the platform default. */
export async function resetRolePermissions(ctx: AccessContext, roleInput: string, db: Client = prisma) {
  const role = roleSchema.safeParse(roleInput);
  if (!role.success) throw new ValidationError("Choose a staff role");
  return setRolePermissions(ctx, role.data, { permissions: [...ROLE_PERMISSIONS[role.data]] }, db);
}
