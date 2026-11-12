/**
 * Stage A6 — security acceptance over the real HTTP route handlers, with real records in isolated organizations.
 *
 *   A  : one outlet (like Coders' Cafe): Owner, Admin, Area manager, Manager, Store, Kitchen, Cashier, Accountant.
 *   M  : two outlets: a Manager of one outlet, a Manager of both, the Owner.
 *   F  : a foreign organization with its own material, supplier, recipe and menu item.
 *
 * Covers what the earlier suites did not: T4a (every catalogue write and import by the one-outlet Manager, audited),
 * T4b over HTTP with no stale session, T4c (supplier details in every response and export), T4d (variants, modifiers,
 * categories), T4e (outlet structure and expense categories for Manager and Accountant), T4f (every staff-account route
 * vs scheduling), T4g/T4h (assignment shape, escalation), T4i (IDOR with real foreign records), T4j (a role added
 * mid-session), the customer-privacy review (lookup rate limit, wildcards, feedback, foreign ids) and T5 (the role
 * matrix's grant hints equal what the assignment API accepts).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createSession, hashToken } from "@/server/auth/session";
import { buildAccessContext } from "@/server/auth/context";
import { REPORTS } from "@/server/services/reports";
import { createPurchaseOrder } from "@/server/services/procurement";
import * as Master from "@/app/api/master/[[...path]]/route";
import * as Menu from "@/app/api/menu/[[...path]]/route";
import * as Recipes from "@/app/api/recipes/[[...path]]/route";
import * as Setup from "@/app/api/setup/[[...path]]/route";
import * as Staff from "@/app/api/staff/[[...path]]/route";
import * as Pin from "@/app/api/auth/pin/[[...path]]/route";
import * as Finance from "@/app/api/finance/[[...path]]/route";
import * as Customers from "@/app/api/customers/[[...path]]/route";
import * as Growth from "@/app/api/growth/[[...path]]/route";
import * as Search from "@/app/api/search/[[...path]]/route";
import * as Procurement from "@/app/api/procurement/[[...path]]/route";
import * as Exports from "@/app/api/exports/[[...path]]/route";
import { call } from "./routeSupport";

const RUN = Date.now().toString(36);
let n = 0;
const uniq = (p: string) => `${p}${RUN}${++n}`;
type Person = { id: string; token: string };

async function person(org: string, memberships: Array<[string, string | null]>, label = memberships[0][0]): Promise<Person> {
  const u = await prisma.user.create({ data: { organizationId: org, email: `${uniq(label.toLowerCase())}@a6.test`, name: `${label} ${RUN}`, passwordHash: "x" } });
  for (const [role, outletId] of memberships) await prisma.membership.create({ data: { organizationId: org, userId: u.id, outletId, role } });
  return { id: u.id, token: (await createSession(prisma, u.id)).token };
}
/** A fresh step-up on the session (the screens ask for the password; here it is granted directly). */
const stepUp = (token: string, scope: string) => prisma.session.updateMany({ where: { tokenHash: hashToken(token) }, data: { reauthScope: scope, reauthExpiresAt: new Date(Date.now() + 5 * 60_000) } });
const ok = (r: { status: number; json: unknown }, what: string) => expect(r.status, `${what}: ${JSON.stringify(r.json).slice(0, 300)}`).toBe(200);
const refused = (r: { status: number; json: unknown }, what: string) => expect(r.status, `${what}: ${JSON.stringify(r.json).slice(0, 300)}`).toBe(403);

let A: string, A1: string, M: string, M1: string, M2: string, F: string, F1: string;
const a = {} as Record<"owner" | "admin" | "area" | "areaOutlet" | "manager" | "store" | "kitchen" | "cashier" | "accountant", Person>;
const m = {} as Record<"owner" | "mgr1" | "mgrBoth", Person>;
let fOwner: Person;
const foreign = {} as Record<"material" | "vendor" | "recipe" | "version" | "menuItem" | "customer", string>;
let gram: string, kg: string, menuItemA: string;

