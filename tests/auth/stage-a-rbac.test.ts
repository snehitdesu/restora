/**
 * Stage A — RBAC correctness and authorization consistency (security remediation, 2026-11-03).
 *
 * Real services, real AccessContexts built by buildAccessContext (the same path every request takes).
 *  - A-D1  an outlet role cannot be assigned organization-wide.
 *  - A-D2  Owner / Admin cannot be limited to one outlet; a legacy outlet-scoped Admin gains no org-admin power and
 *          cannot grant an organization-wide role.
 *  - Catalogue scope: an outlet Manager manages materials, units, suppliers and recipes when assigned to every active
 *    outlet of the organization, never through an organization-wide role; a manager of one outlet among several cannot.
 *  - D1  the Manager drafts recipes; only the Owner approves (audited with both identities).
 *  - D2  staff accounts and roles are the Owner's; the Manager keeps shifts, attendance and leave.
 *  - D3  supplier activation and payment details (bank, IFSC, UPI, GSTIN) are Owner-level; ordinary edits are not.
 *  - D4  bulk customer data (CUSTOMERS, LOYALTY reports and exports) needs customer.export (Owner).
 *  - Menu: outlet price override and availability are outlet rights; base price, tax and outlet structure are not.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { buildAccessContext } from "@/server/auth/context";
import { can } from "@/server/auth/rbac";
import { ForbiddenError, ValidationError, type AccessContext } from "@/server/db/scope";
import { createStaff, assignMembership, issuePasswordLink, listStaff, createShift } from "@/server/services/staff";
import { createUnit, createMaterialCategory, createMaterial, createVendor, updateVendor, setVendorStatus, linkVendorMaterial, updateOutlet } from "@/server/services/masterData";
import { createRecipe, createRecipeVersion, updateRecipeVersion, approveRecipeVersion, archiveRecipeVersion } from "@/server/services/recipe";
import { updateMenuItem, setOutletMenuItem } from "@/server/services/menu";
import { createExpenseCategory } from "@/server/services/finance";
import { requestExport } from "@/server/services/exportJobs";
import { getReport } from "@/server/services/reports";
import { findCustomer } from "@/server/services/crm";

const RUN = Date.now().toString(36);
let n = 0;
const uniq = (p: string) => `${p}-${RUN}-${++n}`;

async function org(name: string, outletCodes: string[]) {
  const o = await prisma.organization.create({ data: { name: `${name} ${RUN}` } });
  const outlets: string[] = [];
  for (const code of outletCodes) outlets.push((await prisma.outlet.create({ data: { organizationId: o.id, code: `${code}${RUN}`, name: code } })).id);
  return { id: o.id, outlets };
}
async function user(orgId: string, memberships: Array<{ role: string; outletId: string | null }>) {
  const u = await prisma.user.create({ data: { organizationId: orgId, email: `${uniq("u")}@stage-a.test`, name: uniq("User"), passwordHash: "x" } });
  for (const m of memberships) await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId: m.outletId, role: m.role } });
  return u.id;
}
/** The context a request would carry right now (memberships and outlets re-read). */
const ctxOf = (userId: string): Promise<AccessContext> => buildAccessContext(prisma, userId);
const forbidden = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(ForbiddenError);
const invalid = (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(ValidationError);

// Coders' Cafe shape: one outlet, one Owner, one Manager (+ a Cashier for contrast).
let cafe: { id: string; outlets: string[] }, owner: string, mgr: string, cashier: string;
// Two outlets: a Manager of B1 only, and one assigned to both.
let multi: { id: string; outlets: string[] }, mgrB1: string, mgrBoth: string;
let kg: string, menuItemId: string;

beforeAll(async () => {
  cafe = await org("Stage A cafe", ["SA"]);
  owner = await user(cafe.id, [{ role: "OWNER", outletId: null }]);
  mgr = await user(cafe.id, [{ role: "MANAGER", outletId: cafe.outlets[0] }]);
  cashier = await user(cafe.id, [{ role: "CASHIER", outletId: cafe.outlets[0] }]);
  multi = await org("Stage A multi", ["SB1", "SB2"]);
  await user(multi.id, [{ role: "OWNER", outletId: null }]);
  mgrB1 = await user(multi.id, [{ role: "MANAGER", outletId: multi.outlets[0] }]);
  mgrBoth = await user(multi.id, [{ role: "MANAGER", outletId: multi.outlets[0] }, { role: "MANAGER", outletId: multi.outlets[1] }]);
  kg = (await prisma.unit.create({ data: { organizationId: cafe.id, code: uniq("kg").slice(0, 12), name: "kg", kind: "WEIGHT" } })).id;
  menuItemId = (await prisma.menuItem.create({ data: { organizationId: cafe.id, name: uniq("Nachos"), price: 199, taxPct: 5, station: "KITCHEN" } })).id;
});

afterAll(async () => { await prisma.$disconnect(); });

describe("A-D1 / A-D2: role assignments must have a valid shape", () => {
  it("an outlet role cannot be created organization-wide", async () => {
    await invalid(createStaff(await ctxOf(owner), { email: `${uniq("m")}@stage-a.test`, name: "Org-wide manager", role: "MANAGER" }));
  });

  it("an outlet role cannot be assigned organization-wide to an existing user", async () => {
    await invalid(assignMembership(await ctxOf(owner), { userId: cashier, role: "CASHIER" }));
  });

  it("Owner and Admin cannot be limited to one outlet", async () => {
    await invalid(createStaff(await ctxOf(owner), { email: `${uniq("a")}@stage-a.test`, name: "Outlet admin", role: "ADMIN", outletId: cafe.outlets[0] }));
    await invalid(createStaff(await ctxOf(owner), { email: `${uniq("o")}@stage-a.test`, name: "Outlet owner", role: "OWNER", outletId: cafe.outlets[0] }));
  });

  it("a legacy outlet-scoped Admin holds no org-admin permission and cannot grant an organization-wide role", async () => {
    const legacy = await user(cafe.id, [{ role: "ADMIN", outletId: cafe.outlets[0] }]); // written directly: the API no longer allows it
    const ctx = await ctxOf(legacy);
    expect(can(ctx, "role.manage")).toBe(false);
    expect(can(ctx, "integration.manage")).toBe(false);
    await forbidden(createStaff(ctx, { email: `${uniq("am")}@stage-a.test`, name: "Escalated", role: "AREA_MANAGER" }));
  });
});

describe("catalogue scope: an outlet Manager runs materials, units, suppliers and recipes", () => {
  it("in a one-outlet organization the Manager creates units, categories, materials, suppliers and links", async () => {
    const ctx = await ctxOf(mgr);
    expect(ctx.isOrgWide).toBe(false); // never made organization-wide to get here
    const unit = await createUnit(ctx, { code: uniq("pc").slice(0, 12), name: "piece", kind: "COUNT" });
    const cat = await createMaterialCategory(ctx, { name: uniq("Dairy") });
    const mat = await createMaterial(ctx, { sku: uniq("SKU"), name: uniq("Cheese"), baseUnitId: unit.id, categoryId: cat.id });
    const v = await createVendor(ctx, { name: uniq("Fresh Farms"), phone: "9000000001" });
    expect(v.status).toBe("PENDING"); // the Owner still activates it
    await updateVendor(ctx, v.id, { phone: "9000000002", address: "Amaravati" });
    await linkVendorMaterial(ctx, { vendorId: v.id, materialId: mat.id, lastRate: 120 });
    const audit = await prisma.auditLog.count({ where: { organizationId: cafe.id, actorId: mgr, entityType: { in: ["Unit", "Material", "Vendor"] } } });
    expect(audit).toBeGreaterThanOrEqual(3);
  });

  it("a manager of one outlet among several cannot change the shared catalogue; a manager of every outlet can", async () => {
    const unitB = (await prisma.unit.create({ data: { organizationId: multi.id, code: uniq("g").slice(0, 12), name: "g", kind: "WEIGHT" } })).id;
    await forbidden(createMaterial(await ctxOf(mgrB1), { sku: uniq("B1"), name: uniq("Flour"), baseUnitId: unitB }));
    await expect(createMaterial(await ctxOf(mgrBoth), { sku: uniq("B12"), name: uniq("Sugar"), baseUnitId: unitB })).resolves.toMatchObject({ organizationId: multi.id });
  });

  it("adding a second outlet takes the right away on the next request; assigning the Manager there gives it back", async () => {
    const solo = await org("Stage A grow", ["SG1"]);
    const m = await user(solo.id, [{ role: "MANAGER", outletId: solo.outlets[0] }]);
    await expect(createUnit(await ctxOf(m), { code: uniq("u1").slice(0, 12), name: "u1", kind: "COUNT" })).resolves.toBeTruthy();
    const second = (await prisma.outlet.create({ data: { organizationId: solo.id, code: `SG2${RUN}`, name: "SG2" } })).id;
    await forbidden(createUnit(await ctxOf(m), { code: uniq("u2").slice(0, 12), name: "u2", kind: "COUNT" }));
    await prisma.membership.create({ data: { organizationId: solo.id, userId: m, outletId: second, role: "MANAGER" } });
    await expect(createUnit(await ctxOf(m), { code: uniq("u3").slice(0, 12), name: "u3", kind: "COUNT" })).resolves.toBeTruthy();
  });

  it("a cashier still cannot touch the catalogue", async () => {
    await forbidden(createUnit(await ctxOf(cashier), { code: uniq("x").slice(0, 12), name: "x", kind: "COUNT" }));
  });
});

describe("D1: the Manager drafts recipes; only the Owner approves production versions", () => {
  it("Manager creates and edits drafts, cannot approve or archive a production version; Owner approves, audited with both people", async () => {
    const mctx = await ctxOf(mgr);
    const mat = await createMaterial(mctx, { sku: uniq("RSKU"), name: uniq("Corn chips"), baseUnitId: kg });
    const { recipe, version: v1 } = await createRecipe(mctx, { name: uniq("Nachos recipe"), outputType: "MENU_ITEM", menuItemId, lines: [{ componentType: "MATERIAL", materialId: mat.id, qty: 0.2, unitId: kg }] });
    expect(v1.status).toBe("DRAFT");
    await updateRecipeVersion(mctx, v1.id, { notes: "Drafted by the manager" });
    await forbidden(approveRecipeVersion(mctx, v1.id));

    await approveRecipeVersion(await ctxOf(owner), v1.id);
    const approval = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "RecipeVersion", entityId: v1.id, action: "APPROVE" } });
    expect(approval.actorId).toBe(owner);
    expect(JSON.parse(approval.after ?? "{}")).toMatchObject({ status: "APPROVED", requestedById: mgr });

    await forbidden(archiveRecipeVersion(mctx, v1.id)); // taking a production version out is the Owner's call
    const v2 = await createRecipeVersion(mctx, recipe.id, {});
    await expect(archiveRecipeVersion(mctx, v2.id)).resolves.toMatchObject({ status: "ARCHIVED" }); // discarding a draft is not
  });
});

