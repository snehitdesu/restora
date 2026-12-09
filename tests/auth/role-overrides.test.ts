/**
 * Roles & permissions set by the Owner (auth/roleOverrides.ts), against the real database and access contexts:
 *
 *  R1 the default is unchanged until the Owner changes a role; added / removed permissions reach every holder of the
 *     role at their next request (buildAccessContext), in can(), the role matrix and other services
 *  R2 only the Owner changes them; Owner / Super admin are not changeable; Owner-only permissions and organization
 *     administration for an outlet role are refused; reset puts the default back (no rows left)
 *  R3 one organization's changes never touch another's; audit rows record what changed
 *  R4 defence in depth: a stored row adding an Owner-only permission grants nothing
 */
import { describe, it, expect, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { ForbiddenError, ValidationError } from "@/server/db/scope";
import { buildAccessContext } from "@/server/auth/context";
import { can, ROLE_PERMISSIONS, rolePermissions } from "@/server/auth/rbac";
import { buildRoleMatrix } from "@/server/auth/grants";
import { resetRolePermissions, rolePermissionsView, setRolePermissions } from "@/server/auth/roleOverrides";

const RUN = Date.now().toString(36);
let n = 0;

async function org(label: string) {
  const o = await prisma.organization.create({ data: { name: `${label} ${RUN}` } });
  const outlet = await prisma.outlet.create({ data: { organizationId: o.id, code: `${label}${RUN}`.slice(0, 20).toUpperCase(), name: `${label} outlet` } });
  const person = async (role: string, outletId: string | null) => {
    const u = await prisma.user.create({ data: { organizationId: o.id, email: `${label.toLowerCase()}${RUN}${++n}@example.test`, name: `${role} ${n}`, passwordHash: "x" } });
    await prisma.membership.create({ data: { organizationId: o.id, userId: u.id, outletId, role } });
    return u.id;
  };
  const ids = { owner: await person("OWNER", null), admin: await person("ADMIN", null), manager: await person("MANAGER", outlet.id), cashier: await person("CASHIER", outlet.id) };
  const ctx = async (k: keyof typeof ids) => buildAccessContext(prisma, ids[k]);
  return { orgId: o.id, outletId: outlet.id, ids, ctx };
}

afterAll(async () => { await prisma.$disconnect(); });

describe("R1-R3. the Owner changes what a role may do", () => {
  it("R1 adds and removes permissions for every cashier, applied at their next request", async () => {
    const a = await org("Rpa");
    const b = await org("Rpb");
    let cashier = await a.ctx("cashier");
    expect(cashier.roleOverrides).toBeUndefined();
    expect(can(cashier, "order.discount", a.outletId)).toBe(true);
    expect(can(cashier, "reports.view", a.outletId)).toBe(false);

    const owner = await a.ctx("owner");
    const wanted = [...ROLE_PERMISSIONS.CASHIER.filter((p) => p !== "order.discount"), "reports.view"];
    const r = await setRolePermissions(owner, "CASHIER", { permissions: wanted as never });
    expect(r).toMatchObject({ role: "CASHIER", added: ["reports.view"], removed: ["order.discount"], isDefault: false });
    expect(await prisma.rolePermissionOverride.findMany({ where: { organizationId: a.orgId }, select: { role: true, permission: true, granted: true }, orderBy: { permission: "asc" } }))
      .toEqual([{ role: "CASHIER", permission: "order.discount", granted: false }, { role: "CASHIER", permission: "reports.view", granted: true }]);

    cashier = await a.ctx("cashier");
    expect(can(cashier, "order.discount", a.outletId)).toBe(false);
    expect(can(cashier, "reports.view", a.outletId)).toBe(true);
    // The staff screens' role matrix shows the organization's version of the role.
    const matrix = buildRoleMatrix(await a.ctx("owner"));
    expect(matrix.roles.find((x) => x.role === "CASHIER")!.permissions).toContain("reports.view");
    expect(matrix.roles.find((x) => x.role === "CASHIER")!.permissions).not.toContain("order.discount");
    // The Owner keeps everything; the manager is unchanged; the other restaurant is unchanged.
    expect(can(await a.ctx("owner"), "order.discount", a.outletId)).toBe(true);
    expect(can(await a.ctx("manager"), "order.discount", a.outletId)).toBe(true);
    expect(can(await b.ctx("cashier"), "order.discount", b.outletId)).toBe(true);
    expect(can(await b.ctx("cashier"), "reports.view", b.outletId)).toBe(false);

    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: a.orgId, entityType: "RolePermissions", entityId: "CASHIER" } });
    expect(JSON.parse(audit.after!)).toMatchObject({ added: ["reports.view"], removed: ["order.discount"] });

    const view = await rolePermissionsView(prisma, owner);
    expect(view.roles.find((x) => x.role === "CASHIER")).toMatchObject({ added: ["reports.view"], removed: ["order.discount"] });
    expect(view.roles.map((x) => x.role)).not.toContain("OWNER");

    // Reset: the default again, and no rows left.
    expect(await resetRolePermissions(owner, "CASHIER")).toMatchObject({ isDefault: true, added: ["order.discount"], removed: ["reports.view"] });
    expect(await prisma.rolePermissionOverride.count({ where: { organizationId: a.orgId } })).toBe(0);
    expect(can(await a.ctx("cashier"), "order.discount", a.outletId)).toBe(true);
  }, 60000);

  it("R2 only the Owner; never the Owner's role; never Owner-only permissions; no organization administration for outlet roles", async () => {
    const a = await org("Rpc");
    const owner = await a.ctx("owner");
    for (const k of ["admin", "manager", "cashier"] as const) {
      await expect(setRolePermissions(await a.ctx(k), "CASHIER", { permissions: [] })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(rolePermissionsView(prisma, await a.ctx(k))).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(setRolePermissions(owner, "OWNER", { permissions: [] })).rejects.toBeInstanceOf(ValidationError);
    await expect(setRolePermissions(owner, "SUPER_ADMIN", { permissions: [] })).rejects.toBeInstanceOf(ValidationError);
    await expect(setRolePermissions(owner, "ADMIN", { permissions: [...ROLE_PERMISSIONS.ADMIN, "customer.export"] as never })).rejects.toThrow(/Only the Owner/);
    await expect(setRolePermissions(owner, "MANAGER", { permissions: [...ROLE_PERMISSIONS.MANAGER, "settings.receipts"] as never })).rejects.toThrow(/organization-wide role/);
    await expect(setRolePermissions(owner, "MANAGER", { permissions: ["not.a.permission"] as never })).rejects.toThrow();
    // An organization-wide role may receive organization administration.
    if (!ROLE_PERMISSIONS.AREA_MANAGER.includes("settings.receipts")) {
      await setRolePermissions(owner, "AREA_MANAGER", { permissions: [...ROLE_PERMISSIONS.AREA_MANAGER, "settings.receipts"] as never });
    }
    // A role emptied by the Owner can do nothing (the Owner's choice; reset restores it).
    await setRolePermissions(owner, "CASHIER", { permissions: [] });
    expect(can(await a.ctx("cashier"), "order.create", a.outletId)).toBe(false);
    expect(await prisma.rolePermissionOverride.count({ where: { organizationId: a.orgId, role: "CASHIER" } })).toBe(ROLE_PERMISSIONS.CASHIER.length);
  }, 60000);
});

describe("R4. defence in depth", () => {
  it("R4 a stored row that adds an Owner-only permission or an unknown name grants nothing; Owner rows are ignored", async () => {
    const a = await org("Rpd");
    await prisma.rolePermissionOverride.createMany({ data: [
      { organizationId: a.orgId, role: "CASHIER", permission: "customer.export", granted: true },
      { organizationId: a.orgId, role: "CASHIER", permission: "made.up", granted: true },
      { organizationId: a.orgId, role: "OWNER", permission: "order.view", granted: false },
    ] });
    const cashier = await a.ctx("cashier");
    expect(can(cashier, "customer.export")).toBe(false);
    expect(can(await a.ctx("owner"), "order.view", a.outletId)).toBe(true);
    expect(rolePermissions("OWNER", { OWNER: { add: [], remove: ["order.view"] } }).has("order.view")).toBe(true);
    expect(rolePermissions("CASHIER", { CASHIER: { add: ["org.manage"], remove: [] } }).has("org.manage")).toBe(false);
  }, 30000);
});