beforeAll(async () => {
  A = (await prisma.organization.create({ data: { name: `A6 one-outlet ${RUN}` } })).id;
  A1 = (await prisma.outlet.create({ data: { organizationId: A, code: uniq("A").slice(0, 12), name: "Cafe", gstin: "36ABCDE1234F1Z1" } })).id;
  a.owner = await person(A, [["OWNER", null]]);
  a.admin = await person(A, [["ADMIN", null]]);
  a.area = await person(A, [["AREA_MANAGER", null]]);
  a.areaOutlet = await person(A, [["AREA_MANAGER", A1]], "AREA_OUTLET");
  for (const r of ["manager", "store", "kitchen", "cashier", "accountant"] as const) a[r] = await person(A, [[r.toUpperCase(), A1]]);

  M = (await prisma.organization.create({ data: { name: `A6 two-outlet ${RUN}` } })).id;
  M1 = (await prisma.outlet.create({ data: { organizationId: M, code: uniq("M").slice(0, 12), name: "M one" } })).id;
  M2 = (await prisma.outlet.create({ data: { organizationId: M, code: uniq("N").slice(0, 12), name: "M two" } })).id;
  m.owner = await person(M, [["OWNER", null]]);
  m.mgr1 = await person(M, [["MANAGER", M1]], "MGR_ONE");
  m.mgrBoth = await person(M, [["MANAGER", M1], ["MANAGER", M2]], "MGR_BOTH");

  F = (await prisma.organization.create({ data: { name: `A6 foreign ${RUN}` } })).id;
  F1 = (await prisma.outlet.create({ data: { organizationId: F, code: uniq("F").slice(0, 12), name: "Foreign" } })).id;
  fOwner = await person(F, [["OWNER", null]]);
  const fUnit = await prisma.unit.create({ data: { organizationId: F, code: "fg", name: "Foreign gram", kind: "WEIGHT" } });
  foreign.material = (await prisma.material.create({ data: { organizationId: F, sku: uniq("FM"), name: `Secret saffron ${RUN}`, baseUnitId: fUnit.id } })).id;
  foreign.vendor = (await prisma.vendor.create({ data: { organizationId: F, name: `Secret supplier ${RUN}`, bankAccount: "555566667777", status: "ACTIVE", active: true } })).id;
  foreign.menuItem = (await prisma.menuItem.create({ data: { organizationId: F, name: `Secret dish ${RUN}`, price: 500, taxPct: 5, station: "KITCHEN" } })).id;
  const fr = await prisma.recipe.create({ data: { organizationId: F, name: `Secret recipe ${RUN}`, outputType: "MENU_ITEM", menuItemId: foreign.menuItem } });
  foreign.recipe = fr.id;
  foreign.version = (await prisma.recipeVersion.create({ data: { organizationId: F, recipeId: fr.id, version: 1, status: "DRAFT", yieldQty: 1, servingSize: 1, overheadPct: 0 } })).id;
  foreign.customer = (await prisma.customer.create({ data: { organizationId: F, name: `Secret guest ${RUN}`, phone: `7${Date.now().toString().slice(-9)}` } })).id;

  menuItemA = (await prisma.menuItem.create({ data: { organizationId: A, name: `A6 Fries ${RUN}`, price: 120, taxPct: 5, station: "KITCHEN" } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("T4a: the Manager of a one-outlet restaurant runs the shared catalogue, every write audited", () => {
  it("units, conversions, categories, materials, suppliers, contacts, supplier links, recipes, drafts and imports", async () => {
    const t = a.manager.token;
    const g = await call(Master, "POST", "units", { session: t, body: { code: uniq("g").slice(0, 10), name: "Gram", kind: "WEIGHT" } }); ok(g, "unit");
    gram = g.json.data.id;
    const k = await call(Master, "POST", "units", { session: t, body: { code: uniq("kg").slice(0, 10), name: "Kilogram", kind: "WEIGHT" } }); ok(k, "unit 2");
    kg = k.json.data.id;
    ok(await call(Master, "PATCH", `units/${kg}`, { session: t, body: { name: "Kilo" } }), "update unit");
    ok(await call(Master, "POST", "unit-conversions", { session: t, body: { fromUnitId: kg, toUnitId: gram, factor: 1000 } }), "conversion");
    const cat = await call(Master, "POST", "material-categories", { session: t, body: { name: uniq("Veg") } }); ok(cat, "category");
    const mat = await call(Master, "POST", "materials", { session: t, body: { sku: uniq("POT"), name: `Potato ${RUN}`, baseUnitId: gram, categoryId: cat.json.data.id } }); ok(mat, "material");
    ok(await call(Master, "PATCH", `materials/${mat.json.data.id}`, { session: t, body: { name: `Potato ${RUN}`, reorderLevel: 5 } }), "update material");
    const v = await call(Master, "POST", "vendors", { session: t, body: { name: uniq("Veg supplier"), phone: "9000000001" } }); ok(v, "vendor");
    expect(v.json.data.status).toBe("PENDING"); // waits for the Owner
    ok(await call(Master, "PATCH", `vendors/${v.json.data.id}`, { session: t, body: { email: "veg@a6.test" } }), "vendor contact fields");
    const c = await call(Master, "POST", `vendors/${v.json.data.id}/contacts`, { session: t, body: { name: "Ravi", phone: "9000000002" } }); ok(c, "contact");
    ok(await call(Master, "PATCH", `vendor-contacts/${c.json.data.id}`, { session: t, body: { role: "Sales" } }), "update contact");
    ok(await call(Master, "DELETE", `vendor-contacts/${c.json.data.id}`, { session: t }), "remove contact");
    ok(await call(Master, "POST", `vendors/${v.json.data.id}/materials`, { session: t, body: { materialId: mat.json.data.id, lastRate: 30 } }), "supplier link");
    const rec = await call(Recipes, "POST", "", { session: t, body: { name: uniq("Fries"), outputType: "MENU_ITEM", menuItemId: menuItemA, lines: [{ componentType: "MATERIAL", materialId: mat.json.data.id, qty: 150, unitId: gram }] } }); ok(rec, "recipe");
    ok(await call(Recipes, "PATCH", `versions/${rec.json.data.version.id}`, { session: t, body: { estimated: false } }), "draft edit");
    ok(await call(Recipes, "POST", `versions/${rec.json.data.version.id}/lines`, { session: t, body: { componentType: "MATERIAL", materialId: mat.json.data.id, qty: 10, unitId: gram } }), "draft line");
    ok(await call(Master, "POST", "import/materials", { session: t, body: { csv: `Name,Unit\nOnion ${RUN},${g.json.data.code}\n`, commit: true } }), "material import");
    ok(await call(Master, "POST", "import/vendors", { session: t, body: { csv: `Vendor\nImported ${RUN}\n`, commit: true } }), "supplier import");
    const dish = await prisma.menuItem.create({ data: { organizationId: A, name: `A6 Wedges ${RUN}`, price: 90, taxPct: 5, station: "KITCHEN" } });
    ok(await call(Setup, "POST", "recipes/import", { session: t, body: { recipes: [{ itemName: dish.name, yieldQty: 1, ingredients: [{ ingredientName: `Potato ${RUN}`, qty: 120, unit: g.json.data.code }] }] } }), "recipe import");
    // Every one of those writes is in the audit log under the Manager's name.
    const types = new Set((await prisma.auditLog.findMany({ where: { organizationId: A, actorId: a.manager.id }, select: { entityType: true } })).map((x) => x.entityType));
    for (const t2 of ["Unit", "UnitConversion", "MaterialCategory", "Material", "Vendor", "VendorContact", "VendorMaterial", "Recipe", "BulkImport"]) expect(types, `audit ${t2}`).toContain(t2);
    // ...and the recipe stays a draft: approval is the Owner's.
    refused(await call(Recipes, "POST", `versions/${rec.json.data.version.id}/approve`, { session: t }), "manager approve");
  });

  it("other outlet roles cannot write the catalogue", async () => {
    for (const r of ["store", "kitchen", "cashier", "accountant"] as const) {
      refused(await call(Master, "POST", "units", { session: a[r].token, body: { code: uniq("x").slice(0, 10), name: "X", kind: "COUNT" } }), `${r} unit`);
      refused(await call(Master, "POST", "vendors", { session: a[r].token, body: { name: uniq("x") } }), `${r} vendor`);
    }
  });
});

describe("T4b: the shared-catalogue rule across outlets, re-read on every request", () => {
  it("one outlet of two: refused; both outlets: allowed; a third outlet added: refused on the very next request; assigned there: allowed again", async () => {
    const unitM = (await prisma.unit.create({ data: { organizationId: M, code: "mg", name: "M gram", kind: "WEIGHT" } })).id;
    const material = () => ({ sku: uniq("MS"), name: uniq("M material"), baseUnitId: unitM });
    refused(await call(Master, "POST", "materials", { session: m.mgr1.token, body: material() }), "manager of one of two");
    expect((await call(Master, "POST", "materials", { session: m.mgr1.token, body: material() })).json.error.message).toMatch(/every outlet/);
    ok(await call(Master, "POST", "materials", { session: m.mgrBoth.token, body: material() }), "manager of both");
    const M3 = (await prisma.outlet.create({ data: { organizationId: M, code: uniq("O").slice(0, 12), name: "M three" } })).id;
    refused(await call(Master, "POST", "materials", { session: m.mgrBoth.token, body: material() }), "same session after a third outlet opened");
    await prisma.membership.create({ data: { organizationId: M, userId: m.mgrBoth.id, outletId: M3, role: "MANAGER" } });
    ok(await call(Master, "POST", "materials", { session: m.mgrBoth.token, body: material() }), "assigned to the third outlet");
    await prisma.outlet.update({ where: { id: M3 }, data: { active: false } }); // closing it changes nothing for this Manager
    ok(await call(Master, "POST", "materials", { session: m.mgrBoth.token, body: material() }), "third outlet inactive");
  });
});

describe("T4c: supplier payment details never leave the server for a non-Owner", () => {
  it("Manager: no unmasked detail in supplier responses, purchase documents, dues, search or any report export; Owner changes are audited", async () => {
    const owner = await buildAccessContext(prisma, a.owner.id);
    const mat = await prisma.material.create({ data: { organizationId: A, sku: uniq("PAN"), name: `Paneer ${RUN}`, baseUnitId: gram } });
    const v = await prisma.vendor.create({ data: { organizationId: A, name: `Dairy ${RUN}`, gstin: "36AAPFU0939F1ZV", bankAccount: "123412341234", bankIfsc: "HDFC0004321", upiId: `dairy${RUN}@okhdfc`, status: "ACTIVE", active: true } });
    const po = await createPurchaseOrder(owner, { outletId: A1, vendorId: v.id, lines: [{ materialId: mat.id, qty: 2, rate: 300 }] });
    const secrets = ["123412341234", "1234", "HDFC0004321", `dairy${RUN}@okhdfc`];
    const t = a.manager.token;
    const seen = [
      await call(Master, "GET", `vendors/${v.id}`, { session: t }),
      await call(Master, "GET", "vendors", { session: t }),
      await call(Master, "PATCH", `vendors/${v.id}`, { session: t, body: { paymentTerms: "NET30" } }),
      await call(Master, "POST", `vendors/${v.id}/status`, { session: t, body: { status: "INACTIVE" } }),
      await call(Procurement, "GET", `purchase-orders/${po.id}`, { session: t }),
      await call(Procurement, "GET", `purchase-orders?outletId=${A1}`, { session: t }),
      await call(Finance, "GET", `vendor-dues?outletId=${A1}`, { session: t }),
      await call(Search, "GET", `?q=${encodeURIComponent(`Dairy ${RUN}`)}`, { session: t }),
    ];
    for (const r of seen) { expect(r.status).toBeLessThan(300); for (const s of secrets) expect(JSON.stringify(r.json), s).not.toContain(s); }
    // Every report the Manager may export carries no supplier payment detail either.
    const reports = (await call(Exports, "GET", "", { session: t })).status;
    expect(reports).toBe(200);
    for (const id of Object.keys(REPORTS)) {
      const r = await call(Exports, "POST", "", { session: t, body: { report: id, filters: { outletId: A1 }, mode: "inline" } });
      if (r.status !== 200) continue; // reports the Manager may not run are refused (covered elsewhere)
      for (const s of secrets) expect(JSON.stringify(r.json ?? ""), `${id} ${s}`).not.toContain(s);
    }
    // The Owner may re-activate and change payee details; the audit row records the change, not the value.
    ok(await call(Master, "POST", `vendors/${v.id}/status`, { session: a.owner.token, body: { status: "ACTIVE" } }), "owner re-activates");
    ok(await call(Master, "PATCH", `vendors/${v.id}`, { session: a.owner.token, body: { bankAccount: "999900001111", upiId: `new${RUN}@okaxis` } }), "owner payee change");
    const row = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: A, entityType: "Vendor", entityId: v.id, actorId: a.owner.id, action: "UPDATE" }, orderBy: { createdAt: "desc" } });
    expect(row.after).toContain("••••1111");
    expect(row.after).not.toContain("999900001111");
    expect(row.after).not.toContain(`new${RUN}@okaxis`);
    const approval = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: A, entityType: "Vendor", entityId: v.id, action: "APPROVE" } });
    expect(approval.actorId).toBe(a.owner.id);
  });
});

