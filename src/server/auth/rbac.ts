/**
 * Centralized role-based access control.
 *
 * The permission matrix is the single source of truth for "what can each role
 * do". Services call `assertCan(ctx, permission, outletId?)` before any state
 * change. Never rely on the frontend hiding a route/button.
 */
import type { Role } from "@/constants/enums";
import { type AccessContext, ForbiddenError, type RoleOverrides } from "@/server/db/scope";

// Granular permissions. Add here, then grant to roles in ROLE_PERMISSIONS.
export const PERMISSIONS = [
  // org / outlet / staff
  "org.manage",
  "outlet.manage",
  // An outlet's code, timezone, currency, active flag, GSTIN and invoice series (organization administration).
  "outlet.structure",
  // Bill and receipt templates: what customer documents show (V6 increment 8). Owner and Admin.
  "settings.receipts",
  // Staff accounts and access: create, assign roles, password links and invitations, deactivate, reset PINs.
  "staff.manage",
  // Shift work at an outlet: attendance, leave decisions, shifts, roster, staff-hours report.
  "staff.schedule",
  "role.manage",
  // master data
  "master.view",
  "master.manage",
  // vendors + procurement
  "vendor.view",
  "vendor.manage",
  // Activate or unblock a supplier, and change its bank account, IFSC, UPI id or GSTIN.
  "vendor.approve",
  "purchase.view",
  "purchase.create",
  // Raise (and submit / cancel) an internal indent: the kitchen asking the store
  // for stock (proposal pp. 5, 8). Indents carry no prices.
  "indent.create",
  "purchase.approve",
  "grn.create",
  "bill.manage",
  "vendor.pay",
  // inventory
  "inventory.view",
  "inventory.issue",
  "inventory.transfer",
  "inventory.count",
  "inventory.wastage",
  "inventory.produce",
  "inventory.adjust",
  "inventory.approve_adjustment",
  // recipes / menu
  "recipe.view",
  "recipe.manage",
  "recipe.approve",
  "menu.view",
  // The organization's menu: items, base prices, tax rates, variants, modifiers, categories.
  "menu.manage",
  // An outlet's own selling price for a menu item (an override of the base price).
  "menu.price_override",
  // An outlet's sold-out / available state for a menu item.
  "menu.availability",
  // pos / orders
  "order.view",
  "order.create",
  "order.modify",
  "order.cancel",
  "order.discount",
  "payment.take",
  "payment.refund",
  // kitchen
  "kot.view",
  "kot.update",
  // Floor staff: mark a READY ticket SERVED (no other KDS transition).
  "kot.serve",
  // finance
  "finance.view",
  "finance.reconcile",
  "finance.petty_cash",
  "expense.manage",
  // Expense categories (organization configuration).
  "expense.configure",
  // crm
  "customer.view",
  "customer.manage",
  // Bulk customer data: the customer and loyalty lists with phone numbers, on screen or downloaded.
  "customer.export",
  "loyalty.manage",
  // Group 6: coupons, tiers, referrals, campaigns, feedback handling, lifecycle settings (growth.view: read-only reports).
  "growth.view",
  "growth.manage",
  "reservation.manage",
  // analytics / ops
  "reports.view",
  // The Owner Dashboard headlines (Slice 1A): net sales, AOV, recipe coverage, collected against billed. Granted
  // explicitly (EXPLICIT_GRANT_ONLY): never inherited by a role defined as "everything except ...".
  "dashboard.owner",
  "anomaly.view",
  "anomaly.resolve",
  "task.view",
  "task.manage",
  "audit.view",
  "integration.manage",
  "export.run",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

const ALL: Permission[] = [...PERMISSIONS];

/**
 * The Owner's alone (no Admin, Area manager or outlet role holds them):
 *  - org.manage: the organization itself.
 *  - customer.export: bulk customer and loyalty data, on screen or exported (Stage A, D4).
 *  - vendor.approve: activating / re-activating a supplier, lifting a blacklist, supplier bank / IFSC / UPI / GSTIN
 *    changes, and seeing those payment details unmasked (Stage A5, supersedes A1-A3 where Admin / Area manager held it).
 *  - recipe.approve: approving or retiring a production recipe version and the stocked switch (Stage A5, likewise).
 * SUPER_ADMIN (the platform operator, never a restaurant role) keeps ALL as before.
 */
export const OWNER_ONLY: Permission[] = ["org.manage", "customer.export", "vendor.approve", "recipe.approve"];

/**
 * Permissions no role receives by inheritance (finding S-2). ADMIN and AREA_MANAGER are defined as "ALL except ...",
 * so before this list every new permission flowed to them silently, unreviewed. A permission listed here reaches a
 * role only when that role names it below. OWNER and SUPER_ADMIN keep ALL.
 *  - dashboard.owner: the Owner Dashboard. ADMIN holds it by an explicit grant (an organization administrator already
 *    holds reports.view and finance.view at every outlet, which expose the same figures); AREA_MANAGER and the outlet
 *    roles do not.
 */
export const EXPLICIT_GRANT_ONLY: Permission[] = ["dashboard.owner"];
const inheritable = (p: Permission) => !OWNER_ONLY.includes(p) && !EXPLICIT_GRANT_ONLY.includes(p);

// Role -> permissions. "*" via ALL for top roles.
export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  SUPER_ADMIN: ALL,
  OWNER: ALL,
  AREA_MANAGER: ALL.filter((p) => inheritable(p) && p !== "role.manage" && p !== "settings.receipts"),
  ADMIN: [...ALL.filter(inheritable), "dashboard.owner"],
  // Outlet-scoped. Stage A (2026-11-03): staff accounts and roles moved to the Owner (staff.manage removed; shift work
  // kept as staff.schedule); recipe versions are approved by the Owner (recipe.approve removed); the organization menu
  // was never changeable by an outlet role, so menu.manage is replaced by the outlet's own price and availability.
  MANAGER: [
    "outlet.manage",
    "staff.schedule",
    "master.view",
    "master.manage",
    "vendor.view",
    "vendor.manage",
    "purchase.view",
    "purchase.create",
    "indent.create",
    "purchase.approve",
    "grn.create",
    "bill.manage",
    "vendor.pay",
    "inventory.view",
    "inventory.issue",
    "inventory.transfer",
    "inventory.count",
    "inventory.wastage",
    "inventory.produce",
    "inventory.adjust",
    "inventory.approve_adjustment",
    "recipe.view",
    "recipe.manage",
    "menu.view",
    "menu.price_override",
    "menu.availability",
    "order.view",
    "order.create",
    "order.modify",
    "order.cancel",
    "order.discount",
    "payment.take",
    "payment.refund",
    "kot.view",
    "kot.update",
    "kot.serve",
    "finance.view",
    "finance.reconcile",
    "finance.petty_cash",
    "expense.manage",
    "customer.view",
    "customer.manage",
    "loyalty.manage",
    "growth.view",
    "growth.manage",
    "reservation.manage",
    "reports.view",
    "anomaly.view",
    "anomaly.resolve",
    "task.view",
    "task.manage",
    "export.run",
  ],
  STORE: [
    "master.view",
    "vendor.view",
    "purchase.view",
    "purchase.create",
    "indent.create",
    "grn.create",
    "inventory.view",
    "inventory.issue",
    "inventory.transfer",
    "inventory.count",
    "inventory.wastage",
    "inventory.produce",
    "inventory.adjust",
    "recipe.view",
    "task.view",
  ],
  // Production floor (proposal pp. 8, 12): kitchen stock, indents, wastage,
  // production and dish sales. No costs, no dues (cost fields are hidden by
  // the services for logins without reports/purchase/finance access).
  KITCHEN: ["recipe.view", "menu.view", "kot.view", "kot.update", "order.view", "inventory.view", "inventory.wastage", "inventory.produce", "indent.create", "task.view"],
  CAPTAIN: ["menu.view", "order.view", "order.create", "order.modify", "kot.view", "kot.serve", "customer.view", "reservation.manage"],
  CASHIER: [
    "menu.view",
    "order.view",
    "order.create",
    "order.modify",
    "order.discount",
    "payment.take",
    "customer.view",
    "customer.manage",
    // No "finance.view" (V6 increment 5, B-11 / SEC-V6-02): a cashier runs the till (orders, payments, the cash drawer
    // through payment.take: open, cash in / out, close, and the outlet's open drawer plus their own sessions) but does
    // not see P&L, tax, vendor dues / aging / statements, reconciliations, expenses or vendor payments.
    // The counter runs the host stand on a desktop without a captain: bookings, check-in, walk-ins and the waitlist.
    "reservation.manage",
  ],
  ACCOUNTANT: [
    "master.view",
    "vendor.view",
    "purchase.view",
    "bill.manage",
    "vendor.pay",
    "order.view",
    "finance.view",
    "finance.reconcile",
    "finance.petty_cash",
    "expense.manage",
    "reports.view",
    "anomaly.view",
    "export.run",
  ],
  CUSTOMER: [],
};

