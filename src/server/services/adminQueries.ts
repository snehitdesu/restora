/**
 * Back-office reads (and the few small admin commands they need) that the
 * operator UI requires but no existing service exposed: organization profile,
 * departments, floors, unit conversions, material categories, modifier groups,
 * the role matrix, attendance / leave lists, payment / refund / petty-cash /
 * drawer lists, the cross-material stock ledger, and the audit trail.
 *
 * Conventions (same as documentQueries.ts):
 *  - outlet scope is resolved by `authorizedOutletIds` (explicit foreign outlet
 *    → 403; otherwise the outlets where the actor holds the permission);
 *  - filters run in the database, ordering is deterministic (createdAt desc,
 *    id desc), pages are cursor-based and capped at 200 rows;
 *  - every mutation is validated, authorized, and audited in the same tx.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { gstinSchema } from "@/domain/gst";
import { DepartmentKind, Role } from "@/constants/enums";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertCan, can } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, runInTx } from "@/server/services/_workflow";
import { authorizedOutletIds } from "@/server/services/analytics";
import { buildRoleMatrix, mayGrant, roleScopes } from "@/server/auth/grants";
import { ORG_ONLY_ROLES, OUTLET_ROLES } from "@/server/auth/context";
import { isValidTimeZone } from "@/domain/time";
import { num } from "@/domain/money";
import { canSeeStockValue } from "@/server/services/costVisibility";

const ORDER = [{ createdAt: "desc" as const }, { id: "desc" as const }];
const pageInput = z.object({ take: z.coerce.number().int().positive().max(200).default(50), cursor: z.string().max(64).optional() });
const range = z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() });
const cursorArgs = (cursor?: string): { cursor?: { id: string }; skip?: number } => (cursor ? { cursor: { id: cursor }, skip: 1 } : {});
function paged<T extends { id: string }>(rows: T[], take: number) {
  const items = rows.slice(0, take);
  return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
}
const between = (f: { from?: Date; to?: Date }) => (f.from || f.to ? { gte: f.from, lte: f.to } : undefined);

async function unique<T>(fn: () => Promise<T>, message: string): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") throw new ValidationError(message);
    throw e;
  }
}

// ============================================================
// Organization
// ============================================================

/** Any member may read their organization's profile (name, currency, timezone). */
export async function getOrganization(db: PrismaClient, ctx: AccessContext) {
  const org = await db.organization.findUnique({ where: { id: ctx.organizationId }, select: { id: true, name: true, legalName: true, gstin: true, currency: true, timezone: true, active: true, createdAt: true } });
  if (!org) throw new NotFoundError("Organization not found");
  return { ...org, canManage: can(ctx, "org.manage") && (ctx.isOrgWide || ctx.isSuperAdmin) };
}

const orgPatch = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  legalName: z.string().trim().max(200).nullable().optional(),
  gstin: gstinSchema.nullable().optional(),
  timezone: z.string().refine(isValidTimeZone, "Unknown IANA timezone").optional(),
}).strict();

/** org.manage from an org-wide role. Currency is fixed once set (money columns carry no currency). */
export async function updateOrganization(ctx: AccessContext, patch: z.input<typeof orgPatch>, db: Client = prisma) {
  const data = orgPatch.parse(patch);
  assertCan(ctx, "org.manage");
  if (!ctx.isOrgWide && !ctx.isSuperAdmin) throw new ForbiddenError("Organization settings need an org-wide role");
  return runInTx(db, async (tx) => {
    const before = await tx.organization.findUnique({ where: { id: ctx.organizationId } });
    if (!before) throw new NotFoundError("Organization not found");
    const updated = await tx.organization.update({ where: { id: ctx.organizationId }, data });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Organization", entityId: ctx.organizationId, before: { name: before.name, legalName: before.legalName, gstin: before.gstin, timezone: before.timezone }, after: data });
    return updated;
  });
}

// ============================================================
// Departments (outlet-level; outlet.manage at that outlet)
// ============================================================

export async function listDepartments(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  // Department names are not sensitive: the kitchen filters its stock and worksheet by them.
  if (!can(ctx, "inventory.view", outletId)) assertCan(ctx, "master.view", outletId);
  return db.department.findMany({ where: { organizationId: ctx.organizationId, outletId }, orderBy: [{ active: "desc" }, { name: "asc" }], take: 200 });
}