describe("T4d: the organization menu stays with the Owner; the outlet's price and availability are the Manager's", () => {
  it("Manager: no items, base price, tax, variants, modifiers or categories; Owner: yes", async () => {
    const t = a.manager.token;
    refused(await call(Menu, "POST", "items", { session: t, body: { name: uniq("Dish"), price: 10, taxPct: 5, station: "KITCHEN" } }), "item");
    refused(await call(Menu, "PATCH", `items/${menuItemA}`, { session: t, body: { taxPct: 0 } }), "tax");
    refused(await call(Menu, "POST", `items/${menuItemA}/variants`, { session: t, body: { name: "Large", priceDelta: 30 } }), "variant");
    refused(await call(Menu, "POST", "modifier-groups", { session: t, body: { name: "Dips" } }), "modifier group");
    refused(await call(Menu, "POST", "categories", { session: t, body: { name: uniq("Cat") } }), "category");
    refused(await call(Menu, "POST", `items/${menuItemA}/availability`, { session: t, body: { soldOut: true } }), "sold out everywhere");
    ok(await call(Menu, "POST", `outlets/${A1}/items/${menuItemA}`, { session: t, body: { price: 130, soldOut: false } }), "outlet price and availability together");
    for (const r of ["cashier", "kitchen", "accountant"] as const) refused(await call(Menu, "POST", `outlets/${A1}/items/${menuItemA}`, { session: a[r].token, body: { soldOut: true } }), `${r} override`);
    const variant = await call(Menu, "POST", `items/${menuItemA}/variants`, { session: a.owner.token, body: { name: "Large", priceDelta: 30 } }); ok(variant, "owner variant");
    refused(await call(Menu, "PATCH", `variants/${variant.json.data.id}`, { session: t, body: { priceDelta: 0 } }), "manager edits variant");
    ok(await call(Menu, "PATCH", `items/${menuItemA}`, { session: a.owner.token, body: { price: 125 } }), "owner base price");
  });
});