/** Roles whose permissions the Owner may change (never Owner, Super admin or Customer). */
export const CUSTOMIZABLE_ROLES: Role[] = ["ADMIN", "AREA_MANAGER", "MANAGER", "STORE", "KITCHEN", "CAPTAIN", "CASHIER", "ACCOUNTANT"];

/** A role's permissions in an organization: the platform default with the Owner's changes (auth/roleOverrides.ts). */
export function rolePermissions(role: string, overrides?: RoleOverrides): Set<Permission> {
  const set = new Set<Permission>(ROLE_PERMISSIONS[role as Role] ?? []);
  const o = overrides?.[role];
  if (o && CUSTOMIZABLE_ROLES.includes(role as Role)) {
    for (const p of o.remove) set.delete(p as Permission);
    // Defence in depth: an Owner-only permission or an unknown name never reaches another role, whatever is stored.
    for (const p of o.add) if ((PERMISSIONS as readonly string[]).includes(p) && !OWNER_ONLY.includes(p as Permission)) set.add(p as Permission);
  }
  return set;
}

/** Compute the union of permissions for a set of roles (with the organization's role changes, when given). */
export function permissionsForRoles(roles: string[], overrides?: RoleOverrides): Set<Permission> {
  const set = new Set<Permission>();
  for (const r of roles) for (const p of rolePermissions(r, overrides)) set.add(p);
  return set;
}

