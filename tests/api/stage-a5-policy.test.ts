/**
 * Stage A5 security policy, over the real HTTP route handlers (direct API requests, not screens).
 *
 * - vendor.approve, recipe.approve and customer.export are the Owner's alone (no Admin, Area manager or Manager).
 * - The Manager keeps the day's operations: outlet price and availability, recipe drafts, supplier contacts and
 *   material links (one-outlet catalogue scope), staff scheduling, and one-customer lookup.
 * - The customer base cannot be enumerated by anyone but the Owner: no list, no partial / prefix search, no segments,
 *   no referral list, no customer or loyalty export.
 * - Supplier bank / IFSC / UPI are returned, in any response, only to the Owner.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { ROLE_PERMISSIONS, OWNER_ONLY, PERMISSIONS, type Permission } from "@/server/auth/rbac";
import type { Role } from "@/constants/enums";
import * as Customers from "@/app/api/customers/[[...path]]/route";
import * as Growth from "@/app/api/growth/[[...path]]/route";
import * as Search from "@/app/api/search/[[...path]]/route";
import * as Exports from "@/app/api/exports/[[...path]]/route";
import * as Reports from "@/app/api/reports/[[...path]]/route";
import * as Master from "@/app/api/master/[[...path]]/route";
import * as Menu from "@/app/api/menu/[[...path]]/route";
import * as Recipes from "@/app/api/recipes/[[...path]]/route";
import * as Staff from "@/app/api/staff/[[...path]]/route";
import { REPORTS } from "@/server/services/reports";
import { REPORT_NAV_PERMISSIONS } from "@/lib/nav";
import { hashToken } from "@/server/auth/session";
import { call, sessionFor } from "./routeSupport";

/** A fresh staff.manage step-up on a session (the Access dialog asks for the password; here it is granted directly). */
async function stepUp(token: string) {
  await prisma.session.updateMany({ where: { tokenHash: hashToken(token) }, data: { reauthScope: "staff.manage", reauthExpiresAt: new Date(Date.now() + 5 * 60_000) } });
}