describe("T4e: outlet structure and expense categories", () => {
  it("Manager and Accountant cannot change GSTIN, invoice series, timezone, code or active state, or expense categories; Owner can", async () => {
    for (const p of [a.manager, a.accountant, a.owner]) await stepUp(p.token, "settings.manage");
    for (const body of [{ gstin: "27AAPFU0939F1ZV" }, { invoiceSeries: "CC" }, { timezone: "Asia/Dubai" }, { code: uniq("Z").slice(0, 12) }, { active: false }]) {
      refused(await call(Master, "PATCH", `outlets/${A1}`, { session: a.manager.token, body }), `manager ${JSON.stringify(body)}`);
      refused(await call(Master, "PATCH", `outlets/${A1}`, { session: a.accountant.token, body }), `accountant ${JSON.stringify(body)}`);
    }
    ok(await call(Master, "PATCH", `outlets/${A1}`, { session: a.manager.token, body: { phone: "9000000009" } }), "manager phone");
    for (const p of [a.manager, a.accountant]) refused(await call(Finance, "POST", "expense-categories", { session: p.token, body: { name: uniq("Gas") } }), "expense category");
    ok(await call(Master, "PATCH", `outlets/${A1}`, { session: a.owner.token, body: { invoiceSeries: "CC", timezone: "Asia/Kolkata" } }), "owner structure");
    ok(await call(Finance, "POST", "expense-categories", { session: a.owner.token, body: { name: uniq("Gas") } }), "owner expense category");
    const o = await prisma.outlet.findUniqueOrThrow({ where: { id: A1 } });
    expect(o).toMatchObject({ gstin: "36ABCDE1234F1Z1", active: true }); // the refused changes left nothing behind
  });
});