const deptSchema = z.object({ outletId: z.string().min(1), name: z.string().trim().min(1).max(60), kind: DepartmentKind.zod.default("OTHER") });

export async function createDepartment(ctx: AccessContext, input: z.input<typeof deptSchema>, db: Client = prisma) {
  const data = deptSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "outlet.manage", data.outletId);
  return runInTx(db, async (tx) => {
    const outlet = await tx.outlet.findUnique({ where: { id: data.outletId } });
    if (!outlet || outlet.organizationId !== ctx.organizationId) throw new NotFoundError("Outlet not found");
    const dept = await unique(() => tx.department.create({ data: { organizationId: ctx.organizationId, ...data } }), `Department "${data.name}" already exists at this outlet`);
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Department", entityId: dept.id, outletId: data.outletId, after: data });
    return dept;
  });
}

const deptPatch = z.object({ name: z.string().trim().min(1).max(60).optional(), kind: DepartmentKind.zod.optional(), active: z.boolean().optional() }).strict();

export async function updateDepartment(ctx: AccessContext, id: string, patch: z.input<typeof deptPatch>, db: Client = prisma) {
  const data = deptPatch.parse(patch);
  return runInTx(db, async (tx) => {
    const dept = await tx.department.findUnique({ where: { id } });
    if (!dept || dept.organizationId !== ctx.organizationId) throw new NotFoundError("Department not found");
    assertOutletAccess(ctx, dept.outletId);
    assertCan(ctx, "outlet.manage", dept.outletId);
    const updated = await unique(() => tx.department.update({ where: { organizationId: ctx.organizationId, id }, data }), `Department "${data.name}" already exists at this outlet`);
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Department", entityId: id, outletId: dept.outletId, before: { name: dept.name, kind: dept.kind, active: dept.active }, after: data });
    return updated;
  });
}

// ============================================================
// Floors
// ============================================================

export async function listFloors(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "master.view", outletId);
  const floors = await db.floor.findMany({ where: { organizationId: ctx.organizationId, outletId }, orderBy: [{ sortOrder: "asc" }, { name: "asc" }], take: 100, include: { _count: { select: { tables: true } } } });
  return floors.map(({ _count, ...f }) => ({ ...f, tableCount: _count.tables }));
}

const floorPatch = z.object({ name: z.string().trim().min(1).max(40).optional(), sortOrder: z.number().int().min(0).max(999).optional() }).strict();

export async function updateFloor(ctx: AccessContext, id: string, patch: z.input<typeof floorPatch>, db: Client = prisma) {
  const data = floorPatch.parse(patch);
  return runInTx(db, async (tx) => {
    const floor = await tx.floor.findUnique({ where: { id } });
    if (!floor || floor.organizationId !== ctx.organizationId) throw new NotFoundError("Floor not found");
    assertOutletAccess(ctx, floor.outletId);
    assertCan(ctx, "outlet.manage", floor.outletId);
    const updated = await unique(() => tx.floor.update({ where: { organizationId: ctx.organizationId, id }, data }), `Floor "${data.name}" already exists`);
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Floor", entityId: id, outletId: floor.outletId, before: { name: floor.name, sortOrder: floor.sortOrder }, after: data });
    return updated;
  });
}

// ============================================================
// Master reads
// ============================================================

export async function listUnitConversions(db: PrismaClient, ctx: AccessContext) {
  assertCan(ctx, "master.view");
  // UnitConversion carries scalar ids only (no relations): resolve names in two bounded lookups.
  const rows = await db.unitConversion.findMany({ where: { organizationId: ctx.organizationId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 500 });
  const [units, materials] = await Promise.all([
    db.unit.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.flatMap((r) => [r.fromUnitId, r.toUnitId]))] } }, select: { id: true, code: true } }),
    db.material.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.map((r) => r.materialId ?? ""))] } }, select: { id: true, name: true, sku: true } }),
  ]);
  const unit = new Map(units.map((u) => [u.id, u.code]));
  const material = new Map(materials.map((m) => [m.id, `${m.name} (${m.sku})`]));
  return rows.map((r) => ({ id: r.id, fromUnitId: r.fromUnitId, toUnitId: r.toUnitId, from: unit.get(r.fromUnitId) ?? "?", to: unit.get(r.toUnitId) ?? "?", factor: num(r.factor), materialId: r.materialId, material: r.materialId ? material.get(r.materialId) ?? null : null }));
}