const RUN = Date.now().toString(36);
const s: Record<string, string> = {};
let orgId: string, outlet: string, vendorId: string, menuItemId: string, recipeId: string, draftId: string, phone: string;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `A5 policy ${RUN}` } })).id;
  outlet = (await prisma.outlet.create({ data: { organizationId: orgId, code: `A5${RUN}`, name: "Cafe" } })).id; // one outlet: the Manager covers the catalogue
  for (const [k, role, at] of [["owner", "OWNER", null], ["admin", "ADMIN", null], ["area", "AREA_MANAGER", null], ["manager", "MANAGER", outlet], ["cashier", "CASHIER", outlet], ["kitchen", "KITCHEN", outlet]] as const) s[k] = await sessionFor(orgId, role, at);
  phone = `9${Date.now().toString().slice(-9)}`;
  for (const [i, name] of ["Asha Rao", "Asif Khan", "Bina Das"].entries()) await prisma.customer.create({ data: { organizationId: orgId, name: `${name} ${RUN}`, phone: i === 0 ? phone : `8${Date.now().toString().slice(-8)}${i}`, email: `g${i}-${RUN}@guest.test` } });
  vendorId = (await prisma.vendor.create({ data: { organizationId: orgId, name: `Grain ${RUN}`, phone: "9000000000", gstin: "29ABCDE1234F1ZW", bankAccount: "123456789012", bankIfsc: "HDFC0001234", upiId: "grain@okhdfc", status: "ACTIVE", active: true } })).id;
  menuItemId = (await prisma.menuItem.create({ data: { organizationId: orgId, name: `Fries ${RUN}`, price: 100, taxPct: 5, station: "KITCHEN" } })).id;
  const recipe = await prisma.recipe.create({ data: { organizationId: orgId, name: `Fries recipe ${RUN}`, outputType: "MENU_ITEM", menuItemId } });
  recipeId = recipe.id;
  draftId = (await prisma.recipeVersion.create({ data: { organizationId: orgId, recipeId, version: 1, status: "DRAFT", yieldQty: 1, servingSize: 1, overheadPct: 0 } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("the role matrix: Owner-only permissions (Stage A5)", () => {
  const RESTAURANT_ROLES: Role[] = ["OWNER", "ADMIN", "AREA_MANAGER", "MANAGER", "STORE", "KITCHEN", "CAPTAIN", "CASHIER", "ACCOUNTANT", "CUSTOMER"];
  it.each(["vendor.approve", "recipe.approve", "customer.export", "org.manage"] as Permission[])("%s is held by the Owner and no other restaurant role", (p) => {
    expect(OWNER_ONLY).toContain(p);
    expect(RESTAURANT_ROLES.filter((r) => ROLE_PERMISSIONS[r].includes(p))).toEqual(["OWNER"]);
  });

  it("Admin and Area manager lose only the Owner-only permissions; other grants are unchanged", () => {
    expect(PERMISSIONS.filter((p) => !ROLE_PERMISSIONS.ADMIN.includes(p)).sort()).toEqual([...OWNER_ONLY].sort());
    // V6 increment 8: receipt templates (customer documents) are the Owner's and Admin's, not an area manager's.
    // Owner Dashboard Slice 1A (S-2): dashboard.owner is an explicit grant (rbac.EXPLICIT_GRANT_ONLY): Admin is granted it
    // by name, an area manager is not.
    expect(PERMISSIONS.filter((p) => !ROLE_PERMISSIONS.AREA_MANAGER.includes(p)).sort()).toEqual([...OWNER_ONLY, "role.manage", "settings.receipts", "dashboard.owner"].sort());
  });

  it("the Manager keeps the day's operations and never holds staff administration or the organization menu", () => {
    for (const p of ["staff.schedule", "menu.price_override", "menu.availability", "recipe.manage", "vendor.manage", "master.manage", "customer.view", "order.create", "payment.take", "kot.update", "inventory.adjust", "reservation.manage", "task.manage"] as Permission[]) expect(ROLE_PERMISSIONS.MANAGER, p).toContain(p);
    for (const p of ["staff.manage", "role.manage", "menu.manage", "outlet.structure", "vendor.approve", "recipe.approve", "customer.export", "org.manage"] as Permission[]) expect(ROLE_PERMISSIONS.MANAGER, p).not.toContain(p);
  });
});

describe("customers: one-guest lookup for staff, the customer base only for the Owner", () => {
  it("the Owner lists and searches the customer base", async () => {
    const list = await call(Customers, "GET", "", { session: s.owner });
    expect(list.status).toBe(200);
    expect(list.json.data.length).toBe(3);
    expect((await call(Customers, "GET", `?search=${encodeURIComponent("asi")}`, { session: s.owner })).json.data.map((c: { name: string }) => c.name)).toEqual([`Asif Khan ${RUN}`]);
  });

  it.each(["admin", "area", "manager", "cashier"])("%s cannot list, page or search the customer base", async (who) => {
    for (const q of ["", "?search=as", "?search=%25", "?take=200", "?cursor=x"]) {
      const r = await call(Customers, "GET", q, { session: s[who] });
      expect(r.status, `${who} GET /api/customers${q}`).toBe(403);
    }
  });

  it("staff with customer.view find one guest by the full phone number, and nothing by a partial one", async () => {
    for (const who of ["manager", "cashier", "admin"]) {
      const hit = await call(Customers, "GET", `?phone=${phone}`, { session: s[who] });
      expect(hit.status).toBe(200);
      expect(hit.json.data).toHaveLength(1);
      expect(hit.json.data[0].name).toBe(`Asha Rao ${RUN}`);
      expect(hit.json).not.toHaveProperty("data.nextCursor");
      expect((await call(Customers, "GET", "?phone=9999999999", { session: s[who] })).json.data).toEqual([]); // unknown: empty, not a list
      for (const partial of [phone.slice(0, 5), "", "%", "9*", "_________"]) {
        expect((await call(Customers, "GET", `?phone=${encodeURIComponent(partial)}`, { session: s[who] })).status, `${who} phone=${partial}`).toBe(422);
      }
      expect((await call(Customers, "GET", `?phone=${phone}&search=a`, { session: s[who] })).status).toBe(422); // a lookup cannot carry a search or a page
      expect((await call(Customers, "GET", `?phone=${phone}&cursor=x`, { session: s[who] })).status).toBe(422);
    }
    expect((await call(Customers, "GET", `?phone=${phone}`, { session: s.kitchen })).status).toBe(403); // no customer.view at all
  });

  it("no alternate route enumerates guests for a non-Owner: segments, referrals, search, reports, exports", async () => {
    for (const who of ["admin", "area", "manager", "cashier"]) {
      expect((await call(Customers, "GET", "segments", { session: s[who] })).status, `${who} segments`).toBe(403);
      expect((await call(Growth, "GET", "referrals", { session: s[who] })).status, `${who} referrals`).toBe(403);
      const byName = await call(Search, "GET", "?q=asha", { session: s[who] });
      expect(byName.json.data.groups.find((g: { type: string }) => g.type === "customer"), `${who} search by name`).toBeUndefined();
      const byPrefix = await call(Search, "GET", `?q=${phone.slice(0, 6)}`, { session: s[who] });
      expect(byPrefix.json.data.groups.find((g: { type: string }) => g.type === "customer"), `${who} search by prefix`).toBeUndefined();
      for (const report of ["CUSTOMERS", "LOYALTY"]) {
        expect((await call(Reports, "GET", `${report}?outletId=${outlet}`, { session: s[who] })).status, `${who} report ${report}`).toBe(403);
        expect((await call(Exports, "POST", "", { session: s[who], body: { report, filters: {}, mode: "inline" } })).status, `${who} export ${report}`).toBe(403);
      }
      expect((await call(Reports, "GET", "", { session: s[who] })).json.data.map((r: { id: string }) => r.id)).not.toEqual(expect.arrayContaining(["CUSTOMERS"]));
    }
    // ...while the Owner has each of them.
    expect((await call(Customers, "GET", "segments", { session: s.owner })).status).toBe(200);
    expect((await call(Growth, "GET", "referrals", { session: s.owner })).status).toBe(200);
    expect((await call(Search, "GET", "?q=asha", { session: s.owner })).json.data.groups.find((g: { type: string }) => g.type === "customer").items.length).toBeGreaterThan(0);
    expect((await call(Exports, "POST", "", { session: s.owner, body: { report: "CUSTOMERS", filters: {}, mode: "inline" } })).status).toBe(200);
  });

  it("the full phone number in search is an individual lookup for staff", async () => {
    const r = await call(Search, "GET", `?q=${phone}`, { session: s.manager });
    expect(r.json.data.groups.find((g: { type: string }) => g.type === "customer").items.map((i: { title: string }) => i.title)).toEqual([`Asha Rao ${RUN}`]);
  });
});

describe("suppliers: payment details are the Owner's", () => {
  it("only the Owner receives bank, IFSC and UPI; every other reader gets 'on file' and a restriction flag", async () => {
    const owner = await call(Master, "GET", `vendors/${vendorId}`, { session: s.owner });
    expect(owner.json.data).toMatchObject({ bankAccount: "123456789012", bankIfsc: "HDFC0001234", upiId: "grain@okhdfc", paymentDetailsRestricted: false });
    for (const who of ["admin", "area", "manager"]) {
      const r = await call(Master, "GET", `vendors/${vendorId}`, { session: s[who] });
      expect(r.json.data, who).toMatchObject({ bankAccount: "••••", bankIfsc: "••••", upiId: "••••", paymentDetailsRestricted: true });
      const raw = JSON.stringify((await call(Master, "GET", "vendors", { session: s[who] })).json);
      for (const secret of ["123456789012", "9012", "HDFC0001234", "grain@okhdfc"]) expect(raw, `${who} list leaks ${secret}`).not.toContain(secret);
    }
  });

  it("the Manager edits contacts (the response stays masked) but cannot change payment details, activate or lift a blacklist", async () => {
    const edit = await call(Master, "PATCH", `vendors/${vendorId}`, { session: s.manager, body: { phone: "9111111111", bankAccount: "••••", bankIfsc: "••••", upiId: "••••" } });
    expect(edit.status).toBe(200);
    expect(edit.json.data).toMatchObject({ phone: "9111111111", bankAccount: "••••", paymentDetailsRestricted: true });
    expect(JSON.stringify(edit.json)).not.toContain("123456789012");
    for (const body of [{ bankAccount: "999988887777" }, { bankIfsc: "ICIC0001111" }, { upiId: "new@okaxis" }, { gstin: "27AAPFU0939F1ZV" }]) {
      expect((await call(Master, "PATCH", `vendors/${vendorId}`, { session: s.manager, body })).status, JSON.stringify(body)).toBe(403);
      expect((await call(Master, "PATCH", `vendors/${vendorId}`, { session: s.admin, body })).status, `admin ${JSON.stringify(body)}`).toBe(403);
    }
    expect((await call(Master, "POST", "vendors", { session: s.manager, body: { name: `With bank ${RUN}`, bankAccount: "123123123123" } })).status).toBe(403);
    const created = await call(Master, "POST", "vendors", { session: s.manager, body: { name: `New supplier ${RUN}`, phone: "9222222222" } });
    expect(created.status).toBe(200); // ordinary supplier creation stays with the Manager (one-outlet catalogue)
    const blocked = await call(Master, "POST", `vendors/${vendorId}/status`, { session: s.manager, body: { status: "BLACKLISTED", reason: "Short weight" } });
    expect(blocked.status).toBe(200);
    expect(blocked.json.data.bankAccount).toBe("••••");
    for (const who of ["manager", "admin", "area"]) expect((await call(Master, "POST", `vendors/${vendorId}/status`, { session: s[who], body: { status: "PENDING", reason: "Re-check" } })).status, who).toBe(403);
    expect((await call(Master, "POST", `vendors/${vendorId}/status`, { session: s.owner, body: { status: "PENDING", reason: "Re-check" } })).status).toBe(200);
    for (const who of ["manager", "admin", "area"]) expect((await call(Master, "POST", `vendors/${vendorId}/status`, { session: s[who], body: { status: "ACTIVE" } })).status, who).toBe(403);
    expect((await call(Master, "POST", `vendors/${vendorId}/status`, { session: s.owner, body: { status: "ACTIVE" } })).status).toBe(200);
    expect((await call(Master, "PATCH", `vendors/${vendorId}`, { session: s.owner, body: { upiId: "grain2@okhdfc" } })).status).toBe(200);
  });
});

describe("menu: outlet price and availability for the Manager, the organization menu not", () => {
  it("the Manager sets the outlet price and sold-out; base price and tax are refused", async () => {
    expect((await call(Menu, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: s.manager, body: { price: 120 } })).status).toBe(200);
    expect((await call(Menu, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: s.manager, body: { soldOut: true } })).status).toBe(200);
    expect((await call(Menu, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: s.manager, body: { price: 125, soldOut: false } })).status).toBe(200);
    expect((await call(Menu, "PATCH", `items/${menuItemId}`, { session: s.manager, body: { price: 1 } })).status).toBe(403);
    expect((await call(Menu, "PATCH", `items/${menuItemId}`, { session: s.manager, body: { taxPct: 0 } })).status).toBe(403);
    expect((await call(Menu, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: s.cashier, body: { soldOut: true } })).status).toBe(403);
    expect((await call(Menu, "PATCH", `items/${menuItemId}`, { session: s.owner, body: { price: 110 } })).status).toBe(200);
  });

  it("a change of both price and availability needs both permissions", async () => {
    const manager = ROLE_PERMISSIONS.MANAGER;
    try {
      ROLE_PERMISSIONS.MANAGER = manager.filter((p) => p !== "menu.availability"); // a role holding only the price override
      expect((await call(Menu, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: s.manager, body: { price: 130 } })).status).toBe(200);
      expect((await call(Menu, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: s.manager, body: { price: 130, soldOut: true } })).status).toBe(403);
      ROLE_PERMISSIONS.MANAGER = manager.filter((p) => p !== "menu.price_override"); // ...and only availability
      expect((await call(Menu, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: s.manager, body: { soldOut: false } })).status).toBe(200);
      expect((await call(Menu, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: s.manager, body: { price: 140, soldOut: true } })).status).toBe(403);
    } finally {
      ROLE_PERMISSIONS.MANAGER = manager;
    }
  });
});