describe("T4f: staff accounts are not the Manager's; scheduling is", () => {
  it("every account route refuses the Manager; shifts, roster, attendance, leave and tasks work; the Owner administers accounts", async () => {
    const t = a.manager.token;
    await stepUp(t, "staff.manage");
    const target = a.cashier.id;
    const member = (await prisma.membership.findFirstOrThrow({ where: { userId: target } })).id;
    refused(await call(Staff, "POST", "", { session: t, body: { name: "New", email: `${uniq("n")}@a6.test`, role: "CASHIER", outletId: A1 } }), "create account");
    refused(await call(Staff, "POST", "memberships", { session: t, body: { userId: target, role: "KITCHEN", outletId: A1 } }), "assign role");
    refused(await call(Staff, "DELETE", `memberships/${member}`, { session: t }), "revoke role");
    refused(await call(Staff, "POST", `users/${target}/active`, { session: t, body: { active: false } }), "deactivate");
    refused(await call(Staff, "POST", `users/${target}/password-link`, { session: t }), "set-up link");
    refused(await call(Staff, "POST", `users/${target}/invite`, { session: t }), "invitation");
    refused(await call(Pin, "POST", "reset", { session: t, body: { userId: target, pin: "4826" } }), "PIN reset");
    refused(await call(Pin, "POST", "revoke", { session: t, body: { userId: target } }), "PIN revoke");
    refused(await call(Staff, "GET", "roles", { session: t }), "role matrix");

    const shift = await call(Staff, "POST", "shifts", { session: t, body: { outletId: A1, name: uniq("Lunch"), startTime: "11:00", endTime: "15:00" } }); ok(shift, "shift");
    ok(await call(Staff, "POST", "roster", { session: t, body: { shiftId: shift.json.data.id, userId: target, date: "2026-11-10" } }), "roster");
    const checkIn = await call(Staff, "POST", "attendance/check-in", { session: a.cashier.token, body: { outletId: A1 } }); ok(checkIn, "cashier check-in");
    ok(await call(Staff, "PATCH", `attendance/${checkIn.json.data.id}`, { session: t, body: { status: "LATE", note: "Bus strike" } }), "correct attendance");
    const leave = await call(Staff, "POST", "leave", { session: a.cashier.token, body: { outletId: A1, fromDate: "2026-11-20", toDate: "2026-11-21", reason: "Family" } }); ok(leave, "leave request");
    ok(await call(Staff, "POST", `leave/${leave.json.data.id}/approve`, { session: t }), "leave decision");
    // Tasks go to someone who can see them (the Cashier's role cannot: refused since 2026-11-13); a cook can.
    const toCashier = await call(Staff, "POST", "tasks", { session: t, body: { outletId: A1, title: "Deep clean", assignedToId: target } });
    expect(toCashier.status, JSON.stringify(toCashier.json).slice(0, 300)).toBe(422);
    ok(await call(Staff, "POST", "tasks", { session: t, body: { outletId: A1, title: "Deep clean", assignedToId: a.kitchen.id } }), "assign task");
    ok(await call(Staff, "GET", `?outletId=${A1}`, { session: t }), "team list for scheduling");

    await stepUp(a.owner.token, "staff.manage");
    ok(await call(Staff, "POST", "", { session: a.owner.token, body: { name: "New", email: `${uniq("n")}@a6.test`, role: "CASHIER", outletId: A1 } }), "owner creates an account");
    ok(await call(Staff, "POST", `users/${target}/password-link`, { session: a.owner.token }), "owner set-up link");
  });
});

