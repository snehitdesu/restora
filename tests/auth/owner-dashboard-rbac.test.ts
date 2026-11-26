/**
 * Finding S-2: ADMIN (and AREA_MANAGER) are defined as "every permission except …", so any new permission used to
 * reach them silently. Permissions in EXPLICIT_GRANT_ONLY reach a role only when that role names them. These tests pin
 * who holds `dashboard.owner`, in the role table and through rbac.can() over real access contexts.
 */
import { describe, it, expect } from "vitest";
import { contextFromMemberships } from "@/server/auth/context";
import { can, EXPLICIT_GRANT_ONLY, OWNER_ONLY, PERMISSIONS, ROLE_PERMISSIONS, type Permission } from "@/server/auth/rbac";
import { ALL_PERMISSION_INFO } from "@/server/auth/permissionInfo";
import type { Role } from "@/constants/enums";

const user = { id: "u", organizationId: "org", isSuperAdmin: false };
const outlets = [{ id: "A", active: true }, { id: "B", active: true }];
const ctx = (role: string, outletId: string | null) => contextFromMemberships(user, [{ role, outletId }], outlets);

/** The reviewed holders of each explicit-grant permission. Changing this list is a deliberate RBAC decision. */
const REVIEWED_HOLDERS: Record<string, Role[]> = {
  "dashboard.owner": ["SUPER_ADMIN", "OWNER", "ADMIN"],
};

describe("S-2: explicit grants are never inherited", () => {
  it("every explicit-grant permission has a reviewed holder list, and the role table matches it exactly", () => {
    for (const p of EXPLICIT_GRANT_ONLY) {
      expect(REVIEWED_HOLDERS[p], p).toBeDefined();
      const holders = (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) => ROLE_PERMISSIONS[r].includes(p)).sort();
      expect(holders, p).toEqual([...REVIEWED_HOLDERS[p]].sort());
    }
  });

  it("ADMIN is still every permission except Owner-only and explicit-grant ones, plus its named grants (no other drift)", () => {
    const expected = PERMISSIONS.filter((p) => !OWNER_ONLY.includes(p) && (!EXPLICIT_GRANT_ONLY.includes(p) || REVIEWED_HOLDERS[p].includes("ADMIN")));
    expect([...ROLE_PERMISSIONS.ADMIN].sort()).toEqual([...expected].sort());
  });

  it("AREA_MANAGER lost nothing but never gains an explicit-grant permission", () => {
    for (const p of EXPLICIT_GRANT_ONLY) expect(ROLE_PERMISSIONS.AREA_MANAGER).not.toContain(p);
    for (const p of ["reports.view", "finance.view"] as Permission[]) expect(ROLE_PERMISSIONS.AREA_MANAGER).toContain(p);
  });

  it("no role holds a permission twice", () => {
    for (const [role, perms] of Object.entries(ROLE_PERMISSIONS)) expect(new Set(perms).size, role).toBe(perms.length);
  });

  it("dashboard.owner has a label for the role screens", () => {
    expect(ALL_PERMISSION_INFO.find((i) => i.permission === "dashboard.owner")?.label).toMatch(/Owner Dashboard/);
  });
});

describe("S-2: can(dashboard.owner) over real access contexts", () => {
  it.each([
    ["OWNER", null, "A", true],
    ["OWNER", null, undefined, true],
    ["ADMIN", null, "A", true],
    ["ADMIN", null, "B", true],
    ["AREA_MANAGER", null, "A", false],
    ["AREA_MANAGER", "A", "A", false],
    ["MANAGER", "A", "A", false],
    ["ACCOUNTANT", "A", "A", false],
    ["CASHIER", "A", "A", false],
    ["CAPTAIN", "A", "A", false],
    ["KITCHEN", "A", "A", false],
    ["STORE", "A", "A", false],
  ] as const)("%s (membership at %s) at outlet %s → %s", (role, membership, at, allowed) => {
    expect(can(ctx(role, membership), "dashboard.owner", at)).toBe(allowed);
  });

  it("an ADMIN membership limited to one outlet is an invalid shape and grants nothing", () => {
    expect(can(ctx("ADMIN", "A"), "dashboard.owner", "A")).toBe(false);
  });
});