/**
 * Where a permission applies (Stage A scope model). Permissions not listed are outlet permissions: held through a role
 * at that outlet or an organization-wide role (and, checked without an outlet, at any accessible outlet).
 *
 *  - "catalogue": the shared operating catalogue (materials, units, suppliers, recipes) used by every outlet. Allowed
 *    for an organization-wide role holding it, or for a user who holds it at EVERY active outlet of the organization,
 *    so a one-outlet restaurant's Manager runs it without being made organization-wide.
 *  - "org-admin": organization administration. Only through an organization-wide role, never an outlet membership.
 *
 * The services, the shell (src/lib/auth/shell.ts) and the role screen all ask can(), so they cannot disagree.
 */
export type PermissionScope = "outlet" | "catalogue" | "org-admin";
export const PERMISSION_SCOPE: Partial<Record<Permission, Exclude<PermissionScope, "outlet">>> = {
  "master.manage": "catalogue",
  "vendor.manage": "catalogue",
  "recipe.manage": "catalogue",
  "org.manage": "org-admin",
  "role.manage": "org-admin",
  "outlet.structure": "org-admin",
  "settings.receipts": "org-admin",
  "menu.manage": "org-admin",
  "recipe.approve": "org-admin",
  "vendor.approve": "org-admin",
  "expense.configure": "org-admin",
  "customer.export": "org-admin",
};
export const permissionScope = (p: Permission): PermissionScope => PERMISSION_SCOPE[p] ?? "outlet";

/** Emergency switch for a deployed desktop: RBAC_CATALOGUE_SCOPE=strict restores "organization-wide roles only". */
const catalogueStrict = () => process.env.RBAC_CATALOGUE_SCOPE === "strict";

/** Holds `permission` at every active outlet of the organization (catalogue scope, non-org-wide actor). */
function coversEveryOutlet(ctx: AccessContext, permission: Permission): boolean {
  if (catalogueStrict()) return false;
  const all = ctx.orgOutletIds;
  if (!all || all.length === 0) return false;
  return all.every((o) => ctx.outletIds.includes(o) && permissionsForRoles([...ctx.orgRoles, ...(ctx.outletRoles[o] ?? [])], ctx.roleOverrides).has(permission));
}

/**
 * Does the actor have `permission`? If `outletId` is given, the permission must
 * come from a role held at that outlet (or an org-wide role). Super admins and
 * org-wide actors are checked against their global role set. Catalogue and
 * org-admin permissions follow PERMISSION_SCOPE.
 */