export async function listMaterialCategories(db: PrismaClient, ctx: AccessContext) {
  assertCan(ctx, "master.view");
  return db.materialCategory.findMany({ where: { organizationId: ctx.organizationId }, orderBy: { name: "asc" }, take: 500 });
}

export async function listModifierGroups(db: PrismaClient, ctx: AccessContext) {
  assertCan(ctx, "menu.view");
  const groups = await db.modifierGroup.findMany({
    where: { organizationId: ctx.organizationId },
    orderBy: { name: "asc" },
    take: 500,
    include: { options: { orderBy: { name: "asc" } }, _count: { select: { menuItems: true } } },
  });
  return groups.map(({ _count, options, ...g }) => ({ ...g, itemCount: _count.menuItems, options: options.map((o) => ({ ...o, priceDelta: num(o.priceDelta) })) }));
}

/**
 * The role → permission matrix for the staff screens (server/auth/grants.buildRoleMatrix): permission descriptions,
 * each role's valid assignment scopes, and where this actor may grant it. Needs staff or role administration.
 */
export function roleMatrix(ctx: AccessContext) {
  if (!can(ctx, "staff.manage") && !can(ctx, "role.manage")) throw new ForbiddenError('Missing permission "staff.manage"');
  return buildRoleMatrix(ctx);
}

export type AssignmentProblem = "OUTLET_ROLE_WITHOUT_OUTLET" | "ORG_ROLE_AT_OUTLET" | "INACTIVE_OUTLET";
export type AssignmentIssue = {
  membershipId: string; userId: string; userName: string; email: string; role: string; outletId: string | null; outletName: string | null;
  problem: AssignmentProblem; message: string;
  /** What this actor may do about it (the assignment services re-check both). */
  remedies: { chooseOutletIds: string[]; makeOrganizationWide: boolean };
  /** The actor's own access: nobody changes their own (staff.assignMembership refuses). */
  self: boolean;
};

const ROLE_LABEL = (r: string) => r.charAt(0) + r.slice(1).toLowerCase().replace(/_/g, " ");

/**
 * Assignments that grant nothing (Stage A5): a role assigned at a scope it cannot have (context.isValidMembershipShape:
 * an outlet role organization-wide, an Owner / Admin limited to an outlet), or access to an outlet that is no longer
 * active. buildAccessContext ignores the first kind, so the person silently has no access; this lists them with the
 * fixes the actor is allowed to make. Read-only. Only this organization, and only assignments the actor could manage:
 * organization-wide ones with role.manage, outlet ones at the actor's own outlets with staff.manage.
 */
