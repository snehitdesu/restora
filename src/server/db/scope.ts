/**
 * Tenant scoping guard. Tenant isolation in RESTORA is enforced HERE, in the
 * application layer, and nowhere else.
 *
 * Every business row carries scalar `organizationId` (and usually `outletId`).
 * These helpers make it hard to write a query that accidentally crosses a
 * tenant boundary: callers build a `where` clause through `orgScope` /
 * `outletScope`, which always inject the caller's organization and the set of
 * outlets they are allowed to touch. A row loaded by id is checked against
 * `ctx.organizationId` before use, and a row of another organization is
 * reported as not found (404), never as forbidden, so its existence is not
 * revealed.
 *
 * There is NO database row-level security: no PostgreSQL migration creates a
 * policy (V6 finding SEC-V6-01; an earlier version of this comment claimed
 * otherwise). One forgotten `where` therefore crosses tenants. The guards are:
 *  - tests/domain/org-isolation.test.ts and the other two-organization tests
 *    (cross-tenant reads, writes and deletes answer 404);
 *  - tests/security/tenant-scope-static.test.ts, which fails when a file gains
 *    a tenant-table query without an organization filter or check.
 * RLS as defence in depth is evaluated separately (docs/v6/RESTORA_V6_SECURITY_PLAN.md
 * SEC-V6-01 (c)); it is not in place.
 */

export type AccessContext = {
  userId: string;
  organizationId: string;
  /** Outlet ids the actor may access. Empty array + isOrgWide=false => nothing. */
  outletIds: string[];
  /** Distinct roles the actor holds anywhere in the org. */
  roles: string[];
  /** Roles held per outlet (outletId -> roles). Org-wide roles apply everywhere. */
  outletRoles: Record<string, string[]>;
  /** Org-wide roles (from memberships with outletId = null). */
  orgRoles: string[];
  /** Owners/admins/area managers with organization-wide reach. */
  isOrgWide: boolean;
  isSuperAdmin: boolean;
  /**
   * Active outlets of the organization (set by buildAccessContext). The shared catalogue (materials, units,
   * suppliers, recipes) may be changed by a user who holds the permission at every one of them (rbac.ts). When
   * absent, as in hand-built contexts, only an organization-wide role qualifies.
   */
  orgOutletIds?: string[];
  /** Training (practice) outlets of the organization, set by buildAccessContext: left out of reports across outlets. */
  trainingOutletIds?: string[];
  /**
   * The Owner's changes to role permissions in this organization (auth/roleOverrides.ts), loaded by
   * buildAccessContext: role -> permissions added to / removed from the platform default. Absent = the defaults.
   */
  roleOverrides?: RoleOverrides;
};

/** role -> permissions the Owner added to / removed from the platform default for that role. */
export type RoleOverrides = Record<string, { add: string[]; remove: string[] }>;

/** where-clause fragment restricting to the caller's organization. */
export function orgScope(ctx: AccessContext): { organizationId: string } {
  return { organizationId: ctx.organizationId };
}

/**
 * where-clause fragment restricting to the caller's organization AND the
 * outlets they may access. Org-wide actors are restricted to org only.
 */
export function outletScope(ctx: AccessContext): {
  organizationId: string;
  outletId?: { in: string[] };
} {
  if (ctx.isSuperAdmin || ctx.isOrgWide) {
    return { organizationId: ctx.organizationId };
  }
  return {
    organizationId: ctx.organizationId,
    outletId: { in: ctx.outletIds },
  };
}

/** Throw if the actor may not touch the given outlet. */
export function assertOutletAccess(ctx: AccessContext, outletId: string): void {
  if (ctx.isSuperAdmin || ctx.isOrgWide) return;
  if (!ctx.outletIds.includes(outletId)) {
    throw new ForbiddenError(`No access to outlet ${outletId}`);
  }
}

export class ForbiddenError extends Error {
  status = 403;
  constructor(message = "Forbidden") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export class NotFoundError extends Error {
  status = 404;
  constructor(message = "Not found") {
    super(message);
    this.name = "NotFoundError";
  }
}

export class UnauthorizedError extends Error {
  status = 401;
  constructor(message = "Authentication required") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/** 409: the request conflicts with existing state (e.g. an idempotency key reused for a different request). */
export class ConflictError extends Error {
  status = 409;
  constructor(message = "Conflict") {
    super(message);
    this.name = "ConflictError";
  }
}

export class ValidationError extends Error {
  status = 422;
  details?: unknown;
  constructor(message = "Validation failed", details?: unknown) {
    super(message);
    this.name = "ValidationError";
    this.details = details;
  }
}