describe("D3: supplier activation and payment details are Owner-level", () => {
  it("Manager cannot activate a supplier or set bank, IFSC, UPI or GSTIN; ordinary edits work; the Owner can, audited", async () => {
    const mctx = await ctxOf(mgr);
    const octx = await ctxOf(owner);
    await forbidden(createVendor(mctx, { name: uniq("Payee"), bankAccount: "123456789012" }));
    const v = await createVendor(mctx, { name: uniq("Dairy Co"), phone: "9000000003" });
    await forbidden(setVendorStatus(mctx, v.id, { status: "ACTIVE" }));
    await forbidden(updateVendor(mctx, v.id, { bankAccount: "123456789012" }));
    await forbidden(updateVendor(mctx, v.id, { bankIfsc: "HDFC0001234" }));
    await forbidden(updateVendor(mctx, v.id, { upiId: "dairy@okhdfc" }));
    await forbidden(updateVendor(mctx, v.id, { gstin: "36ABCDE1234F1Z1" }));
    await expect(updateVendor(mctx, v.id, { email: "orders@dairy.test" })).resolves.toMatchObject({ email: "orders@dairy.test" });

    await updateVendor(octx, v.id, { bankAccount: "123456789012", bankIfsc: "HDFC0001234" });
    await expect(setVendorStatus(octx, v.id, { status: "ACTIVE" })).resolves.toMatchObject({ status: "ACTIVE" });
    const bank = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "Vendor", entityId: v.id, actorId: owner, action: "UPDATE" }, orderBy: { createdAt: "desc" } });
    expect(bank.after).toContain("••••9012");
    expect(bank.after).not.toContain("123456789012");
  });
});