describe("T4g / T4h: assignment shape and escalation", () => {
  it("invalid shapes are 422 for the Owner; nobody below grants above themselves; nobody changes their own access", async () => {
    await stepUp(a.owner.token, "staff.manage");
    const someone = await person(A, [["CASHIER", A1]], "SOMEONE");
    expect((await call(Staff, "POST", "memberships", { session: a.owner.token, body: { userId: someone.id, role: "MANAGER" } })).status).toBe(422); // outlet role, no outlet
    expect((await call(Staff, "POST", "memberships", { session: a.owner.token, body: { userId: someone.id, role: "ADMIN", outletId: A1 } })).status).toBe(422); // organization role at an outlet

    for (const p of [a.admin, a.area, a.areaOutlet, a.manager]) await stepUp(p.token, "staff.manage");
    refused(await call(Staff, "POST", "memberships", { session: a.admin.token, body: { userId: someone.id, role: "OWNER" } }), "admin grants owner");
    refused(await call(Staff, "POST", "memberships", { session: a.area.token, body: { userId: someone.id, role: "ADMIN" } }), "area manager grants admin");
    refused(await call(Staff, "POST", "memberships", { session: a.areaOutlet.token, body: { userId: someone.id, role: "AREA_MANAGER" } }), "outlet area manager grants an organization role");
    for (const role of ["MANAGER", "ADMIN", "OWNER"]) refused(await call(Staff, "POST", "memberships", { session: a.manager.token, body: { userId: someone.id, role, ...(role === "MANAGER" ? { outletId: A1 } : {}) } }), `manager grants ${role}`);
    refused(await call(Staff, "POST", "memberships", { session: a.manager.token, body: { userId: a.manager.id, role: "OWNER" } }), "manager promotes self");
    const own = (await prisma.membership.findFirstOrThrow({ where: { userId: a.admin.id } })).id;
    expect((await call(Staff, "DELETE", `memberships/${own}`, { session: a.admin.token })).status).toBe(403); // nobody changes their own access
    refused(await call(Staff, "POST", `users/${a.owner.id}/active`, { session: a.manager.token, body: { active: false } }), "manager deactivates owner");
    refused(await call(Pin, "POST", "reset", { session: a.manager.token, body: { userId: a.owner.id, pin: "4826" } }), "manager resets owner PIN");
    refused(await call(Staff, "POST", `users/${a.owner.id}/active`, { session: a.admin.token, body: { active: false } }), "admin deactivates owner");
    for (const [method, path] of [["GET", ""], ["GET", "roles"], ["GET", "assignment-issues"], ["POST", ""], ["POST", "memberships"]] as const) {
      refused(await call(Staff, method, path, { session: a.cashier.token, body: method === "POST" ? { userId: a.cashier.id, role: "MANAGER", outletId: A1 } : undefined }), `cashier ${method} ${path}`);
    }
    expect((await prisma.membership.findMany({ where: { userId: someone.id, active: true } })).map((x) => x.role)).toEqual(["CASHIER"]);
    expect((await prisma.user.findUniqueOrThrow({ where: { id: a.owner.id } })).active).toBe(true);
  });
});

