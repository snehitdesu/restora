/**
 * F1 (audit 2026-11-02, deployment gate 14.3): the Menu screen's "Import the Coders' Cafe …" button
 * (POST /api/menu/starter) imported the superseded 64-item board transcription (services/starterMenu.ts) — no recipes,
 * stock or suppliers — while the desktop first run imported the owner's reviewed data (services/codersCafeData.ts).
 *
 * Now the route runs the verified importer, over HTTP with real sessions (RESTORA Desktop only):
 *  - GET previews the exact report for THIS restaurant without writing; POST imports;
 *  - source vs database: exact counts derived here from the owner's file + review.ts (not from the importer), and a
 *    record-level comparison (every item's price / tax / category, every recipe line and status, suppliers, stock);
 *  - drafts stay drafts, suppliers stay pending; nothing invented;
 *  - a second import creates nothing (every record skipped); identical existing records are reused untouched;
 *  - any conflict refuses the whole import and nothing is written (the 409 carries the report);
 *  - opening stock that cannot be posted as counted is reported (never overwritten), and a later run finishes the rest;
 *  - hosted edition: the endpoint does not exist; RBAC: org-wide owner only.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { createSession } from "@/server/auth/session";
import { buildAccessContext } from "@/server/auth/context";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { buildCodersCafePlan, importCodersCafeData, IMPORT_KINDS, PACKAGING_CATEGORY, PREPARED_CATEGORY } from "@/server/services/codersCafeData";
import { CODERS_CAFE_MENU } from "../../prisma/coders-cafe/menu";
import * as review from "../../prisma/coders-cafe/source/review";
import source from "../../prisma/coders-cafe/source/coders_cafe_recipes.json";
import { num } from "@/domain/money";
import { call } from "./routeSupport";
import * as Menu from "@/app/api/menu/[[...path]]/route";

// Failure injection for opening stock only (the real function runs unless a test sets the flag).
const flags = vi.hoisted(() => ({ failOpeningStock: false }));
vi.mock("@/server/services/inventory", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/server/services/inventory")>();
  return {
    ...real,
    recordOpeningStock: (...args: Parameters<typeof real.recordOpeningStock>) =>
      flags.failOpeningStock ? Promise.reject(new Error("disk full (injected)")) : real.recordOpeningStock(...args),
  };
});

type Src = {
  ingredients: Array<{ id: string; category: string; recipe_unit: string; price_per_buy_unit: number }>;
  preps: Array<{ id: string; ingredients: Array<{ ingredient_id: string; qty: number }> }>;
  menu: Array<{ sno: number; category: string; name: string; variants: Array<{ size: string; price: number; components: Array<{ type: string; id: string; qty: number }> }> }>;
};
type Outcome = { planned: number; created: number; updated: number; skipped: number; conflicts: string[]; failed: string[] };
type Report = { mode: string; records: Record<string, Outcome>; recipes: { approved: number; draft: number }; unresolved: string[]; canImport?: boolean; source: { sha256: string } };

const SRC = source as unknown as Src;
// RESTORA Desktop is SQLite only: desktop-edition writes pass the mirrored-order guard, which reads the SQLite-only
// CloudRecordMap (as tests/api/desktop-edition-routes.test.ts). The hosted-edition check runs on both engines.
const desktopEngine = !(process.env.DATABASE_URL ?? "").startsWith("postgres");
const RUN = Date.now().toString(36);
const plan = buildCodersCafePlan();

// ---------------- expected, from the owner's file + review.ts (independent of the importer) ----------------
const removed = (edits: review.ChefEdit[] | undefined) => new Set((edits ?? []).filter((e) => e.op === "remove").map((e) => e.id));
const pricedLines = SRC.menu.flatMap((m) => m.variants.map((v) => ({ m, v })));
const isAddOn = (cat: string) => (review.ADD_ON_CATEGORIES as readonly string[]).includes(cat);
const dishComponentLines = pricedLines.reduce((a, { m, v }) => a + v.components.filter((c) => !removed(review.DISH_REVIEW[m.sno].edits).has(c.id)).length, 0);
const prepLines = SRC.preps.reduce((a, p) => a + p.ingredients.filter((i) => !removed(review.PREP_REVIEW[p.id].edits).has(i.ingredient_id)).length, 0);
const packagingLines = pricedLines.reduce((a, { m }) => a + (isAddOn(m.category) ? 0 : review.PACKAGING_PER_ITEM.length + (m.category === review.PIZZA_CATEGORY ? review.PACKAGING_PER_PIZZA.length : 0)), 0);
const EXPECTED = {
  units: 6,
  unitConversions: 2,
  materialCategories: new Set([...SRC.ingredients.map((i) => i.category), ...review.EXTRA_INGREDIENTS.map((i) => i.category), PACKAGING_CATEGORY, PREPARED_CATEGORY]).size,
  materials: SRC.ingredients.length + review.EXTRA_INGREDIENTS.length + review.PACKAGING.length + SRC.preps.length,
  menuCategories: new Set(SRC.menu.map((m) => m.category)).size,
  menuItems: pricedLines.length,
  recipes: SRC.preps.length + pricedLines.length,
  recipeLines: dishComponentLines + prepLines + packagingLines,
  vendors: review.SUPPLIERS.length,
  vendorPrices: review.SUPPLIER_PRICES.length,
  floors: 1,
  tables: 10,
  openingStock: review.OPENING_STOCK.length,
};

const tag = () => Math.random().toString(36).slice(2, 7);
async function restaurant(label: string) {
  const org = await prisma.organization.create({ data: { name: `F1 ${label} ${RUN}`, timezone: "Asia/Kolkata" } });
  const outlet = await prisma.outlet.create({ data: { organizationId: org.id, code: `F1${label}${RUN}`.slice(0, 14), name: "Coders' Cafe", timezone: "Asia/Kolkata" } });
  const person = async (role: string, outletId: string | null) => {
    const u = await prisma.user.create({ data: { organizationId: org.id, email: `${role.toLowerCase()}-${label}-${RUN}-${tag()}@f1.test`, name: role, passwordHash: "x" } });
    await prisma.membership.create({ data: { organizationId: org.id, userId: u.id, outletId, role } });
    return { id: u.id, session: (await createSession(prisma, u.id)).token };
  };
  const owner = await person("OWNER", null);
  return { orgId: org.id, outletId: outlet.id, owner, person, ctx: () => buildAccessContext(prisma, owner.id) };
}
const COUNTED = ["unit", "unitConversion", "materialCategory", "material", "menuCategory", "menuItem", "recipe", "recipeVersion", "recipeLine", "vendor", "vendorMaterial", "floor", "restaurantTable", "inventoryLedger", "auditLog"] as const;
const counts = async (orgId: string) => Object.fromEntries(await Promise.all(COUNTED.map(async (m) => [m, await (prisma[m] as unknown as { count(a: unknown): Promise<number> }).count({ where: { organizationId: orgId } })])));
const preview = (r: { outletId: string; owner: { session: string } }) => call(Menu, "GET", `starter?outletId=${r.outletId}`, { session: r.owner.session });
const post = (r: { outletId: string; owner: { session: string } }) => call(Menu, "POST", "starter", { session: r.owner.session, body: { outletId: r.outletId } });

beforeEach(() => {
  vi.stubEnv("AHAROS_DESKTOP", "1");
  vi.stubEnv("AHAROS_DESKTOP_FEATURES", "");
});
afterEach(() => {
  vi.unstubAllEnvs();
  flags.failOpeningStock = false;
});
afterAll(async () => {
  await settleAfterCommit();
  await prisma.$disconnect();
});

describe.skipIf(!desktopEngine)("F1: the Menu screen import is the owner's reviewed Coders' Cafe data", () => {
  let A: Awaited<ReturnType<typeof restaurant>>;

  it("previews the exact counts of the owner's file for an empty restaurant, writing nothing", async () => {
    A = await restaurant("A");
    const before = await counts(A.orgId);
    const res = await preview(A);
    expect(res.status).toBe(200);
    const rep = res.json.data as Report;
    expect(rep).toMatchObject({ mode: "import", canImport: true, source: { sha256: review.SOURCE_SHA256 } });
    for (const k of IMPORT_KINDS) {
      expect(rep.records[k], k).toMatchObject({ planned: k === "floors" ? 1 : EXPECTED[k], updated: 0, skipped: 0, conflicts: [], failed: [] });
      expect(rep.records[k].created, k).toBe(EXPECTED[k]);
    }
    expect(rep.recipes).toEqual({ approved: plan.preps.filter((p) => p.status === "APPROVED").length + plan.items.filter((i) => i.recipe.status === "APPROVED").length, draft: plan.preps.filter((p) => p.status === "DRAFT").length + plan.items.filter((i) => i.recipe.status === "DRAFT").length });
    expect(await counts(A.orgId)).toEqual(before);
    // The reproduced defect: the old board transcription was 64 items in 8 categories.
    expect(CODERS_CAFE_MENU.flatMap((c) => c.items)).toHaveLength(64);
    expect(EXPECTED.menuItems).toBe(149);
  });

  it("imports exactly the source (counts, every item, every recipe line and status, suppliers, stock) and reports it record by record", async () => {
    const res = await post(A);
    expect(res.status, JSON.stringify(res.json?.error)).toBe(200);
    const out = res.json.data as { imported: boolean; menuItems: number; report: Report };
    expect(out.imported).toBe(true);
    for (const k of IMPORT_KINDS) expect(out.report.records[k], k).toMatchObject({ planned: EXPECTED[k], created: EXPECTED[k], updated: 0, skipped: 0, conflicts: [], failed: [] });
    expect(out.report.unresolved.join("\n")).toMatch(/dish recipes .* are drafts/);
    expect(out.report.unresolved.join("\n")).toMatch(/suppliers .* are pending/);
    expect(out.report.unresolved.join("\n")).toMatch(/No GSTIN is set/);
    expect(out.report.unresolved.join("\n")).toMatch(/Wings piece count/);

    // Database = source, by count.
    const where = { organizationId: A.orgId };
    const c = await counts(A.orgId);
    expect({ unit: c.unit, unitConversion: c.unitConversion, materialCategory: c.materialCategory, material: c.material, menuCategory: c.menuCategory, menuItem: c.menuItem, recipe: c.recipe, recipeVersion: c.recipeVersion, recipeLine: c.recipeLine, vendor: c.vendor, vendorMaterial: c.vendorMaterial, floor: c.floor, restaurantTable: c.restaurantTable })
      .toEqual({ unit: EXPECTED.units, unitConversion: EXPECTED.unitConversions, materialCategory: EXPECTED.materialCategories, material: EXPECTED.materials, menuCategory: EXPECTED.menuCategories, menuItem: EXPECTED.menuItems, recipe: EXPECTED.recipes, recipeVersion: EXPECTED.recipes, recipeLine: EXPECTED.recipeLines, vendor: EXPECTED.vendors, vendorMaterial: EXPECTED.vendorPrices, floor: 1, restaurantTable: EXPECTED.tables });
    expect(await prisma.inventoryLedger.count({ where: { ...where, txnType: "OPENING_BALANCE" } })).toBe(EXPECTED.openingStock);

    // Every priced line of the file is one item: its own price (or the board price the owner chose), 5 %, its category.
    const items = await prisma.menuItem.findMany({ where, include: { category: true } });
    const byName = new Map(items.map((i) => [i.name, i]));
    for (const it of plan.items) {
      const src = SRC.menu.find((m) => m.sno === it.sno)!;
      const v = src.variants.find((x) => `${it.sno}:${x.size}` === it.key)!;
      const row = byName.get(it.name);
      expect(row, it.name).toBeTruthy();
      expect([num(row!.price), num(row!.taxPct), row!.category?.name], it.name).toEqual([review.PRICE_OVERRIDES[it.sno]?.price ?? v.price, review.MENU_GST_PCT, src.category]);
    }
    // None of the board transcription's own spellings came in (e.g. "Veg Arrabita Penne"); the file's do.
    expect(byName.has("Veg Arrabita Penne")).toBe(false);
    expect(byName.has("Veg Arrabbiata Penne")).toBe(true);

    // Every recipe: status as reviewed (drafts stay drafts) and its lines exactly (material SKU / batch recipe, quantity).
    const recipes = await prisma.recipe.findMany({ where, include: { menuItem: true, versions: { include: { lines: { orderBy: { sortOrder: "asc" }, include: { material: { select: { sku: true } }, subRecipe: { select: { outputMaterialId: true } } } } } } } });
    const prepSkuById = new Map((await prisma.material.findMany({ where: { ...where, sku: { startsWith: "CC-prep-" } }, select: { id: true, sku: true } })).map((m) => [m.id, m.sku.slice("CC-prep-".length)]));
    const dbRecipe = new Map(recipes.map((r) => [r.outputType === "MENU_ITEM" ? `dish:${r.menuItem!.name}` : `prep:${prepSkuById.get(r.outputMaterialId!)}`, r]));
    const planned = [...plan.preps.map((p) => ({ key: `prep:${p.key}`, r: p })), ...plan.items.map((i) => ({ key: `dish:${i.name}`, r: i.recipe }))];
    expect(dbRecipe.size).toBe(planned.length);
    for (const { key, r } of planned) {
      const got = dbRecipe.get(key)!;
      expect(got, key).toBeTruthy();
      expect(got.versions, key).toHaveLength(1);
      const [v] = got.versions;
      expect(v.status, key).toBe(r.status);
      expect(v.notes, key).toBe(r.notes.join("\n"));
      expect(v.lines.map((l) => [l.componentType, l.componentType === "MATERIAL" ? l.material!.sku.replace(/^CC-/, "") : prepSkuById.get(l.subRecipe!.outputMaterialId!), num(l.qty)]), key)
        .toEqual(r.lines.map((l) => [l.kind, l.key, l.qty]));
    }

    // Suppliers exactly as on their invoices, pending; their prices; opening stock in base units.
    const vendors = await prisma.vendor.findMany({ where, orderBy: { name: "asc" } });
    expect(vendors.map((v) => [v.name, v.gstin, v.status, v.active])).toEqual([...review.SUPPLIERS].sort((a, b) => a.name.localeCompare(b.name)).map((s) => [s.name, s.gstin, "PENDING", false]));
    const prices = await prisma.vendorMaterial.findMany({ where, include: { material: { select: { sku: true } } } });
    for (const p of review.SUPPLIER_PRICES) expect(num(prices.find((x) => x.material.sku === `CC-${p.id}`)!.lastRate), p.id).toBeCloseTo(p.perBase, 2);
    const opening = await prisma.inventoryLedger.findMany({ where: { ...where, txnType: "OPENING_BALANCE" }, include: { material: { select: { sku: true } } } });
    for (const l of review.OPENING_STOCK) expect(num(opening.find((x) => x.material.sku === `CC-${l.id}`)!.qty), l.id).toBe(l.qty * 1000);
  }, 180_000);

  it("a second import creates nothing: every record is skipped and the database is unchanged", async () => {
    const before = await counts(A.orgId);
    const res = await post(A);
    expect(res.status).toBe(200);
    const out = res.json.data as { imported: boolean; report: Report };
    expect(out.imported).toBe(false);
    expect(out.report.mode).toBe("resume");
    for (const k of IMPORT_KINDS) {
      if (k === "floors") continue;
      expect(out.report.records[k], k).toMatchObject({ created: 0, updated: 0, skipped: EXPECTED[k], conflicts: [], failed: [] });
    }
    expect(await counts(A.orgId)).toEqual(before);
    // The Menu screen no longer offers it (the preview says "resume" and the menu is not empty).
    expect(((await preview(A)).json.data as Report).mode).toBe("resume");
  }, 180_000);
});

describe.skipIf(!desktopEngine)("F1: existing restaurant data is never changed", () => {
  it("identical existing units, a category, a supplier, a floor and a table are reused untouched", async () => {
    const B = await restaurant("B");
    const kg = await prisma.unit.create({ data: { organizationId: B.orgId, code: "kg", name: "Kilo (mine)", kind: "WEIGHT" } });
    const category = plan.materials.find((m) => m.source === "file")!.category;
    const cat = await prisma.materialCategory.create({ data: { organizationId: B.orgId, name: category } });
    const finest = review.SUPPLIERS.find((s) => s.key === "finest")!;
    const vendor = await prisma.vendor.create({ data: { organizationId: B.orgId, name: finest.name, gstin: finest.gstin, status: "APPROVED", active: true, phone: "0000000000" } });
    const floor = await prisma.floor.create({ data: { organizationId: B.orgId, outletId: B.outletId, name: "Patio" } });
    const t03 = await prisma.restaurantTable.create({ data: { organizationId: B.orgId, outletId: B.outletId, floorId: floor.id, code: "T03", capacity: 6, qrToken: `mine-${RUN}-${tag()}` } });

    const pv = (await preview(B)).json.data as Report;
    expect(pv.canImport).toBe(true);
    expect(pv.records.units).toMatchObject({ created: 5, skipped: 1, conflicts: [] });
    expect(pv.records.vendors).toMatchObject({ created: 2, skipped: 1, conflicts: [] });

    const res = await post(B);
    expect(res.status, JSON.stringify(res.json?.error)).toBe(200);
    const r = (res.json.data as { report: Report }).report.records;
    expect(r.units).toMatchObject({ created: 5, skipped: 1, updated: 0 });
    expect(r.materialCategories).toMatchObject({ created: EXPECTED.materialCategories - 1, skipped: 1 });
    expect(r.vendors).toMatchObject({ created: 2, skipped: 1, updated: 0 });
    expect(r.vendorPrices).toMatchObject({ created: EXPECTED.vendorPrices });
    expect(r.floors).toMatchObject({ created: 0, skipped: 1 });
    expect(r.tables).toMatchObject({ created: 9, skipped: 1 });
    // Untouched, field by field.
    expect(await prisma.unit.findUniqueOrThrow({ where: { id: kg.id } })).toMatchObject({ name: "Kilo (mine)", kind: "WEIGHT" });
    expect(await prisma.materialCategory.count({ where: { organizationId: B.orgId, name: cat.name } })).toBe(1);
    expect(await prisma.vendor.findUniqueOrThrow({ where: { id: vendor.id } })).toMatchObject({ status: "APPROVED", active: true, phone: "0000000000", gstin: finest.gstin });
    expect(await prisma.restaurantTable.findUniqueOrThrow({ where: { id: t03.id } })).toMatchObject({ capacity: 6, qrToken: t03.qrToken, floorId: floor.id });
    expect(await prisma.restaurantTable.count({ where: { outletId: B.outletId } })).toBe(10);
    expect(await prisma.material.count({ where: { organizationId: B.orgId } })).toBe(EXPECTED.materials);
  }, 180_000);

  it("any conflict refuses the whole import: nothing is written, and the 409 names every conflict", async () => {
    const C = await restaurant("C");
    const salt = plan.materials.find((m) => m.source === "file")!;
    const pcUnit = await prisma.unit.create({ data: { organizationId: C.orgId, code: "pc", name: "Packet", kind: "WEIGHT" } }); // same code, other kind
    await prisma.material.create({ data: { organizationId: C.orgId, sku: `MINE-${tag()}`, name: salt.name.toUpperCase(), baseUnitId: pcUnit.id } });
    const hyper = review.SUPPLIERS.find((s) => s.key === "hyperpure")!;
    await prisma.vendor.create({ data: { organizationId: C.orgId, name: hyper.name, gstin: "37AACCM4684P1ZQ" } }); // another GSTIN
    const before = await counts(C.orgId);

    const pv = (await preview(C)).json.data as Report;
    expect(pv.canImport).toBe(false);
    const res = await post(C);
    expect(res.status).toBe(409);
    expect(res.json.error.message).toMatch(/^The Coders' Cafe data was not imported: 3 conflicts .* Nothing was changed\.$/);
    const conflicts = Object.values((res.json.error.details as Report).records).flatMap((o) => o.conflicts);
    expect(conflicts).toHaveLength(3);
    expect(conflicts).toContain('Unit "pc" exists as WEIGHT; this data needs COUNT');
    expect(conflicts.some((c) => c.startsWith(`A material named "${salt.name.toUpperCase()}" already exists (SKU MINE-`))).toBe(true);
    expect(conflicts).toContain('Supplier "Zomato Hyperpure" exists with GSTIN 37AACCM4684P1ZQ; the invoices give 29AAACZ8867B1ZW');
    expect(Object.values(pv.records).flatMap((o) => o.conflicts).sort()).toEqual([...conflicts].sort());
    expect(await counts(C.orgId)).toEqual(before);

    // A menu that is not empty is refused too (the import never mixes into the restaurant's own menu).
    const D = await restaurant("D");
    const cat = await prisma.menuCategory.create({ data: { organizationId: D.orgId, name: "My dishes" } });
    await prisma.menuItem.create({ data: { organizationId: D.orgId, categoryId: cat.id, name: "My dosa", price: 90, taxPct: 5 } });
    const beforeD = await counts(D.orgId);
    const refused = await post(D);
    expect(refused.status).toBe(409);
    expect(refused.json.error.message).toMatch(/only imported into an empty menu/);
    expect(await counts(D.orgId)).toEqual(beforeD);
  }, 180_000);

  it("opening stock that cannot be posted as counted is reported, never overwritten; a later run posts the rest", async () => {
    const E = await restaurant("E");
    const ctx = await E.ctx();
    // The menu and recipes commit, then posting the opening stock fails (e.g. the disk filled up between the two steps).
    flags.failOpeningStock = true;
    const first = await importCodersCafeData(ctx, { outletId: E.outletId }, prisma);
    flags.failOpeningStock = false;
    expect(first.imported).toBe(true);
    expect(first.report.records.openingStock).toMatchObject({ created: 0, skipped: 0, conflicts: [] });
    expect(first.report.records.openingStock.failed).toHaveLength(EXPECTED.openingStock);
    expect(first.report.records.openingStock.failed[0]).toMatch(/disk full \(injected\)/);
    expect(await prisma.inventoryLedger.count({ where: { organizationId: E.orgId } })).toBe(0);

    // Meanwhile the café sells chicken wings (approved recipe): wings now have stock movements here.
    const wingsDish = plan.items.find((i) => i.recipe.status === "APPROVED" && i.recipe.lines.some((l) => l.key === "chk_wings"))!;
    const item = await prisma.menuItem.findFirstOrThrow({ where: { organizationId: E.orgId, name: wingsDish.name } });
    const order = await placeOrder(ctx, { outletId: E.outletId, channel: "TAKEAWAY", submit: true, idempotencyKey: `f1-${RUN}`, items: [{ menuItemId: item.id, qty: 1 }] });
    const fresh = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    await verifyPayment(ctx, (await createPayment(ctx, order.id, { method: "CASH", amount: num(fresh.total), idempotencyKey: `f1-pay-${RUN}` })).id);
    const wings = await prisma.material.findFirstOrThrow({ where: { organizationId: E.orgId, sku: "CC-chk_wings" } });
    const wingRows = await prisma.inventoryLedger.findMany({ where: { materialId: wings.id } });
    expect(wingRows.map((r) => r.txnType)).toEqual(["SALE_CONSUMPTION"]);

    // The Menu-screen import again: nothing re-created; 10 materials get their opening stock; wings are reported, not posted.
    const res = await post({ outletId: E.outletId, owner: E.owner });
    expect(res.status).toBe(200);
    const stock = (res.json.data as { report: Report }).report.records.openingStock;
    expect(stock).toMatchObject({ created: EXPECTED.openingStock - 1, skipped: 0, failed: [] });
    expect(stock.conflicts).toEqual(["Chicken wings (split) 28 kg: \"Chicken wings (split)\" already has stock movements at this outlet; use a stock adjustment or a stock count"]);
    expect(await prisma.inventoryLedger.findMany({ where: { materialId: wings.id } })).toHaveLength(1); // only the sale
    // And once more: the ten are replays, the conflict stays reported, nothing new is written.
    const ledgerBefore = await prisma.inventoryLedger.count({ where: { organizationId: E.orgId } });
    const again = ((await post({ outletId: E.outletId, owner: E.owner })).json.data as { report: Report }).report.records.openingStock;
    expect(again).toMatchObject({ created: 0, skipped: EXPECTED.openingStock - 1, failed: [] });
    expect(again.conflicts).toHaveLength(1);
    expect(await prisma.inventoryLedger.count({ where: { organizationId: E.orgId } })).toBe(ledgerBefore);
  }, 240_000);
});

describe("F1: who and where", () => {
  it("the hosted edition has no such endpoint (one café's private data is never offered to other restaurants)", async () => {
    const H = await restaurant("H");
    vi.stubEnv("AHAROS_DESKTOP", "0");
    for (const res of [await preview(H), await post(H)]) {
      expect(res.status).toBe(404);
      expect(res.json.error.message).toBe("Unknown endpoint");
    }
    expect(await prisma.menuItem.count({ where: { organizationId: H.orgId } })).toBe(0);
  });

  it.skipIf(!desktopEngine)("only an organization-wide owner may import: a cashier and an outlet manager are refused, nothing written", async () => {
    const R = await restaurant("R");
    const cashier = await R.person("CASHIER", R.outletId);
    const manager = await R.person("MANAGER", R.outletId);
    for (const who of [cashier, manager]) {
      expect((await call(Menu, "POST", "starter", { session: who.session, body: { outletId: R.outletId } })).status).toBe(403);
      expect((await call(Menu, "GET", `starter?outletId=${R.outletId}`, { session: who.session })).status).toBe(403);
    }
    expect(await prisma.menuItem.count({ where: { organizationId: R.orgId } })).toBe(0);
  });
});