describe("recipes: drafts for the Manager, approval for the Owner", () => {
  it("the Manager edits and discards drafts; only the Owner approves, retires or switches stocked", async () => {
    expect((await call(Recipes, "PATCH", `versions/${draftId}`, { session: s.manager, body: { estimated: false } })).status).toBe(200);
    for (const who of ["manager", "admin", "area", "kitchen"]) {
      expect((await call(Recipes, "POST", `versions/${draftId}/approve`, { session: s[who] })).status, `${who} approve`).toBe(403);
      expect((await call(Recipes, "POST", `${recipeId}/stocked`, { session: s[who], body: { stocked: true } })).status, `${who} stocked`).toBe(403);
    }
    expect((await call(Recipes, "POST", `versions/${draftId}/archive`, { session: s.manager })).status).toBe(200); // discarding a draft is draft work
    const v2 = await call(Recipes, "POST", `${recipeId}/versions`, { session: s.manager, body: {} });
    expect(v2.status).toBe(200); // ...and the Manager starts the next draft
    expect((await call(Recipes, "POST", `versions/${v2.json.data.id}/approve`, { session: s.manager })).status).toBe(403);
  });
});

describe("navigation: the Reports entry follows the reports themselves", () => {
  it("REPORT_NAV_PERMISSIONS is exactly the set of permissions the report center uses", () => {
    expect([...new Set(Object.values(REPORTS).map((r) => r.permission))].sort()).toEqual([...REPORT_NAV_PERMISSIONS].sort());
  });
});

