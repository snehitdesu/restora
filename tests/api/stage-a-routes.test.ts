/**
 * Stage A over the real HTTP route handlers (direct API requests, not screens): the same decisions as
 * tests/auth/stage-a-rbac.test.ts, proven at the API boundary a client actually calls.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { createSession } from "@/server/auth/session";
import { hashPassword } from "@/server/auth/password";
import { SESSION_COOKIE } from "@/constants/auth";
import { POST as reauthRoute } from "@/app/api/auth/reauth/route";
import * as staffRoutes from "@/app/api/staff/[[...path]]/route";
import * as masterRoutes from "@/app/api/master/[[...path]]/route";
import * as exportRoutes from "@/app/api/exports/[[...path]]/route";
import * as reportRoutes from "@/app/api/reports/[[...path]]/route";
import * as recipeRoutes from "@/app/api/recipes/[[...path]]/route";
import * as menuRoutes from "@/app/api/menu/[[...path]]/route";
import { call } from "./routeSupport";

const RUN = Date.now().toString(36);
const PW = "Stage-A-route-pass-1";
let n = 0;
const uniq = (p: string) => `${p}-${RUN}-${++n}`;
let orgId: string, outlet: string, owner: string, manager: string, cashier: string;
let vendorId: string, unitId: string, menuItemId: string, draftVersionId: string;

async function person(role: string, outletId: string | null) {
  const u = await prisma.user.create({ data: { organizationId: orgId, email: `${uniq(role.toLowerCase())}@stage-a-routes.test`, name: role, passwordHash: await hashPassword(PW) } });
  await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId, role } });
  return (await createSession(prisma, u.id)).token;
}
async function reauth(token: string, scope: string) {
  const req = new NextRequest("http://localhost/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: PW, scope }), headers: { host: "localhost", origin: "http://localhost", "x-forwarded-for": `10.79.${Math.floor(Math.random() * 250)}.9`, cookie: `${SESSION_COOKIE}=${token}` } });
  return (await reauthRoute(req)).status;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Stage A routes ${RUN}` } })).id;
  outlet = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SR${RUN}`, name: "Cafe" } })).id;
  owner = await person("OWNER", null);
  manager = await person("MANAGER", outlet);
  cashier = await person("CASHIER", outlet);
  unitId = (await prisma.unit.create({ data: { organizationId: orgId, code: uniq("kg").slice(0, 12), name: "kg", kind: "WEIGHT" } })).id;
  vendorId = (await prisma.vendor.create({ data: { organizationId: orgId, name: uniq("Vendor"), status: "PENDING", active: false } })).id;
  menuItemId = (await prisma.menuItem.create({ data: { organizationId: orgId, name: uniq("Fries"), price: 99, taxPct: 5, station: "KITCHEN" } })).id;
  const recipe = await prisma.recipe.create({ data: { organizationId: orgId, name: uniq("Fries recipe"), outputType: "MENU_ITEM", menuItemId } });
  draftVersionId = (await prisma.recipeVersion.create({ data: { organizationId: orgId, recipeId: recipe.id, version: 1, status: "DRAFT", yieldQty: 1, servingSize: 1, overheadPct: 0 } })).id;
});

afterAll(async () => { await prisma.$disconnect(); });

describe("staff administration over HTTP", () => {
  it("the Owner cannot create an organization-wide Manager (422); the Manager cannot create staff at all (403)", async () => {
    expect(await reauth(owner, "staff.manage")).toBe(200);
    const orgWide = await call(staffRoutes, "POST", "", { session: owner, body: { name: "Org-wide manager", email: `${uniq("ow")}@stage-a-routes.test`, role: "MANAGER" } });
    expect(orgWide.status).toBe(422);
    expect(await reauth(manager, "staff.manage")).toBe(200);
    const byManager = await call(staffRoutes, "POST", "", { session: manager, body: { name: "New cashier", email: `${uniq("nc")}@stage-a-routes.test`, role: "CASHIER", outletId: outlet } });
    expect(byManager.status).toBe(403);
  });
});

describe("catalogue and supplier rules over HTTP", () => {
  it("the Manager creates a material and edits ordinary supplier fields, but not payment details", async () => {
    const mat = await call(masterRoutes, "POST", "materials", { session: manager, body: { sku: uniq("SKU"), name: uniq("Potato"), baseUnitId: unitId } });
    expect(mat.status).toBe(200);
    expect((await call(masterRoutes, "PATCH", `vendors/${vendorId}`, { session: manager, body: { email: "sales@vendor.test" } })).status).toBe(200);
    expect((await call(masterRoutes, "PATCH", `vendors/${vendorId}`, { session: manager, body: { bankAccount: "123456789012" } })).status).toBe(403);
    expect((await call(masterRoutes, "POST", `vendors/${vendorId}/status`, { session: manager, body: { status: "ACTIVE" } })).status).toBe(403);
    expect((await call(masterRoutes, "PATCH", `vendors/${vendorId}`, { session: owner, body: { bankAccount: "123456789012" } })).status).toBe(200);
  });

  it("the Manager cannot approve a recipe version", async () => {
    expect((await call(recipeRoutes, "POST", `versions/${draftVersionId}/approve`, { session: manager })).status).toBe(403);
  });
});

describe("customer data over HTTP", () => {
  it("the Manager cannot download or view the customer list; the Owner can download it", async () => {
    expect((await call(exportRoutes, "POST", "", { session: manager, body: { report: "CUSTOMERS", filters: { outletId: outlet } } })).status).toBe(403);
    expect((await call(reportRoutes, "GET", `CUSTOMERS?outletId=${outlet}`, { session: manager })).status).toBe(403);
    expect((await call(exportRoutes, "POST", "", { session: owner, body: { report: "CUSTOMERS", filters: { outletId: outlet } } })).status).toBe(200);
  });
});

describe("menu over HTTP", () => {
  it("outlet price override: Manager yes, Cashier no; base price: Manager no", async () => {
    expect((await call(menuRoutes, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: manager, body: { price: 109 } })).status).toBe(200);
    expect((await call(menuRoutes, "POST", `outlets/${outlet}/items/${menuItemId}`, { session: cashier, body: { price: 59 } })).status).toBe(403);
    expect((await call(menuRoutes, "PATCH", `items/${menuItemId}`, { session: manager, body: { price: 129 } })).status).toBe(403);
  });
});