export async function listAssignmentIssues(db: PrismaClient, ctx: AccessContext): Promise<AssignmentIssue[]> {
  if (!can(ctx, "staff.manage") && !can(ctx, "role.manage")) throw new ForbiddenError('Missing permission "staff.manage"');
  const memberships = await db.membership.findMany({
    where: { organizationId: ctx.organizationId, active: true, user: { organizationId: ctx.organizationId } },
    include: { user: { select: { id: true, name: true, email: true, active: true } }, outlet: { select: { id: true, name: true, active: true, organizationId: true } } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  const orgAdmin = can(ctx, "role.manage");
  const mine = new Set(ctx.isOrgWide || ctx.isSuperAdmin ? (ctx.orgOutletIds ?? ctx.outletIds) : ctx.outletIds);
  const activeOutlets = ctx.isOrgWide || ctx.isSuperAdmin ? (ctx.orgOutletIds ?? ctx.outletIds) : ctx.outletIds.filter((o) => (ctx.orgOutletIds ?? ctx.outletIds).includes(o));
  const issues: AssignmentIssue[] = [];
  for (const m of memberships) {
    if (!m.user.active) continue;
    const role = m.role as Role;
    let problem: AssignmentProblem | null = null;
    let message = "";
    if (m.outletId === null && OUTLET_ROLES.includes(role)) {
      problem = "OUTLET_ROLE_WITHOUT_OUTLET";
      message = `${ROLE_LABEL(role)} works at an outlet, but this assignment names none, so it grants no access. Choose the outlet.`;
    } else if (m.outletId !== null && ORG_ONLY_ROLES.includes(role)) {
      problem = "ORG_ROLE_AT_OUTLET";
      message = `${ROLE_LABEL(role)} is an organization-wide role; limited to one outlet it grants no access. Make it organization-wide.`;
    } else if (m.outlet && (!m.outlet.active || m.outlet.organizationId !== ctx.organizationId)) {
      problem = "INACTIVE_OUTLET";
      message = `${m.outlet.name} is no longer active, so this ${ROLE_LABEL(role)} assignment gives no working access. Choose another outlet.`;
    }
    if (!problem) continue;
    // Visibility: the actor sees an issue only where they manage that kind of assignment.
    const visible = m.outletId === null || ORG_ONLY_ROLES.includes(role) ? orgAdmin : mine.has(m.outletId) || orgAdmin;
    if (!visible) continue;
    const self = m.userId === ctx.userId;
    const scopes = roleScopes(role);
    issues.push({
      membershipId: m.id, userId: m.userId, userName: m.user.name, email: m.user.email, role: m.role, outletId: m.outletId, outletName: m.outlet?.name ?? null,
      problem, message, self,
      remedies: self ? { chooseOutletIds: [], makeOrganizationWide: false } : {
        chooseOutletIds: scopes.includes("outlet") ? activeOutlets.filter((o) => o !== m.outletId && mayGrant(ctx, role, o)) : [],
        makeOrganizationWide: scopes.includes("organization") && mayGrant(ctx, role, null),
      },
    });
  }
  return issues;
}

// ============================================================
// Staff: attendance + leave
// ============================================================

const attendanceQ = pageInput.merge(range).extend({ outletId: z.string().optional(), userId: z.string().optional() });

/** staff.manage sees the outlet's attendance; anyone can see their own (userId = self). */
export async function listAttendance(db: PrismaClient, ctx: AccessContext, input: z.input<typeof attendanceQ>) {
  const f = attendanceQ.parse(input);
  const selfOnly = f.userId === ctx.userId && !can(ctx, "staff.schedule", f.outletId);
  const ids = selfOnly ? (f.outletId ? (assertOutletAccess(ctx, f.outletId), [f.outletId]) : ctx.outletIds) : authorizedOutletIds(ctx, { outletId: f.outletId }, "staff.schedule");
  const rows = await db.attendance.findMany({
    where: { organizationId: ctx.organizationId, outletId: { in: ids }, ...(f.userId ? { userId: f.userId } : {}), ...(between(f) ? { checkIn: between(f) } : {}) },
    orderBy: [{ checkIn: "desc" }, { id: "desc" }],
    take: f.take + 1,
    ...cursorArgs(f.cursor),
  });
  const users = await db.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.map((r) => r.userId))] } }, select: { id: true, name: true } });
  const names = new Map(users.map((u) => [u.id, u.name]));
  return paged(rows.map((r) => ({ ...r, userName: names.get(r.userId) ?? "—" })), f.take);
}

const leaveQ = pageInput.extend({ outletId: z.string().optional(), status: z.enum(["PENDING", "APPROVED", "REJECTED"]).optional(), userId: z.string().optional() });

export async function listLeave(db: PrismaClient, ctx: AccessContext, input: z.input<typeof leaveQ>) {
  const f = leaveQ.parse(input);
  const selfOnly = f.userId === ctx.userId && !can(ctx, "staff.schedule", f.outletId);
  const ids = selfOnly ? (f.outletId ? (assertOutletAccess(ctx, f.outletId), [f.outletId]) : ctx.outletIds) : authorizedOutletIds(ctx, { outletId: f.outletId }, "staff.schedule");
  const rows = await db.leaveRequest.findMany({
    where: { organizationId: ctx.organizationId, outletId: { in: ids }, ...(f.status ? { status: f.status } : {}), ...(f.userId ? { userId: f.userId } : {}) },
    orderBy: ORDER,
    take: f.take + 1,
    ...cursorArgs(f.cursor),
  });
  const users = await db.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.flatMap((r) => [r.userId, r.approvedById ?? ""]))] } }, select: { id: true, name: true } });
  const names = new Map(users.map((u) => [u.id, u.name]));
  return paged(rows.map((r) => ({ ...r, userName: names.get(r.userId) ?? "—", approvedByName: r.approvedById ? names.get(r.approvedById) ?? null : null })), f.take);
}

// ============================================================
// Finance lists
// ============================================================

const paymentsQ = pageInput.merge(range).extend({ outletId: z.string().optional(), method: z.string().max(20).optional(), status: z.string().max(20).optional(), orderId: z.string().optional() });

