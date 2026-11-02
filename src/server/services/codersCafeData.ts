/**
 * Coders' Cafe restaurant data — the owner's own menu, recipes, ingredients, packaging,
 * suppliers and opening stock — imported into a NEW restaurant on first run
 * (desktop/runtime/firstRun.ts).
 *
 * Source: prisma/coders-cafe/source/coders_cafe_recipes.json (the owner's file, 116 menu
 * entries / 149 priced lines, 43 batch recipes, 120 ingredients) with the corrections and
 * decisions in prisma/coders-cafe/source/review.ts, each of which names its source.
 *
 * Shape in RESTORA:
 *  - every priced line is one menu item (a size is "Classic Fries (Medium)"): the file gives
 *    each size its own component list, which one recipe + a variant factor cannot reproduce exactly;
 *  - every batch preparation is a SUB_RECIPE (not held as stock), so a sale deducts raw ingredients;
 *  - packaging is part of each dish's recipe (the owner's rules apply to every order);
 *  - only recipes the chef marked OK are APPROVED (a dish also needs all of its batch recipes
 *    approved); the rest are DRAFT with the reason in the version notes, and deduct no stock
 *    until the chef approves them in Recipes.
 *
 * Safety: one transaction for everything but opening stock (all or nothing); refuses a
 * restaurant that already has a menu; a second run after success changes nothing; opening
 * stock is posted through recordOpeningStock (one ledger row per material, replay-safe).
 * Bulk inserts mirror the starter importer (services/starterMenu.ts): a service call per row
 * would exceed the interactive-transaction limit.
 */
import { randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { AccessContext } from "@/server/db/scope";
import { ConflictError, ForbiddenError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { D, money } from "@/domain/money";
import { runInTx } from "@/server/services/_workflow";
import { newTableQrToken } from "@/server/qr/tableToken";
import { menuSize, STARTER_TABLE_CODES } from "@/server/services/starterMenu";
import { recordOpeningStock } from "@/server/services/inventory";
import sourceFile from "../../../prisma/coders-cafe/source/coders_cafe_recipes.json";
import * as review from "../../../prisma/coders-cafe/source/review";

type Client = PrismaClient | Prisma.TransactionClient;

// ---------------- source file shape ----------------
type SrcIngredient = { id: string; name: string; category: string; buy_unit: string; price_per_buy_unit: number; recipe_unit: string };
type SrcPrep = { id: string; name: string; yield: number; unit: string; storage?: string; ingredients: Array<{ ingredient_id: string; qty: number }>; method?: string[] };
type SrcComponent = { type: "prep" | "ingredient"; id: string; qty: number };
type SrcMenu = { sno: number; category: string; name: string; veg: boolean; method?: string[]; plating?: string; variants: Array<{ size: string; price: number; components: SrcComponent[] }> };
type SourceFile = { meta: { prices_as_of: string }; ingredients: SrcIngredient[]; preps: SrcPrep[]; menu: SrcMenu[] };
const SOURCE = sourceFile as unknown as SourceFile;

// ---------------- plan ----------------
export type UnitCode = "g" | "kg" | "ml" | "L" | "pc" | "shot";
export const UNITS: Array<{ code: UnitCode; name: string; kind: "WEIGHT" | "VOLUME" | "COUNT" }> = [
  { code: "g", name: "Gram", kind: "WEIGHT" },
  { code: "kg", name: "Kilogram", kind: "WEIGHT" },
  { code: "ml", name: "Millilitre", kind: "VOLUME" },
  { code: "L", name: "Litre", kind: "VOLUME" },
  { code: "pc", name: "Piece", kind: "COUNT" },
  { code: "shot", name: "Shot", kind: "COUNT" },
];
const CONVERSIONS: Array<{ from: UnitCode; to: UnitCode; factor: number }> = [
  { from: "kg", to: "g", factor: 1000 },
  { from: "L", to: "ml", factor: 1000 },
];
export const PACKAGING_CATEGORY = "Packaging & disposables";
export const PREPARED_CATEGORY = "Prepared (batch recipes)";
/** Present once the import has committed; the second run skips straight to opening stock. */
export const IMPORT_MARKER_SKU = "CC-chk_skin";

export type PlanMaterial = { key: string; sku: string; name: string; category: string; baseUnit: UnitCode; purchaseUnit: UnitCode | null; source: "file" | "chef" | "packaging" | "prepared" };
export type PlanLine = { kind: "MATERIAL" | "SUB_RECIPE"; key: string; qty: number; unit: UnitCode };
export type PlanRecipe = { key: string; name: string; status: "APPROVED" | "DRAFT"; notes: string[]; yieldQty: number; yieldUnit: UnitCode | null; lines: PlanLine[] };
export type PlanItem = { key: string; sno: number; name: string; category: string; price: number; isVeg: boolean; recipe: PlanRecipe };
export type CafePlan = { materials: PlanMaterial[]; preps: PlanRecipe[]; items: PlanItem[]; categories: string[] };

const unitOf = (u: string): UnitCode => {
  if (!UNITS.some((x) => x.code === u)) throw new ValidationError(`Unknown unit "${u}" in the Coders' Cafe source`);
  return u as UnitCode;
};
const SIZE_LABEL: Record<string, string> = { R: "Regular", M: "Medium", L: "Large" };
const sizeName = (size: string) => SIZE_LABEL[size] ?? size.replace(/\bPC\b/, "Pc");
const describe = (r: review.Review) =>
  `${r.status === "OK" ? "Chef OK" : r.status === "X" ? "Chef marked X (recipe needs changing)" : r.status === "AMBIGUOUS" ? "Unclear handwritten change" : "Not reviewed by the chef"} — ${r.source}${r.note ? `. ${r.note}` : ""}`;

/** Apply the chef's edits to a component list; every edit must hit something (a typo in review.ts fails loudly). */
function applyEdits<T extends { id: string }>(where: string, lines: T[], edits: review.ChefEdit[] | undefined, rename: (l: T, to: string) => T): T[] {
  let out = lines;
  for (const e of edits ?? []) {
    if (!out.some((l) => l.id === e.id)) throw new ValidationError(`${where}: chef edit refers to "${e.id}", which is not in the recipe`);
    out = e.op === "remove" ? out.filter((l) => l.id !== e.id) : out.map((l) => (l.id === e.id ? rename(l, e.with) : l));
  }
  return out;
}

/** The whole import as data, validated against the source. Pure: no database. */
export function buildCodersCafePlan(src: SourceFile = SOURCE): CafePlan {
  const ingredients = new Map(src.ingredients.map((i) => [i.id, i]));
  const extra = new Map(review.EXTRA_INGREDIENTS.map((i) => [i.id as string, i]));
  const preps = new Map(src.preps.map((p) => [p.id, p]));
  const baseUnitOf = (id: string): UnitCode => {
    const i = ingredients.get(id) ?? extra.get(id);
    if (i) return unitOf(i.recipe_unit);
    if (id.startsWith("pk_")) return "pc";
    throw new ValidationError(`Unknown ingredient "${id}"`);
  };

  for (const k of Object.keys(review.PREP_REVIEW)) if (!preps.has(k)) throw new ValidationError(`review.ts: no batch recipe "${k}"`);
  for (const p of src.preps) if (!review.PREP_REVIEW[p.id]) throw new ValidationError(`review.ts: batch recipe "${p.id}" has no review entry`);
  for (const k of Object.keys(review.DISH_REVIEW)) if (!src.menu.some((m) => m.sno === Number(k))) throw new ValidationError(`review.ts: no menu entry ${k}`);
  for (const m of src.menu) if (!review.DISH_REVIEW[m.sno]) throw new ValidationError(`review.ts: menu entry ${m.sno} has no review entry`);
  for (const k of Object.keys(review.PRICE_OVERRIDES)) if (!src.menu.some((m) => m.sno === Number(k))) throw new ValidationError(`review.ts: price override for unknown entry ${k}`);

  const materials: PlanMaterial[] = [
    ...src.ingredients.map((i) => ({ key: i.id, sku: `CC-${i.id}`, name: i.name, category: i.category, baseUnit: unitOf(i.recipe_unit), purchaseUnit: i.buy_unit === i.recipe_unit ? null : unitOf(i.buy_unit), source: "file" as const })),
    ...review.EXTRA_INGREDIENTS.map((i) => ({ key: i.id, sku: `CC-${i.id}`, name: i.name, category: i.category, baseUnit: unitOf(i.recipe_unit), purchaseUnit: unitOf(i.buy_unit), source: "chef" as const })),
    ...review.PACKAGING.map((p) => ({ key: p.id, sku: `CC-${p.id}`, name: p.name, category: PACKAGING_CATEGORY, baseUnit: "pc" as const, purchaseUnit: null, source: "packaging" as const })),
    // A batch recipe's output (RESTORA needs one per SUB_RECIPE); not stocked, so sales never draw on it.
    ...src.preps.map((p) => ({ key: `prep:${p.id}`, sku: `CC-prep-${p.id}`, name: p.name, category: PREPARED_CATEGORY, baseUnit: unitOf(p.unit), purchaseUnit: null, source: "prepared" as const })),
  ];

  const planPreps: PlanRecipe[] = src.preps.map((p) => {
    const r = review.PREP_REVIEW[p.id];
    const comps = applyEdits(`Batch recipe ${p.id}`, p.ingredients.map((l) => ({ id: l.ingredient_id, qty: l.qty })), r.edits, (l, to) => ({ ...l, id: to }));
    const lines: PlanLine[] = comps.map((c) => ({ kind: "MATERIAL", key: c.id, qty: c.qty, unit: baseUnitOf(c.id) }));
    const notes = [describe(r), ...(r.edits ?? []).map((e) => (e.op === "remove" ? `Removed ${e.id} (chef struck it)` : `${e.id} replaced by ${e.with} (chef's correction)`))];
    return { key: p.id, name: p.name, status: r.status === "OK" ? "APPROVED" : "DRAFT", notes, yieldQty: p.yield, yieldUnit: unitOf(p.unit), lines };
  });
  const prepStatus = new Map(planPreps.map((p) => [p.key, p.status]));

  const items: PlanItem[] = [];
  for (const m of src.menu) {
    const r = review.DISH_REVIEW[m.sno];
    const override = review.PRICE_OVERRIDES[m.sno];
    if (override && m.variants.length !== 1) throw new ValidationError(`Price override for ${m.sno} needs a single-size entry`);
    const isAddOn = (review.ADD_ON_CATEGORIES as readonly string[]).includes(m.category);
    for (const v of m.variants) {
      const comps = applyEdits(`Menu entry ${m.sno} ${v.size}`, v.components, r.edits, (l, to) => ({ ...l, id: to }));
      const lines: PlanLine[] = comps.map((c) => {
        if (c.type === "prep") {
          const p = preps.get(c.id);
          if (!p) throw new ValidationError(`Menu entry ${m.sno}: unknown batch recipe "${c.id}"`);
          return { kind: "SUB_RECIPE", key: c.id, qty: c.qty, unit: unitOf(p.unit) };
        }
        return { kind: "MATERIAL", key: c.id, qty: c.qty, unit: baseUnitOf(c.id) };
      });
      if (!isAddOn) for (const p of review.PACKAGING_PER_ITEM) lines.push({ kind: "MATERIAL", key: p.id, qty: p.qty, unit: "pc" });
      if (m.category === review.PIZZA_CATEGORY) for (const p of review.PACKAGING_PER_PIZZA) lines.push({ kind: "MATERIAL", key: p.id, qty: p.qty, unit: "pc" });
      const blockedBy = [...new Set(comps.filter((c) => c.type === "prep" && prepStatus.get(c.id) !== "APPROVED").map((c) => c.id))];
      const notes = [
        describe(r),
        ...(r.edits ?? []).map((e) => (e.op === "remove" ? `Removed ${e.id} (chef struck it)` : `${e.id} replaced by ${e.with}`)),
        ...(blockedBy.length ? [`Waits for batch recipe approval: ${blockedBy.join(", ")}`] : []),
        ...(override ? [`Price ${override.price} from the menu board (${override.source})`] : []),
        ...(isAddOn ? [] : ["Packaging per owner rules: 2 tissues, 1 spoon, 1 fork" + (m.category === review.PIZZA_CATEGORY ? ", 2 oregano + 2 chilli-flake sachets" : "")]),
      ];
      const name = m.variants.length > 1 ? `${m.name} (${sizeName(v.size)})` : m.name;
      const status = r.status === "OK" && blockedBy.length === 0 ? "APPROVED" : "DRAFT";
      items.push({ key: `${m.sno}:${v.size}`, sno: m.sno, name, category: m.category, price: override?.price ?? v.price, isVeg: m.veg, recipe: { key: `${m.sno}:${v.size}`, name, status, notes, yieldQty: 1, yieldUnit: null, lines } });
    }
  }
  const names = items.map((i) => i.name);
  if (new Set(names).size !== names.length) throw new ValidationError("Two Coders' Cafe menu items would share a name");
  return { materials, preps: planPreps, items, categories: [...new Set(src.menu.map((m) => m.category))] };
}

// ---------------- import ----------------
export type CafeImportResult = {
  imported: boolean;
  materials: number;
  batchRecipes: { approved: number; draft: number };
  menuItems: number;
  dishRecipes: { approved: number; draft: number };
  vendors: number;
  tablesCreated: string[];
  openingStock: { posted: number; replayed: number };
};

function newId(): string {
  return randomBytes(16).toString("hex");
}
async function insertMany<T>(rows: T[], write: (data: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < rows.length; i += 40) await write(rows.slice(i, i + 40));
}

/** Import (or finish importing) the Coders' Cafe data into this new restaurant. Safe to call again. */
export async function importCodersCafeData(ctx: AccessContext, input: { outletId: string }, db: Client, tokenSource: () => string = newTableQrToken): Promise<CafeImportResult> {
  assertCan(ctx, "menu.manage", input.outletId);
  if (!ctx.isSuperAdmin && !ctx.isOrgWide) throw new ForbiddenError("The Coders' Cafe data is organization-wide; it needs an org-wide owner");
  const plan = buildCodersCafePlan();
  const organizationId = ctx.organizationId;
  const already = await db.material.findFirst({ where: { organizationId, sku: IMPORT_MARKER_SKU }, select: { id: true } });

  let core: Omit<CafeImportResult, "openingStock" | "imported"> = { materials: 0, batchRecipes: { approved: 0, draft: 0 }, menuItems: 0, dishRecipes: { approved: 0, draft: 0 }, vendors: 0, tablesCreated: [] };
  if (!already) {
    core = await runInTx(db, async (tx) => {
      await assertOutletInOrg(tx, ctx, input.outletId);
      if ((await menuSize(tx, organizationId)) > 0) throw new ConflictError("This restaurant already has a menu; the Coders' Cafe data is only imported into a new restaurant");
      const now = new Date();
      const actorId = ctx.userId === "system" ? null : ctx.userId;
      const audits: Prisma.AuditLogCreateManyInput[] = [];
      const audit = (action: string, entityType: string, entityId: string, after: unknown, outletId?: string) =>
        audits.push({ id: newId(), organizationId, outletId: outletId ?? null, actorId, action, entityType, entityId, before: null, after: JSON.stringify(after), createdAt: now });

      // Units (+ kg→g, L→ml).
      const existingUnits = new Map((await tx.unit.findMany({ where: { organizationId }, select: { id: true, code: true } })).map((u) => [u.code, u.id]));
      const unitId = new Map<string, string>(existingUnits);
      const units: Prisma.UnitCreateManyInput[] = [];
      for (const u of UNITS) if (!unitId.has(u.code)) {
        const id = newId();
        unitId.set(u.code, id);
        units.push({ id, organizationId, code: u.code, name: u.name, kind: u.kind, createdAt: now, updatedAt: now });
        audit("CREATE", "Unit", id, u);
      }
      const conversions: Prisma.UnitConversionCreateManyInput[] = CONVERSIONS.map((c) => ({ id: newId(), organizationId, fromUnitId: unitId.get(c.from)!, toUnitId: unitId.get(c.to)!, factor: D(c.factor), createdAt: now }));
      const u = (code: UnitCode | null) => (code ? unitId.get(code)! : null);

      // Material categories + materials.
      const catId = new Map<string, string>();
      const materialCategories: Prisma.MaterialCategoryCreateManyInput[] = [];
      for (const name of [...new Set(plan.materials.map((m) => m.category))]) {
        const id = newId();
        catId.set(name, id);
        materialCategories.push({ id, organizationId, name, createdAt: now, updatedAt: now });
      }
      const materialId = new Map<string, string>();
      const materials: Prisma.MaterialCreateManyInput[] = plan.materials.map((m) => {
        const id = newId();
        materialId.set(m.key, id);
        audit("CREATE", "Material", id, { sku: m.sku, name: m.name, source: m.source });
        return { id, organizationId, sku: m.sku, name: m.name, categoryId: catId.get(m.category)!, baseUnitId: u(m.baseUnit)!, purchaseUnitId: u(m.purchaseUnit), perishable: false, trackBatch: false, active: true, createdById: actorId, createdAt: now, updatedAt: now };
      });

      // Recipes: batch preparations first (dish lines point at them).
      const recipes: Prisma.RecipeCreateManyInput[] = [];
      const versions: Prisma.RecipeVersionCreateManyInput[] = [];
      const lines: Prisma.RecipeLineCreateManyInput[] = [];
      const recipeIdOfPrep = new Map<string, string>();
      const addRecipe = (r: PlanRecipe, outputType: "MENU_ITEM" | "SUB_RECIPE", link: { menuItemId?: string; outputMaterialId?: string }) => {
        const recipeId = newId();
        const versionId = newId();
        recipes.push({ id: recipeId, organizationId, outputType, menuItemId: link.menuItemId ?? null, outputMaterialId: link.outputMaterialId ?? null, stocked: false, name: r.name, active: true, createdById: actorId, createdAt: now, updatedAt: now });
        versions.push({
          id: versionId, organizationId, recipeId, version: 1, status: r.status, effectiveFrom: now, yieldQty: D(r.yieldQty), yieldUnitId: u(r.yieldUnit), servingSize: D(1), overheadPct: D(0), estimated: false,
          notes: r.notes.join("\n"), approvedById: r.status === "APPROVED" ? actorId : null, approvedAt: r.status === "APPROVED" ? now : null, createdById: actorId, createdAt: now,
        });
        r.lines.forEach((l, i) => {
          const target = l.kind === "MATERIAL" ? materialId.get(l.key) : recipeIdOfPrep.get(l.key);
          if (!target) throw new ValidationError(`${r.name}: ${l.kind} "${l.key}" was not created`);
          lines.push({ id: newId(), organizationId, recipeVersionId: versionId, componentType: l.kind, materialId: l.kind === "MATERIAL" ? target : null, subRecipeId: l.kind === "SUB_RECIPE" ? target : null, qty: D(l.qty), unitId: u(l.unit), wastagePct: D(0), sortOrder: i });
        });
        audit("RECIPE_CHANGE", "Recipe", recipeId, { name: r.name, outputType, versionId, estimated: false, source: "Coders' Cafe data" });
        if (r.status === "APPROVED") audit("APPROVE", "RecipeVersion", versionId, { status: "APPROVED", reviewedBy: "chef (printed manual)" });
        return recipeId;
      };
      for (const p of plan.preps) recipeIdOfPrep.set(p.key, addRecipe(p, "SUB_RECIPE", { outputMaterialId: materialId.get(`prep:${p.key}`)! }));

      // Menu categories, items and their recipes.
      const categoryId = new Map<string, string>();
      const categories: Prisma.MenuCategoryCreateManyInput[] = plan.categories.map((name, sortOrder) => {
        const id = newId();
        categoryId.set(name, id);
        audit("CREATE", "MenuCategory", id, { name, sortOrder });
        return { id, organizationId, name, sortOrder, active: true, createdAt: now, updatedAt: now };
      });
      const items: Prisma.MenuItemCreateManyInput[] = plan.items.map((it) => {
        const id = newId();
        audit("CREATE", "MenuItem", id, { name: it.name, price: it.price, taxPct: review.MENU_GST_PCT });
        addRecipe(it.recipe, "MENU_ITEM", { menuItemId: id });
        return { id, organizationId, categoryId: categoryId.get(it.category)!, name: it.name, description: null, price: money(it.price), taxPct: D(review.MENU_GST_PCT), station: "KITCHEN", isVeg: it.isVeg, active: true, soldOut: false, createdById: actorId, createdAt: now, updatedAt: now };
      });

      // Suppliers (PENDING until the owner approves them) and their invoice prices.
      const vendorId = new Map<string, string>();
      const vendors: Prisma.VendorCreateManyInput[] = review.SUPPLIERS.map((s) => {
        const id = newId();
        vendorId.set(s.key, id);
        audit("CREATE", "Vendor", id, { name: s.name, gstin: s.gstin, status: "PENDING" });
        return {
          id, organizationId, name: s.name, companyName: s.companyName, gstin: s.gstin, phone: "phone" in s ? s.phone : null, email: "email" in s ? s.email : null, address: "address" in s ? s.address : null,
          category: s.category, natureOfSupply: "GOODS", creditLimit: money(0), status: "PENDING", active: false, notes: `From ${s.source}`, createdById: actorId, createdAt: now, updatedAt: now,
        };
      });
      const vendorLinks: Prisma.VendorMaterialCreateManyInput[] = review.SUPPLIER_PRICES.map((p) => ({ id: newId(), organizationId, vendorId: vendorId.get(p.supplier)!, materialId: materialId.get(p.id)!, lastRate: money(p.perBase), leadTimeDays: 1, preferred: false, createdAt: now }));

      // Dine-in tables T01–T10 with random QR tokens (as the starter import).
      const existingTables = new Set((await tx.restaurantTable.findMany({ where: { outletId: input.outletId, code: { in: STARTER_TABLE_CODES } }, select: { code: true } })).map((t) => t.code));
      const missing = STARTER_TABLE_CODES.filter((c) => !existingTables.has(c));
      const floors: Prisma.FloorCreateManyInput[] = [];
      const tables: Prisma.RestaurantTableCreateManyInput[] = [];
      if (missing.length) {
        assertCan(ctx, "outlet.manage", input.outletId);
        let floorId = (await tx.floor.findFirst({ where: { outletId: input.outletId }, orderBy: { sortOrder: "asc" }, select: { id: true } }))?.id;
        if (!floorId) {
          floorId = newId();
          floors.push({ id: floorId, organizationId, outletId: input.outletId, name: "Main Floor", sortOrder: 0, createdAt: now });
          audit("CREATE", "Floor", floorId, { name: "Main Floor" }, input.outletId);
        }
        for (const code of missing) {
          const id = newId();
          tables.push({ id, organizationId, outletId: input.outletId, floorId, code, capacity: 4, status: "AVAILABLE", qrToken: tokenSource(), createdAt: now, updatedAt: now });
          audit("CREATE", "RestaurantTable", id, { code, capacity: 4, floorId }, input.outletId);
          audit("UPDATE", "RestaurantTable", id, { qrRotated: true }, input.outletId);
        }
      }

      await insertMany(units, (data) => tx.unit.createMany({ data }));
      await insertMany(conversions, (data) => tx.unitConversion.createMany({ data }));
      await insertMany(materialCategories, (data) => tx.materialCategory.createMany({ data }));
      await insertMany(materials, (data) => tx.material.createMany({ data }));
      await insertMany(categories, (data) => tx.menuCategory.createMany({ data }));
      await insertMany(items, (data) => tx.menuItem.createMany({ data }));
      await insertMany(recipes, (data) => tx.recipe.createMany({ data }));
      await insertMany(versions, (data) => tx.recipeVersion.createMany({ data }));
      await insertMany(lines, (data) => tx.recipeLine.createMany({ data }));
      await insertMany(vendors, (data) => tx.vendor.createMany({ data }));
      await insertMany(vendorLinks, (data) => tx.vendorMaterial.createMany({ data }));
      await insertMany(floors, (data) => tx.floor.createMany({ data }));
      await insertMany(tables, (data) => tx.restaurantTable.createMany({ data }));
      await insertMany(audits, (data) => tx.auditLog.createMany({ data }));

      const count = (rs: PlanRecipe[]) => ({ approved: rs.filter((r) => r.status === "APPROVED").length, draft: rs.filter((r) => r.status === "DRAFT").length });
      return { materials: materials.length, batchRecipes: count(plan.preps), menuItems: items.length, dishRecipes: count(plan.items.map((i) => i.recipe)), vendors: vendors.length, tablesCreated: missing };
    });
  }

  // Opening stock (counted 31/10/26), one ledger row per material; a repeat is a replay, never a second posting.
  const src = new Map(SOURCE.ingredients.map((i) => [i.id, i]));
  const mats = await db.material.findMany({ where: { organizationId, sku: { in: review.OPENING_STOCK.map((l) => `CC-${l.id}`) } }, select: { id: true, sku: true } });
  const units = await db.unit.findMany({ where: { organizationId, code: { in: ["kg", "L"] } }, select: { id: true, code: true } });
  const lines = review.OPENING_STOCK.map((l) => {
    const m = mats.find((x) => x.sku === `CC-${l.id}`);
    const unitId = units.find((x) => x.code === l.unit)?.id;
    if (!m || !unitId) throw new ValidationError(`Opening stock: material ${l.id} or unit ${l.unit} missing`);
    const rate = "rate" in l ? l.rate : src.get(l.id)!.price_per_buy_unit;
    return { materialId: m.id, qty: l.qty, unitId, rate };
  });
  const posted = (await recordOpeningStock(ctx, { outletId: input.outletId, note: `Coders' Cafe stock count ${review.OPENING_STOCK_COUNT_DATE} (owner's stock sheets)`, lines }, db)).lines;
  const replayed = posted.filter((p) => p.replayed).length;
  return { imported: !already, ...core, openingStock: { posted: posted.length - replayed, replayed } };
}