describe("T4i: other tenants' records look exactly like missing ones", () => {
  const strip = (r: { status: number; json: { error?: { code?: string; message?: string } } | null }, id: string) => ({ status: r.status, code: r.json?.error?.code, message: (r.json?.error?.message ?? "").split(id).join("ID") });
  it.each([
    ["material", (id: string) => [Master, "GET", `materials/${id}`] as const],
    ["material update", (id: string) => [Master, "PATCH", `materials/${id}`, { name: "x" }] as const],
    ["supplier", (id: string) => [Master, "GET", `vendors/${id}`] as const],
    ["supplier update", (id: string) => [Master, "PATCH", `vendors/${id}`, { phone: "9000000003" }] as const],
    ["recipe", (id: string) => [Recipes, "GET", id] as const],
    ["menu item update", (id: string) => [Menu, "PATCH", `items/${id}`, { price: 1 }] as const],
  ])("%s: 404, the same as a missing id, nothing named", async (_l, build) => {
    const key = _l.startsWith("material") ? "material" : _l.startsWith("supplier") ? "vendor" : _l.startsWith("recipe") ? "recipe" : "menuItem";
    // The Manager cannot reach the organization menu at all (the route refuses menu.manage first), so only the Owner there.
    for (const who of key === "menuItem" ? [a.owner] : [a.owner, a.manager]) {
      const [mod, method, path, body] = build(foreign[key as keyof typeof foreign]) as readonly [object, string, string, unknown?];
      const real = await call(mod, method, path, { session: who.token, body });
      const [, , missingPath] = build("missing-id-0000") as readonly [object, string, string, unknown?];
      const missing = await call(mod, method, missingPath, { session: who.token, body });
      expect(real.status, JSON.stringify(real.json)).toBe(404);
      expect(strip(real as never, foreign[key as keyof typeof foreign])).toEqual(strip(missing as never, "missing-id-0000"));
      expect(JSON.stringify(real.json)).not.toMatch(/Secret/);
    }
  });

  it("foreign recipe versions, menu overrides and customers; an outlet-A Manager cannot touch outlet B", async () => {
    expect((await call(Recipes, "PATCH", `versions/${foreign.version}`, { session: a.manager.token, body: { estimated: false } })).status).toBe(404);
    expect((await call(Menu, "POST", `outlets/${A1}/items/${foreign.menuItem}`, { session: a.manager.token, body: { soldOut: true } })).status).toBe(404);
    expect((await call(Menu, "POST", `outlets/${F1}/items/${menuItemA}`, { session: a.owner.token, body: { soldOut: true } })).status).toBe(404);
    const c = await call(Customers, "GET", foreign.customer, { session: a.owner.token });
    expect(c.status).toBe(200);
    expect(c.json.data).toBeNull(); // same as a missing id
    expect((await call(Customers, "GET", `${foreign.customer}/orders`, { session: a.owner.token })).status).toBe(404);
    const itemM = (await prisma.menuItem.create({ data: { organizationId: M, name: uniq("M dish"), price: 50, taxPct: 5, station: "KITCHEN" } })).id;
    refused(await call(Menu, "POST", `outlets/${M2}/items/${itemM}`, { session: m.mgr1.token, body: { soldOut: true } }), "outlet A manager at outlet B");
    ok(await call(Menu, "POST", `outlets/${M1}/items/${itemM}`, { session: m.mgr1.token, body: { soldOut: true } }), "own outlet");
    expect(JSON.stringify((await call(Master, "GET", "materials", { session: a.owner.token })).json)).not.toMatch(/Secret/);
  });
});