export async function listPayments(db: PrismaClient, ctx: AccessContext, input: z.input<typeof paymentsQ>) {
  const f = paymentsQ.parse(input);
  const ids = authorizedOutletIds(ctx, { outletId: f.outletId }, "finance.view");
  const rows = await db.payment.findMany({
    where: { organizationId: ctx.organizationId, outletId: { in: ids }, ...(f.method ? { method: f.method } : {}), ...(f.status ? { status: f.status } : {}), ...(f.orderId ? { orderId: f.orderId } : {}), ...(between(f) ? { createdAt: between(f) } : {}) },
    orderBy: ORDER,
    take: f.take + 1,
    ...cursorArgs(f.cursor),
    include: { order: { select: { invoiceNo: true, channel: true, token: true } }, refunds: { select: { amount: true } } },
  });
  return paged(
    rows.map(({ refunds, idempotencyKey: _k, requestHash: _h, ...p }) => ({ ...p, amount: num(p.amount), refunded: refunds.reduce((a, r) => a + num(r.amount), 0) })),
    f.take
  );
}

const refundsQ = pageInput.merge(range).extend({ outletId: z.string().optional() });

export async function listRefunds(db: PrismaClient, ctx: AccessContext, input: z.input<typeof refundsQ>) {
  const f = refundsQ.parse(input);
  const ids = authorizedOutletIds(ctx, { outletId: f.outletId }, "finance.view");
  const rows = await db.refund.findMany({
    where: { organizationId: ctx.organizationId, outletId: { in: ids }, ...(between(f) ? { createdAt: between(f) } : {}) },
    orderBy: ORDER,
    take: f.take + 1,
    ...cursorArgs(f.cursor),
    include: { payment: { select: { method: true, orderId: true, order: { select: { invoiceNo: true, token: true } } } } },
  });
  // Who issued each refund (null: the system, e.g. a gateway webhook or an aggregator cancellation).
  const users = await db.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.map((r) => r.actorId).filter((x): x is string => !!x))] } }, select: { id: true, name: true } });
  const name = new Map(users.map((u) => [u.id, u.name]));
  return paged(rows.map(({ idempotencyKey: _k, ...r }) => ({ ...r, amount: num(r.amount), actorName: r.actorId ? name.get(r.actorId) ?? null : null })), f.take);
}

const pettyQ = pageInput.merge(range).extend({ outletId: z.string().min(1) });

export async function listPettyCash(db: PrismaClient, ctx: AccessContext, input: z.input<typeof pettyQ>) {
  const f = pettyQ.parse(input);
  assertOutletAccess(ctx, f.outletId);
  if (!can(ctx, "finance.petty_cash", f.outletId) && !can(ctx, "finance.view", f.outletId)) throw new ForbiddenError('Missing permission "finance.view"');
  const rows = await db.pettyCashTxn.findMany({
    where: { organizationId: ctx.organizationId, outletId: f.outletId, ...(between(f) ? { createdAt: between(f) } : {}) },
    orderBy: ORDER,
    take: f.take + 1,
    ...cursorArgs(f.cursor),
  });
  return paged(rows.map((r) => ({ ...r, amount: num(r.amount) })), f.take);
}

const drawerQ = pageInput.extend({ outletId: z.string().min(1), status: z.enum(["OPEN", "CLOSED"]).optional() });

export async function listDrawerSessions(db: PrismaClient, ctx: AccessContext, input: z.input<typeof drawerQ>) {
  const f = drawerQ.parse(input);
  assertOutletAccess(ctx, f.outletId);
  // finance.view: every session. The till (payment.take without finance.view, e.g. a cashier; V6 B-11): the outlet's
  // open drawer, which they operate, and the sessions they opened themselves; not other people's counts and variances.
  const all = can(ctx, "finance.view", f.outletId);
  if (!all) assertCan(ctx, "payment.take", f.outletId);
  const rows = await db.cashDrawerSession.findMany({
    where: {
      organizationId: ctx.organizationId, outletId: f.outletId, ...(f.status ? { status: f.status } : {}),
      ...(all ? {} : { OR: [{ status: "OPEN" }, { openedById: ctx.userId }] }),
    },
    orderBy: [{ openedAt: "desc" }, { id: "desc" }],
    take: f.take + 1,
    ...cursorArgs(f.cursor),
  });
  const users = await db.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.map((r) => r.openedById ?? ""))] } }, select: { id: true, name: true } });
  const names = new Map(users.map((u) => [u.id, u.name]));
  return paged(rows.map((r) => ({ ...r, openingFloat: num(r.openingFloat), closingCount: r.closingCount === null ? null : num(r.closingCount), expectedCash: r.expectedCash === null ? null : num(r.expectedCash), variance: r.variance === null ? null : num(r.variance), openedByName: r.openedById ? names.get(r.openedById) ?? null : null })), f.take);
}