/**
 * rc.10 offline billing (docs/rc10-offline-billing-plan.md §1): a cloud-mode counter billing offline runs its own engine
 * with AHAROS_OFFLINE_COUNTER=1. There, whatever the person's role, only taking orders, kitchen tickets, bills, cash /
 * counter UPI, discounts and cancelling unpaid orders are allowed. Refunds, menu, price, stock, staff, settings,
 * reports and day close stay online-only. Enforced here, so every route and screen follows it.
 */
export const OFFLINE_COUNTER_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>([
  "menu.view", "order.view", "order.create", "order.modify", "order.cancel", "order.discount", "payment.take", "kot.view", "kot.update", "kot.serve",
]);

export function can(ctx: AccessContext, permission: Permission, outletId?: string): boolean {
  if (process.env.AHAROS_OFFLINE_COUNTER === "1" && !OFFLINE_COUNTER_PERMISSIONS.has(permission)) return false;
  if (ctx.isSuperAdmin) return true;
  const scope = PERMISSION_SCOPE[permission];
  // Org-admin needs an organization-wide role, whose outlets are the whole organization. As before Stage A, a foreign
  // outlet id is not refused here: the service's own lookup answers 404, so another tenant's outlets stay invisible.
  if (scope === "org-admin") return ctx.isOrgWide && permissionsForRoles(ctx.orgRoles, ctx.roleOverrides).has(permission);
  // Catalogue scope governs organization-level checks (no outlet named): edits to the shared catalogue. A check that
  // names an outlet (e.g. resolving that outlet's unmapped POS sales) keeps the ordinary outlet rule below, exactly as
  // before Stage A.
  if (scope === "catalogue" && !outletId) return ctx.isOrgWide ? permissionsForRoles(ctx.roles, ctx.roleOverrides).has(permission) : coversEveryOutlet(ctx, permission);

  // Roles that apply for this check.
  let roles: string[];
  if (!outletId || ctx.isOrgWide) {
    roles = ctx.roles;
  } else {
    // outlet-specific: org-wide roles + roles at that outlet
    roles = [...ctx.orgRoles, ...(ctx.outletRoles[outletId] ?? [])];
    // Must actually have access to the outlet at all.
    if (!ctx.outletIds.includes(outletId)) return false;
  }
  return permissionsForRoles(roles, ctx.roleOverrides).has(permission);
}

export type AssertProbeEvent = { permission: Permission; outletId?: string; allowed: boolean };
let assertProbe: ((e: AssertProbeEvent) => void) | null = null;
/** Test hook (Stage A4 route sweep): observe every assertCan a request performs. Never set in production code. */
export function __setAssertProbe(probe: ((e: AssertProbeEvent) => void) | null): void { assertProbe = probe; }

/**
 * Why `permission` is refused, in words: the shared-catalogue and organization-administration reasons when the actor
 * holds the permission somewhere (so "you lack it" would be misleading), otherwise the plain missing permission.
 * Used by assertCan and by the router's route check, so both layers explain a refusal the same way.
 */
export function explainRefusal(ctx: AccessContext, permission: Permission, outletId?: string): string {
  const scope = PERMISSION_SCOPE[permission];
  const heldSomewhere = permissionsForRoles(ctx.roles, ctx.roleOverrides).has(permission);
  if (scope === "catalogue" && !outletId && heldSomewhere) {
    return `Materials, units, suppliers and recipes are shared by every outlet: "${permission}" is needed at every outlet of the organization, or through an organization-wide role`;
  }
  if (scope === "org-admin" && heldSomewhere) return `"${permission}" is organization administration and needs an organization-wide role`;
  return `Missing permission "${permission}"${outletId ? ` for outlet ${outletId}` : ""}`;
}

/** Throw ForbiddenError unless the actor has the permission. */
export function assertCan(ctx: AccessContext, permission: Permission, outletId?: string): void {
  const allowed = can(ctx, permission, outletId);
  assertProbe?.({ permission, outletId, allowed });
  if (!allowed) throw new ForbiddenError(explainRefusal(ctx, permission, outletId));
}

/** Everything the actor can do (at `outletId` when given): what the shell and the role screen show. */
export function effectivePermissions(ctx: AccessContext, outletId?: string): Permission[] {
  return PERMISSIONS.filter((p) => can(ctx, p, outletId));
}