describe("T4j: permission changes take effect on the next request", () => {
  it("a role added mid-session works at once; removed, it is gone at once", async () => {
    const p = await person(A, [["CASHIER", A1]], "PROMOTED");
    refused(await call(Staff, "POST", "shifts", { session: p.token, body: { outletId: A1, name: uniq("S"), startTime: "09:00", endTime: "12:00" } }), "before");
    const mgr = await prisma.membership.create({ data: { organizationId: A, userId: p.id, outletId: A1, role: "MANAGER" } });
    ok(await call(Staff, "POST", "shifts", { session: p.token, body: { outletId: A1, name: uniq("S"), startTime: "09:00", endTime: "12:00" } }), "after adding Manager");
    await prisma.membership.update({ where: { id: mgr.id }, data: { active: false } });
    refused(await call(Staff, "POST", "shifts", { session: p.token, body: { outletId: A1, name: uniq("S"), startTime: "09:00", endTime: "12:00" } }), "after removing it");
  });
});

describe("customer privacy review (Stage A6)", () => {
  it("one-guest lookups are rate limited per user: a new session does not reset it; the Owner (bulk access) is not limited", async () => {
    const counter = await person(A, [["CASHIER", A1]], "COUNTER");
    for (let i = 0; i < 60; i++) expect((await call(Customers, "GET", `?phone=90000${String(i).padStart(5, "0")}`, { session: counter.token })).status, `lookup ${i}`).toBe(200);
    expect((await call(Customers, "GET", "?phone=9000099999", { session: counter.token })).status).toBe(429);
    const again = (await createSession(prisma, counter.id)).token; // signing in again
    expect((await call(Customers, "GET", "?phone=9000099998", { session: again })).status).toBe(429);
    expect((await call(Customers, "GET", "some-customer-id", { session: again })).status).toBe(429); // lookups by id count too
    expect((await call(Search, "GET", "?q=9000099997", { session: again })).status).toBe(429); // and the exact match in search
    for (let i = 0; i < 65; i++) expect((await call(Customers, "GET", `?phone=80000${String(i).padStart(5, "0")}`, { session: a.owner.token })).status).toBe(200);
  });

  it("search never matches partially or by wildcard; feedback lists carry no phone or e-mail", async () => {
    const g = await prisma.customer.create({ data: { organizationId: A, name: `Wild Guest ${RUN}`, phone: `6${Date.now().toString().slice(-9)}`, email: `wild${RUN}@guest.test` } });
    for (const q of ["%25", "_", "%25%25", g.phone!.slice(0, 7), `wild${RUN}%25`, "Wild", `%25@guest.test`, `*${RUN}*`]) {
      const r = await call(Search, "GET", `?q=${q}`, { session: a.manager.token });
      if (r.status === 422) continue; // too short to search at all
      expect(r.json.data.groups.find((x: { type: string }) => x.type === "customer"), `q=${q}`).toBeUndefined();
    }
    await prisma.feedback.create({ data: { organizationId: A, outletId: A1, customerId: g.id, rating: 2, comment: "Cold food", source: "STAFF" } });
    for (const r of [await call(Customers, "GET", `feedback?outletId=${A1}`, { session: a.manager.token }), await call(Growth, "GET", `feedback?outletId=${A1}`, { session: a.manager.token })]) {
      expect(r.status).toBe(200);
      expect(JSON.stringify(r.json)).not.toContain(g.phone!);
      expect(JSON.stringify(r.json)).not.toContain(g.email!);
    }
  });
});

describe("T5: the role matrix's grant hints are exactly what the assignment API accepts", () => {
  it.each(["owner", "admin", "area", "areaOutlet"] as const)("%s", async (who) => {
    const actor = a[who];
    await stepUp(actor.token, "staff.manage");
    const matrix = (await call(Staff, "GET", "roles", { session: actor.token })).json.data as { roles: Array<{ role: string; scopes: string[]; grantableAt: { organization: boolean; outletIds: string[] } }> };
    for (const r of matrix.roles) {
      for (const scope of [null, A1] as const) {
        const target = await person(A, [["CASHIER", A1]], "TARGET");
        const res = await call(Staff, "POST", "memberships", { session: actor.token, body: { userId: target.id, role: r.role, ...(scope ? { outletId: scope } : {}) } });
        const hinted = scope ? r.grantableAt.outletIds.includes(scope) : r.grantableAt.organization;
        expect(res.status === 200, `${who} grants ${r.role} at ${scope ?? "organization"}: hint ${hinted}, API ${res.status}`).toBe(hinted);
      }
    }
  });
});