// ============================================================
// Inventory: ledger + named stock
// ============================================================

const ledgerQ = pageInput.merge(range).extend({ outletId: z.string().min(1), materialId: z.string().optional(), txnType: z.string().max(40).optional(), sourceType: z.string().max(40).optional() });

/** The append-only stock ledger across materials (read-only; stock is always derived from it). */
export async function listLedger(db: PrismaClient, ctx: AccessContext, input: z.input<typeof ledgerQ>) {
  const f = ledgerQ.parse(input);
  assertOutletAccess(ctx, f.outletId);
  assertCan(ctx, "inventory.view", f.outletId);
  const rows = await db.inventoryLedger.findMany({
    where: {
      organizationId: ctx.organizationId,
      outletId: f.outletId,
      ...(f.materialId ? { materialId: f.materialId } : {}),
      ...(f.txnType ? { txnType: f.txnType } : {}),
      ...(f.sourceType ? { sourceType: f.sourceType } : {}),
      ...(between(f) ? { createdAt: between(f) } : {}),
    },
    orderBy: ORDER,
    take: f.take + 1,
    ...cursorArgs(f.cursor),
    include: { material: { select: { name: true, sku: true, baseUnit: { select: { code: true } } } } },
  });
  // A kitchen login sees quantities only (proposal pp. 8, 12).
  const costs = canSeeStockValue(ctx, f.outletId);
  return paged(
    rows.map(({ material, ...r }) => ({ ...r, qty: num(r.qty), rate: costs ? num(r.rate) : null, amount: costs ? num(r.amount) : null, materialName: material.name, sku: material.sku, unit: material.baseUnit?.code ?? null })),
    f.take
  );
}

// ============================================================
// Audit trail
// ============================================================

const auditQ = pageInput.merge(range).extend({ outletId: z.string().optional(), entityType: z.string().max(60).optional(), entityId: z.string().max(64).optional(), actorId: z.string().max(64).optional(), action: z.string().max(30).optional() });

/**
 * audit.view. Org-wide auditors see organization-level rows (outletId null) and
 * every outlet; outlet-level auditors see only rows of outlets where they hold
 * audit.view. Snapshots are returned as stored (services never log secrets).
 */
export async function listAuditLogs(db: PrismaClient, ctx: AccessContext, input: z.input<typeof auditQ>) {
  const f = auditQ.parse(input);
  const orgLevel = (ctx.isOrgWide || ctx.isSuperAdmin) && can(ctx, "audit.view");
  const ids = authorizedOutletIds(ctx, { outletId: f.outletId }, "audit.view");
  const outletWhere = f.outletId ? { outletId: f.outletId } : orgLevel ? {} : { outletId: { in: ids } };
  const rows = await db.auditLog.findMany({
    where: {
      organizationId: ctx.organizationId,
      ...outletWhere,
      ...(f.entityType ? { entityType: f.entityType } : {}),
      ...(f.entityId ? { entityId: f.entityId } : {}),
      ...(f.actorId ? { actorId: f.actorId } : {}),
      ...(f.action ? { action: f.action } : {}),
      ...(between(f) ? { createdAt: between(f) } : {}),
    },
    orderBy: ORDER,
    take: f.take + 1,
    ...cursorArgs(f.cursor),
    select: { id: true, outletId: true, actorId: true, action: true, entityType: true, entityId: true, before: true, after: true, createdAt: true },
  });
  const users = await db.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.map((r) => r.actorId ?? ""))] } }, select: { id: true, name: true } });
  const names = new Map(users.map((u) => [u.id, u.name]));
  const parse = (s: string | null) => {
    if (s === null) return null;
    try {
      return JSON.parse(s) as unknown;
    } catch {
      return s;
    }
  };
  return paged(rows.map((r) => ({ ...r, actorName: r.actorId ? names.get(r.actorId) ?? null : "system", before: parse(r.before), after: parse(r.after) })), f.take);
}