describe("staff administration: the role matrix and assignment issues (Stage A5)", () => {
  type MatrixRole = { role: string; scopes: string[]; grantableAt: { organization: boolean; outletIds: string[] }; grantable: boolean };
  const byRole = (m: { roles: MatrixRole[] }, r: string) => m.roles.find((x) => x.role === r)!;

  it("the Manager reaches neither; the matrix tells each actor exactly where they may grant", async () => {
    expect((await call(Staff, "GET", "roles", { session: s.manager })).status).toBe(403);
    expect((await call(Staff, "GET", "assignment-issues", { session: s.manager })).status).toBe(403);
    const admin = (await call(Staff, "GET", "roles", { session: s.admin })).json.data;
    expect(byRole(admin, "OWNER")).toMatchObject({ scopes: ["organization"], grantable: false });
    expect(byRole(admin, "CASHIER")).toMatchObject({ scopes: ["outlet"], grantableAt: { organization: false, outletIds: [outlet] } });
    const owner = (await call(Staff, "GET", "roles", { session: s.owner })).json.data;
    expect(byRole(owner, "OWNER")).toMatchObject({ grantableAt: { organization: true, outletIds: [] } });
    expect(byRole(owner, "AREA_MANAGER")).toMatchObject({ scopes: ["organization", "outlet"], grantableAt: { organization: true, outletIds: [outlet] } });
    expect(owner.permissionInfo.find((p: { permission: string }) => p.permission === "vendor.approve")).toMatchObject({ ownerOnly: true, sensitive: true, condition: "Owner only" });
  });

  it("lists assignments that grant nothing, with the fixes the actor may make, and the fix works through the normal routes", async () => {
    const u = await prisma.user.create({ data: { organizationId: orgId, email: `broken-${RUN}@a5.test`, name: "Broken", passwordHash: "x" } });
    const bad = await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId: null, role: "CASHIER" } }); // an outlet role with no outlet
    const u2 = await prisma.user.create({ data: { organizationId: orgId, email: `broken2-${RUN}@a5.test`, name: "Broken Admin", passwordHash: "x" } });
    const bad2 = await prisma.membership.create({ data: { organizationId: orgId, userId: u2.id, outletId: outlet, role: "ADMIN" } }); // an Admin limited to an outlet
    // A broken assignment in another organization never shows.
    const other = await prisma.organization.create({ data: { name: `A5 other ${RUN}` } });
    const ou = await prisma.user.create({ data: { organizationId: other.id, email: `other-${RUN}@a5.test`, name: "Other", passwordHash: "x" } });
    await prisma.membership.create({ data: { organizationId: other.id, userId: ou.id, outletId: null, role: "MANAGER" } });

    const issues = (await call(Staff, "GET", "assignment-issues", { session: s.owner })).json.data as Array<{ membershipId: string; problem: string; message: string; remedies: { chooseOutletIds: string[]; makeOrganizationWide: boolean } }>;
    expect(issues.map((i) => i.membershipId).sort()).toEqual([bad.id, bad2.id].sort());
    expect(issues.find((i) => i.membershipId === bad.id)).toMatchObject({ problem: "OUTLET_ROLE_WITHOUT_OUTLET", remedies: { chooseOutletIds: [outlet], makeOrganizationWide: false } });
    expect(issues.find((i) => i.membershipId === bad2.id)).toMatchObject({ problem: "ORG_ROLE_AT_OUTLET", remedies: { chooseOutletIds: [], makeOrganizationWide: true } });
    expect(JSON.stringify(issues)).not.toContain(`other-${RUN}`);

    // "Choose outlet": give the role at the outlet, then remove the broken one (both step-up, both server-checked).
    await stepUp(s.owner);
    expect((await call(Staff, "POST", "memberships", { session: s.owner, body: { userId: u.id, role: "CASHIER", outletId: outlet } })).status).toBe(200);
    expect((await call(Staff, "DELETE", `memberships/${bad.id}`, { session: s.owner })).status).toBe(200);
    // "Make organization-wide" for the Admin.
    expect((await call(Staff, "POST", "memberships", { session: s.owner, body: { userId: u2.id, role: "ADMIN" } })).status).toBe(200);
    expect((await call(Staff, "DELETE", `memberships/${bad2.id}`, { session: s.owner })).status).toBe(200);
    expect((await call(Staff, "GET", "assignment-issues", { session: s.owner })).json.data).toEqual([]);
    // The server still refuses an invalid shape whatever a screen offers.
    expect((await call(Staff, "POST", "memberships", { session: s.owner, body: { userId: u.id, role: "MANAGER" } })).status).toBe(422);
  });
});
