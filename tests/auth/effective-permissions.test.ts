/**
 * Stage A6 — T1 golden effective-permission matrix and T5 shell parity.
 *
 * T1: every restaurant role × every permission × the contexts the Stage A plan lists, evaluated by the real
 * rbac.can() over real access contexts (context.contextFromMemberships). The whole matrix is pinned in
 * __golden__/effective-permissions.json so any change shows up in review as a diff; the approved decisions
 * (A1–A5, D-32..D-38) are also asserted directly below, so a snapshot update alone cannot change them.
 *
 * T5: the shell hands screens exactly what the server's effectivePermissions computes, at the outlet and at the
 * organization level, for every persona.
 */
import { describe, it, expect } from "vitest";
import { contextFromMemberships } from "@/server/auth/context";
import { can, effectivePermissions, OWNER_ONLY, PERMISSIONS, type Permission } from "@/server/auth/rbac";
import { shellPermissions } from "@/lib/auth/shellPermissions";
import { PERSONAS, ctxFor, OUT_A, OUT_B, type Persona } from "../support/personas";

const ROLES = ["OWNER", "ADMIN", "AREA_MANAGER", "MANAGER", "STORE", "KITCHEN", "CAPTAIN", "CASHIER", "ACCOUNTANT"] as const;
const ORG_ROLES = new Set(["OWNER", "ADMIN", "AREA_MANAGER"]);
const user = { id: "u", organizationId: "org", isSuperAdmin: false };
const outlets = (...ids: string[]) => ids.map((id) => ({ id, active: true }));
const held = (ctx: ReturnType<typeof contextFromMemberships>, outletId?: string) => PERMISSIONS.filter((p) => can(ctx, p, outletId));

/** The contexts of the Stage A plan's T1, per role. */
function contexts(role: (typeof ROLES)[number]) {
  const out: Record<string, Permission[]> = {};
  if (ORG_ROLES.has(role)) {
    const org = contextFromMemberships(user, [{ role, outletId: null }], outlets(OUT_A, OUT_B));
    out["organization-wide, no outlet"] = held(org);
    out["organization-wide, at A"] = held(org, OUT_A);
  }
  if (!["OWNER", "ADMIN"].includes(role)) {
    const one = contextFromMemberships(user, [{ role, outletId: OUT_A }], outlets(OUT_A));
    out["sole outlet of a one-outlet organization, no outlet"] = held(one);
    out["sole outlet of a one-outlet organization, at A"] = held(one, OUT_A);
    const two = contextFromMemberships(user, [{ role, outletId: OUT_A }], outlets(OUT_A, OUT_B));
    out["outlet A of two, no outlet"] = held(two);
    out["outlet A of two, at A"] = held(two, OUT_A);
    out["outlet A of two, at B"] = held(two, OUT_B);
  }
  return out;
}

describe("T1: the golden effective-permission matrix", () => {
  const matrix = Object.fromEntries(ROLES.map((r) => [r, contexts(r)]));

  it("matches the reviewed golden file (any change is a reviewable diff)", async () => {
    await expect(JSON.stringify(matrix, null, 1) + "\n").toMatchFileSnapshot("./__golden__/effective-permissions.json");
  });

  it("Owner-only permissions are the Owner's in every context, and nobody else's in any", () => {
    for (const role of ROLES) for (const [label, perms] of Object.entries(matrix[role])) {
      for (const p of OWNER_ONLY) expect(perms.includes(p), `${role} ${label} ${p}`).toBe(role === "OWNER");
    }
  });

  it("the shared catalogue: the Manager of the only outlet edits it; the Manager of one outlet among two does not (organization level), but keeps the outlet's own work", () => {
    const m = matrix.MANAGER;
    for (const p of ["master.manage", "vendor.manage", "recipe.manage"] as Permission[]) {
      expect(m["sole outlet of a one-outlet organization, no outlet"], p).toContain(p);
      expect(m["outlet A of two, no outlet"], p).not.toContain(p);
    }
    for (const p of ["order.create", "payment.take", "menu.price_override", "menu.availability", "staff.schedule", "inventory.adjust"] as Permission[]) expect(m["outlet A of two, at A"], p).toContain(p);
  });

  it("an outlet role gives nothing at an outlet it is not assigned to", () => {
    for (const role of ROLES.filter((r) => !ORG_ROLES.has(r))) expect(matrix[role]["outlet A of two, at B"], role).toEqual([]);
    expect(matrix.AREA_MANAGER["outlet A of two, at B"]).toEqual([]);
  });

  it("organization administration is never reached through an outlet assignment", () => {
    const orgAdmin: Permission[] = ["org.manage", "role.manage", "outlet.structure", "menu.manage", "expense.configure", "vendor.approve", "recipe.approve", "customer.export"];
    for (const role of ROLES.filter((r) => r !== "OWNER" && r !== "ADMIN")) for (const label of Object.keys(matrix[role]).filter((l) => !l.startsWith("organization-wide"))) {
      for (const p of orgAdmin) expect(matrix[role][label], `${role} ${label} ${p}`).not.toContain(p);
    }
  });

  it("the Manager: staff scheduling, never staff accounts, roles, the organization menu, outlet structure or approvals", () => {
    const m = matrix.MANAGER["sole outlet of a one-outlet organization, at A"];
    expect(m).toContain("staff.schedule");
    for (const p of ["staff.manage", "role.manage", "menu.manage", "outlet.structure", "expense.configure", "vendor.approve", "recipe.approve", "customer.export", "org.manage", "audit.view", "integration.manage"] as Permission[]) expect(m, p).not.toContain(p);
  });

  it("assignments of an invalid shape grant nothing (legacy rows): an organization-wide Manager, an outlet-limited Admin or Owner", () => {
    for (const [role, outletId] of [["MANAGER", null], ["CASHIER", null], ["ADMIN", OUT_A], ["OWNER", OUT_A]] as const) {
      const ctx = contextFromMemberships(user, [{ role, outletId }], outlets(OUT_A, OUT_B));
      expect(held(ctx), `${role}@${outletId}`).toEqual([]);
      expect(held(ctx, OUT_A), `${role}@${outletId} at A`).toEqual([]);
      expect(ctx.isOrgWide).toBe(false);
    }
  });
});

describe("T5: the shell gives screens exactly the server's effective permissions", () => {
  it.each(Object.keys(PERSONAS) as Persona[])("%s: outlet-level and organization-level permissions equal effectivePermissions", (persona) => {
    const ctx = ctxFor(persona);
    const shell = shellPermissions(ctx, OUT_A);
    expect(shell.permissions).toEqual(effectivePermissions(ctx, OUT_A));
    expect(shell.orgPermissions).toEqual(effectivePermissions(ctx));
    expect(shell.accessScope).toBe(ctx.isOrgWide ? "organization" : "outlets");
  });

  it("organization-level and outlet-level views differ exactly where the scope model says they should", () => {
    const multi = shellPermissions(ctxFor("MANAGER_MULTI_OUTLET"), OUT_A);
    const catalogue: Permission[] = ["master.manage", "vendor.manage", "recipe.manage"];
    expect(catalogue.filter((p) => multi.permissions.includes(p))).toEqual(catalogue); // at its own outlet
    expect(catalogue.filter((p) => multi.orgPermissions.includes(p))).toEqual([]); // not for the shared catalogue
    const one = shellPermissions(ctxFor("MANAGER_ONE_OUTLET"), OUT_A);
    expect(catalogue.filter((p) => one.orgPermissions.includes(p))).toEqual(catalogue);
  });
});