describe("D2: staff accounts are the Owner's; the Manager runs shifts", () => {
  it("Manager cannot create staff or issue password links; can list staff and create shifts; Owner creates staff", async () => {
    const mctx = await ctxOf(mgr);
    await forbidden(createStaff(mctx, { email: `${uniq("c")}@stage-a.test`, name: "New cashier", role: "CASHIER", outletId: cafe.outlets[0] }));
    await forbidden(issuePasswordLink(mctx, cashier));
    await expect(listStaff(prisma, mctx, { outletId: cafe.outlets[0] })).resolves.toBeTruthy();
    await expect(createShift(mctx, { outletId: cafe.outlets[0], name: uniq("Evening"), startTime: "17:00", endTime: "23:00" })).resolves.toBeTruthy();
    await expect(createStaff(await ctxOf(owner), { email: `${uniq("c2")}@stage-a.test`, name: "Cashier two", role: "CASHIER", outletId: cafe.outlets[0] })).resolves.toMatchObject({ setup: expect.anything() });
  });
});

describe("D4: bulk customer data needs customer.export", () => {
  it("Manager cannot export or view the customer or loyalty lists; can still look a customer up; Owner can", async () => {
    const mctx = await ctxOf(mgr);
    await forbidden(requestExport(mctx, "CUSTOMERS", { outletId: cafe.outlets[0] }));
    await forbidden(getReport(prisma, mctx, "CUSTOMERS", { outletId: cafe.outlets[0] }));
    await forbidden(getReport(prisma, mctx, "LOYALTY", { outletId: cafe.outlets[0] }));
    await expect(findCustomer(prisma, mctx, { phone: "9999999999" })).resolves.toEqual(expect.any(Array)); // one-customer look-up for service
    await expect(getReport(prisma, await ctxOf(owner), "CUSTOMERS", { outletId: cafe.outlets[0] })).resolves.toBeTruthy();
  });
});

describe("menu: outlet override and availability are outlet rights; base menu, tax and outlet structure are not", () => {
  it("Manager overrides the outlet price and sold-out, cannot change the base price; cashier cannot override", async () => {
    const mctx = await ctxOf(mgr);
    await forbidden(updateMenuItem(mctx, menuItemId, { price: 249 }));
    await expect(setOutletMenuItem(mctx, { outletId: cafe.outlets[0], menuItemId, price: 229 })).resolves.toBeTruthy();
    await expect(setOutletMenuItem(mctx, { outletId: cafe.outlets[0], menuItemId, soldOut: true })).resolves.toBeTruthy();
    await forbidden(setOutletMenuItem(await ctxOf(cashier), { outletId: cafe.outlets[0], menuItemId, price: 99 }));
  });

  it("Manager cannot change outlet GSTIN or expense categories", async () => {
    const mctx = await ctxOf(mgr);
    await forbidden(updateOutlet(mctx, cafe.outlets[0], { gstin: "36ABCDE1234F1Z1" }));
    await forbidden(createExpenseCategory(mctx, { name: uniq("Gas") }));
  });
});
