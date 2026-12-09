/**
 * Coders' Cafe restaurant data — the owner's own menu, recipes, ingredients, packaging,
 * suppliers and opening stock — imported into a restaurant whose menu is still empty: by the
 * desktop first run (desktop/runtime/firstRun.ts) or from the Menu screen (POST /api/menu/starter,
 * RESTORA Desktop only; GET previews the same report without writing).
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
 * Safety:
 *  - before anything is written, every planned record is checked against the restaurant (assess). An identical unit,
 *    unit conversion, material category, supplier (same GSTIN) or table that already exists is reused and left
 *    untouched ("skipped"). Anything that would clash — a menu that is not empty, a material or recipe with the same
 *    name or SKU, a unit or conversion that differs, a supplier with another GSTIN — is a conflict, and any conflict
 *    refuses the whole import: nothing is written. An existing record is never changed (`updated` is always 0);
 *  - one transaction for everything but opening stock (all or nothing);
 *  - a second run after success creates nothing ("resume": records still there are skipped, records changed since
 *    are reported and never re-created); only opening stock can still be posted;
 *  - opening stock goes through recordOpeningStock (one ledger row per material, replay-safe): an identical repeat is
 *    skipped, a different value is reported as a conflict and never overwritten;
 *  - every run reports each kind of record (created / updated / skipped / conflicts / failed) and the data's open
 *    questions, which stay as they are (drafts stay drafts, suppliers stay pending).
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
import { STARTER_TABLE_CODES } from "@/server/services/starterMenu";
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

// ---------------- report ----------------
export const IMPORT_KINDS = ["units", "unitConversions", "materialCategories", "materials", "menuCategories", "menuItems", "recipes", "recipeLines", "vendors", "vendorPrices", "floors", "tables", "openingStock"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];
/**
 * One kind of record. created / skipped are counts; every conflict and failure names its record. `updated` is always 0:
 * the import never changes an existing record. In a preview, created = what the import would create.
 */
export type KindOutcome = { planned: number; created: number; updated: number; skipped: number; conflicts: string[]; failed: string[] };
export type CafeImportReport = {
  source: { file: string; sha256: string; pricesAsOf: string; stockCountDate: string };
  /** "import": the data goes into this restaurant now; "resume": it was imported earlier, only opening stock can still be posted. */
  mode: "import" | "resume";
  records: Record<ImportKind, KindOutcome>;
  /** As in the data: only chef-approved recipes (and dishes whose batch recipes are all approved) are approved. */
  recipes: { approved: number; draft: number };
  /** Open questions in the owner's data, not errors: the data stays as it is until the owner / chef / accountant answers them. */
  unresolved: string[];
};

const SOURCE_FILE = "prisma/coders-cafe/source/coders_cafe_recipes.json";
/**
 * Whether this build carries the real reviewed Coders' Cafe files. The Antideploy upload replaces them with invented
 * stand-ins (deploy/antideploy/synthetic, SOURCE_SHA256 all zeros) so the café's records never leave the trusted
 * machines; such a build must never offer the data as if it were real.
 */
export function codersCafeDataBundled(sha256: string = review.SOURCE_SHA256): boolean {
  return /^[0-9a-f]{64}$/.test(sha256) && !/^0+$/.test(sha256);
}
const newOutcomes = () => Object.fromEntries(IMPORT_KINDS.map((k) => [k, { planned: 0, created: 0, updated: 0, skipped: 0, conflicts: [], failed: [] }])) as unknown as Record<ImportKind, KindOutcome>;
export const conflictsOf = (records: Record<ImportKind, KindOutcome>) => IMPORT_KINDS.flatMap((k) => records[k].conflicts);
const lower = (s: string) => s.trim().toLowerCase();
const isImported = async (db: Client, organizationId: string) => Boolean(await db.material.findFirst({ where: { organizationId, sku: IMPORT_MARKER_SKU }, select: { id: true } }));

function guard(ctx: AccessContext, outletId: string) {
  assertCan(ctx, "menu.manage", outletId);
  if (!ctx.isSuperAdmin && !ctx.isOrgWide) throw new ForbiddenError("The Coders' Cafe data is organization-wide; it needs an org-wide owner");
  assertCan(ctx, "inventory.adjust", outletId); // opening stock: refused up front, never after the menu is in
}

/** What already exists and is reused exactly as it is (never changed). */
type Reuse = { unitId: Map<string, string>; conversions: Set<string>; materialCategoryId: Map<string, string>; vendorId: Map<string, string>; tablesKept: string[]; tablesMissing: string[]; floorId: string | null };

/**
 * Every planned record against the restaurant as it is now (read-only). Import mode: what would be created, what is
 * reused (skipped), what conflicts. Resume mode (imported earlier): what is still there (skipped) and what changed or
 * went since the import (a conflict, never re-created). Opening stock is decided when it is posted.
 */
async function assess(db: Client, ctx: AccessContext, outletId: string, plan: CafePlan, mode: "import" | "resume"): Promise<{ records: Record<ImportKind, KindOutcome>; reuse: Reuse }> {
  const organizationId = ctx.organizationId;
  const isImport = mode === "import";
  const r = newOutcomes();
  const planRecipes = [...plan.preps.map((recipe) => ({ recipe, output: "SUB_RECIPE" as const })), ...plan.items.map((i) => ({ recipe: i.recipe, output: "MENU_ITEM" as const }))];
  const materialCategoryNames = [...new Set(plan.materials.map((m) => m.category))];
  r.units.planned = UNITS.length;
  r.unitConversions.planned = CONVERSIONS.length;
  r.materialCategories.planned = materialCategoryNames.length;
  r.materials.planned = plan.materials.length;
  r.menuCategories.planned = plan.categories.length;
  r.menuItems.planned = plan.items.length;
  r.recipes.planned = planRecipes.length;
  r.recipeLines.planned = planRecipes.reduce((a, x) => a + x.recipe.lines.length, 0);
  r.vendors.planned = review.SUPPLIERS.length;
  r.vendorPrices.planned = review.SUPPLIER_PRICES.length;
  r.tables.planned = STARTER_TABLE_CODES.length;
  r.openingStock.planned = review.OPENING_STOCK.length;

  const [units, conversions, materialCategories, materials, menuCategories, menuItems, recipes, vendors, tables, floor] = await Promise.all([
    db.unit.findMany({ where: { organizationId }, select: { id: true, code: true, kind: true } }),
    db.unitConversion.findMany({ where: { organizationId, materialId: null }, select: { fromUnitId: true, toUnitId: true, factor: true } }),
    db.materialCategory.findMany({ where: { organizationId }, select: { id: true, name: true } }),
    db.material.findMany({ where: { organizationId }, select: { id: true, sku: true, name: true } }),
    db.menuCategory.findMany({ where: { organizationId }, select: { name: true } }),
    db.menuItem.findMany({ where: { organizationId }, select: { name: true } }),
    db.recipe.findMany({ where: { organizationId }, select: { name: true, outputType: true, outputMaterialId: true, menuItem: { select: { name: true } } } }),
    db.vendor.findMany({ where: { organizationId }, select: { id: true, name: true, gstin: true } }),
    db.restaurantTable.findMany({ where: { outletId, code: { in: STARTER_TABLE_CODES } }, select: { code: true } }),
    db.floor.findFirst({ where: { outletId }, orderBy: { sortOrder: "asc" }, select: { id: true } }),
  ]);
  const reuse: Reuse = { unitId: new Map(), conversions: new Set(), materialCategoryId: new Map(), vendorId: new Map(), tablesKept: [], tablesMissing: [], floorId: floor?.id ?? null };
  const gone = (what: string) => `${what} is no longer in the restaurant (changed or removed after the import; not re-created)`;

  // Units: an identical one (same code and kind) is reused; another kind under the same code is a conflict.
  for (const u of UNITS) {
    const ex = units.find((x) => x.code === u.code);
    if (!ex) {
      if (isImport) r.units.created++;
      else r.units.conflicts.push(gone(`Unit "${u.code}"`));
    } else if (ex.kind !== u.kind) r.units.conflicts.push(`Unit "${u.code}" exists as ${ex.kind}; this data needs ${u.kind}`);
    else {
      reuse.unitId.set(u.code, ex.id);
      r.units.skipped++;
    }
  }
  // Conversions (no material): an identical one is reused; another factor is a conflict.
  for (const c of CONVERSIONS) {
    const from = units.find((x) => x.code === c.from);
    const to = units.find((x) => x.code === c.to);
    const same = from && to ? conversions.filter((x) => x.fromUnitId === from.id && x.toUnitId === to.id) : [];
    if (!same.length) {
      if (isImport) r.unitConversions.created++;
      else r.unitConversions.conflicts.push(gone(`Conversion 1 ${c.from} = ${c.factor} ${c.to}`));
    } else if (same.some((x) => !D(x.factor).eq(c.factor))) r.unitConversions.conflicts.push(`Conversion ${c.from} → ${c.to} exists with factor ${same.map((x) => D(x.factor).toString()).join(" / ")}; this data needs ${c.factor}`);
    else {
      reuse.conversions.add(`${c.from}>${c.to}`);
      r.unitConversions.skipped++;
    }
  }
  // Material categories are labels: an existing one of the same name is reused.
  for (const name of materialCategoryNames) {
    const ex = materialCategories.find((x) => x.name === name);
    if (ex) {
      reuse.materialCategoryId.set(name, ex.id);
      r.materialCategories.skipped++;
    } else if (isImport) r.materialCategories.created++;
    else r.materialCategories.conflicts.push(gone(`Material category "${name}"`));
  }
  // Materials. Import: a material with the same SKU or name would be a second stock item for the same thing (conflict).
  // Resume: the imported SKU must still be there.
  const bySku = new Map(materials.map((m) => [m.sku, m]));
  const byName = new Map(materials.map((m) => [lower(m.name), m]));
  for (const m of plan.materials) {
    const sku = bySku.get(m.sku);
    if (!isImport) {
      if (sku) r.materials.skipped++;
      else r.materials.conflicts.push(gone(`Material ${m.sku} "${m.name}"`));
      continue;
    }
    const named = byName.get(lower(m.name));
    if (sku) r.materials.conflicts.push(`Material SKU ${m.sku} is already used by "${sku.name}"`);
    else if (named) r.materials.conflicts.push(`A material named "${named.name}" already exists (SKU ${named.sku}); the import would add a second "${m.name}"`);
    else r.materials.created++;
  }
  // Menu. Import: only into an empty menu. Resume: each imported category and item, by name.
  if (isImport) {
    if (menuCategories.length || menuItems.length) r.menuItems.conflicts.push(`The menu already has ${menuItems.length} item(s) in ${menuCategories.length} categor${menuCategories.length === 1 ? "y" : "ies"}; this data is only imported into an empty menu`);
    else {
      r.menuCategories.created = plan.categories.length;
      r.menuItems.created = plan.items.length;
    }
  } else {
    const catNames = new Set(menuCategories.map((c) => c.name));
    const itemNames = new Set(menuItems.map((i) => i.name));
    for (const c of plan.categories) if (catNames.has(c)) r.menuCategories.skipped++; else r.menuCategories.conflicts.push(gone(`Menu category "${c}"`));
    for (const i of plan.items) if (itemNames.has(i.name)) r.menuItems.skipped++; else r.menuItems.conflicts.push(gone(`Menu item "${i.name}"`));
  }
  // Recipes. Import: a recipe of the same name would be confused with the imported one (conflict). Resume: each imported
  // recipe by what it makes (its menu item, or its batch recipe's prepared material).
  const recipeNames = new Map(recipes.map((x) => [lower(x.name), x.name]));
  const dishRecipes = new Set(recipes.filter((x) => x.outputType === "MENU_ITEM" && x.menuItem).map((x) => x.menuItem!.name));
  const batchRecipes = new Set(recipes.filter((x) => x.outputType === "SUB_RECIPE" && x.outputMaterialId).map((x) => x.outputMaterialId!));
  for (const { recipe, output } of planRecipes) {
    if (isImport) {
      const clash = recipeNames.get(lower(recipe.name));
      if (clash) r.recipes.conflicts.push(`A recipe named "${clash}" already exists`);
      else {
        r.recipes.created++;
        r.recipeLines.created += recipe.lines.length;
      }
      continue;
    }
    const there = output === "MENU_ITEM" ? dishRecipes.has(recipe.name) : batchRecipes.has(bySku.get(`CC-prep-${recipe.key}`)?.id ?? "");
    if (there) {
      r.recipes.skipped++;
      r.recipeLines.skipped += recipe.lines.length;
    } else r.recipes.conflicts.push(gone(`Recipe "${recipe.name}"`));
  }
  // Suppliers: the same name with the same GSTIN is the same supplier (reused as it is: its approval is untouched);
  // another GSTIN, or none, is a conflict.
  for (const s of review.SUPPLIERS) {
    const ex = vendors.find((v) => lower(v.name) === lower(s.name));
    if (!ex) {
      if (isImport) r.vendors.created++;
      else r.vendors.conflicts.push(gone(`Supplier "${s.name}"`));
    } else if ((ex.gstin ?? "").trim().toUpperCase() !== s.gstin) r.vendors.conflicts.push(`Supplier "${ex.name}" exists with ${ex.gstin ? `GSTIN ${ex.gstin}` : "no GSTIN"}; the invoices give ${s.gstin}`);
    else {
      reuse.vendorId.set(s.key, ex.id);
      r.vendors.skipped++;
    }
  }
  if (isImport) r.vendorPrices.created = review.SUPPLIER_PRICES.length; // always new: they price the new materials
  else {
    const found = await db.vendorMaterial.count({ where: { organizationId, material: { sku: { in: review.SUPPLIER_PRICES.map((p) => `CC-${p.id}`) } } } });
    r.vendorPrices.skipped = Math.min(found, review.SUPPLIER_PRICES.length);
    if (found < review.SUPPLIER_PRICES.length) r.vendorPrices.conflicts.push(gone(`${review.SUPPLIER_PRICES.length - found} supplier price(s)`));
  }
  // Tables T01–T10: existing ones are kept exactly as they are; a floor is created only when the outlet has none.
  const kept = new Set(tables.map((t) => t.code));
  reuse.tablesKept = STARTER_TABLE_CODES.filter((c) => kept.has(c));
  reuse.tablesMissing = STARTER_TABLE_CODES.filter((c) => !kept.has(c));
  r.tables.skipped = reuse.tablesKept.length;
  if (isImport) {
    r.tables.created = reuse.tablesMissing.length;
    r.floors.planned = reuse.tablesMissing.length ? 1 : 0;
    if (reuse.tablesMissing.length) {
      if (floor) r.floors.skipped = 1;
      else r.floors.created = 1;
    }
  } else for (const c of reuse.tablesMissing) r.tables.conflicts.push(gone(`Table ${c}`));
  return { records: r, reuse };
}

/** The data's open questions, from the data itself (review.ts) and this restaurant's GSTIN. */
async function unresolvedItems(db: Client, ctx: AccessContext, outletId: string, plan: CafePlan): Promise<string[]> {
  const dishes = plan.items.map((i) => i.recipe);
  const drafts = (rs: PlanRecipe[]) => rs.filter((x) => x.status === "DRAFT").length;
  const stockable = plan.materials.filter((m) => m.source !== "prepared").length;
  const noPrice = [...review.PACKAGING.filter((p) => !("unitPrice" in p)).map((p) => p.name), ...review.EXTRA_INGREDIENTS.map((i) => i.name)];
  const outlet = await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId }, select: { gstin: true, organization: { select: { gstin: true, legalName: true } } } });
  const gstin = outlet?.gstin || outlet?.organization.gstin;
  return [
    `${drafts(dishes)} of ${dishes.length} dish recipes and ${drafts(plan.preps)} of ${plan.preps.length} batch recipes are drafts: they deduct no stock until the chef approves them in Recipes (each draft's notes say why).`,
    `${review.SUPPLIERS.length} suppliers (${review.SUPPLIERS.map((s) => s.name).join(", ")}) are pending: buying from them is blocked until the owner approves each one.`,
    `Opening stock covers ${review.OPENING_STOCK.length} of ${stockable} stock materials (count of ${review.OPENING_STOCK_COUNT_DATE}); count the rest before relying on stock levels.`,
    `No unit price for ${noPrice.join(", ")}: food cost leaves them out.`,
    ...(gstin && outlet?.organization.legalName ? [] : [`${gstin ? "No legal name" : "No GSTIN"} is set (to be confirmed by the owner / accountant): bills show the ${review.MENU_GST_PCT} % as "Tax ${review.MENU_GST_PCT}%", and reports keep it as tax without a GSTIN (unclassified).`]),
    ...review.OPEN_QUESTIONS.map((q) => `${q.topic}: ${q.question}`),
  ];
}

async function reportOf(db: Client, ctx: AccessContext, outletId: string, plan: CafePlan, mode: CafeImportReport["mode"], records: Record<ImportKind, KindOutcome>): Promise<CafeImportReport> {
  const all = [...plan.preps, ...plan.items.map((i) => i.recipe)];
  return {
    source: { file: SOURCE_FILE, sha256: review.SOURCE_SHA256, pricesAsOf: SOURCE.meta.prices_as_of, stockCountDate: review.OPENING_STOCK_COUNT_DATE },
    mode,
    records,
    recipes: { approved: all.filter((x) => x.status === "APPROVED").length, draft: all.filter((x) => x.status === "DRAFT").length },
    unresolved: await unresolvedItems(db, ctx, outletId, plan),
  };
}

/** The report an import would produce for this restaurant now, without writing anything. */
export async function previewCodersCafeImport(ctx: AccessContext, input: { outletId: string }, db: Client): Promise<CafeImportReport & { canImport: boolean }> {
  guard(ctx, input.outletId);
  await assertOutletInOrg(db, ctx, input.outletId);
  const plan = buildCodersCafePlan();
  const mode = (await isImported(db, ctx.organizationId)) ? "resume" : "import";
  const { records } = await assess(db, ctx, input.outletId, plan, mode);
  const stock = records.openingStock;
  if (mode === "import") {
    if (!conflictsOf(records).length) stock.created = stock.planned; // new materials: nothing can be posted for them yet
  } else {
    const mats = await db.material.findMany({ where: { organizationId: ctx.organizationId, sku: { in: review.OPENING_STOCK.map((l) => `CC-${l.id}`) } }, select: { id: true, sku: true, name: true } });
    for (const l of review.OPENING_STOCK) {
      const m = mats.find((x) => x.sku === `CC-${l.id}`);
      if (!m) stock.conflicts.push(`CC-${l.id} ${l.qty} ${l.unit}: the material is not in the restaurant`);
      else if (await db.inventoryLedger.findUnique({ where: { sourceRef: `opening:${input.outletId}:${m.id}` }, select: { id: true } })) stock.skipped++;
      else if (await db.inventoryLedger.count({ where: { organizationId: ctx.organizationId, outletId: input.outletId, materialId: m.id } })) stock.conflicts.push(`${m.name} ${l.qty} ${l.unit}: already has stock movements here; use a stock count`);
      else stock.created++;
    }
  }
  const report = await reportOf(db, ctx, input.outletId, plan, mode, records);
  return { ...report, canImport: mode === "resume" || conflictsOf(records).length === 0 };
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
  /** Every kind of record: created / updated (always 0) / skipped / conflicts / failed, and the data's open questions. */
  report: CafeImportReport;
};

function newId(): string {
  return randomBytes(16).toString("hex");
}
async function insertMany<T>(rows: T[], write: (data: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < rows.length; i += 40) await write(rows.slice(i, i + 40));
}

/**
 * Opening stock (counted 31/10/26), one ledger row per material. Normally one transaction; if a line cannot be posted
 * as counted (already posted with other values, or the material already has stock movements here), every other line
 * is posted on its own and that line is reported: nothing is ever overwritten.
 */
async function postOpeningStock(ctx: AccessContext, outletId: string, db: Client, out: KindOutcome, txOptions: ImportTxOptions = {}): Promise<{ posted: number; replayed: number }> {
  const organizationId = ctx.organizationId;
  const src = new Map(SOURCE.ingredients.map((i) => [i.id, i]));
  const mats = await db.material.findMany({ where: { organizationId, sku: { in: review.OPENING_STOCK.map((l) => `CC-${l.id}`) } }, select: { id: true, sku: true, name: true } });
  const units = await db.unit.findMany({ where: { organizationId, code: { in: [...new Set(review.OPENING_STOCK.map((l) => l.unit as string))] } }, select: { id: true, code: true } });
  const lines: Array<{ materialId: string; qty: number; unitId: string; rate: number; label: string }> = [];
  for (const l of review.OPENING_STOCK) {
    const m = mats.find((x) => x.sku === `CC-${l.id}`);
    const unitId = units.find((x) => x.code === l.unit)?.id;
    if (!m || !unitId) out.conflicts.push(`${m?.name ?? `CC-${l.id}`} ${l.qty} ${l.unit}: the material or its unit is not in the restaurant`);
    else lines.push({ materialId: m.id, qty: l.qty, unitId, rate: "rate" in l ? l.rate : src.get(l.id)!.price_per_buy_unit, label: `${m.name} ${l.qty} ${l.unit}` });
  }
  const note = `Coders' Cafe stock count ${review.OPENING_STOCK_COUNT_DATE} (owner's stock sheets)`;
  const post = async (ls: typeof lines) => {
    const r = await recordOpeningStock(ctx, { outletId, note, lines: ls.map((x) => ({ materialId: x.materialId, qty: x.qty, unitId: x.unitId, rate: x.rate })) }, db, txOptions);
    for (const p of r.lines) {
      if (p.replayed) out.skipped++;
      else out.created++;
    }
  };
  if (lines.length) {
    try {
      await post(lines);
    } catch {
      for (const l of lines) {
        try {
          await post([l]);
        } catch (e) {
          const message = ((e as Error)?.message ?? String(e)).replace(new RegExp(`[Mm]aterial ${l.materialId}`, "g"), "this material");
          (e instanceof ValidationError ? out.conflicts : out.failed).push(`${l.label}: ${message}`);
        }
      }
    }
  }
  return { posted: out.created, replayed: out.skipped };
}

/**
 * Import the Coders' Cafe data into this restaurant (or finish an earlier import). Safe to call again: a second run
 * creates nothing. Any conflict with the restaurant's own data refuses the import before anything is written (409; the
 * error's details carry the full report).
 */
/**
 * Transaction limits for the import. Request paths (the desktop first run, the Menu screen, sign-up) use the defaults;
 * only the operator command (services/codersCafeOperatorImport.ts), run from outside the database's region with a
 * round trip per statement, passes a longer `timeoutMs`. All-or-nothing is unchanged.
 */
export type ImportTxOptions = { timeoutMs?: number };

export async function importCodersCafeData(ctx: AccessContext, input: { outletId: string }, db: Client, tokenSource: () => string = newTableQrToken, txOptions: ImportTxOptions = {}): Promise<CafeImportResult> {
  guard(ctx, input.outletId);
  const plan = buildCodersCafePlan();
  const organizationId = ctx.organizationId;
  const already = await isImported(db, organizationId);

  let records: Record<ImportKind, KindOutcome>;
  let core: Omit<CafeImportResult, "openingStock" | "imported" | "report"> = { materials: 0, batchRecipes: { approved: 0, draft: 0 }, menuItems: 0, dishRecipes: { approved: 0, draft: 0 }, vendors: 0, tablesCreated: [] };
  if (already) {
    await assertOutletInOrg(db, ctx, input.outletId);
    records = (await assess(db, ctx, input.outletId, plan, "resume")).records;
  } else {
    ({ records, core } = await runInTx(db, async (tx) => {
      await assertOutletInOrg(tx, ctx, input.outletId);
      const { records, reuse } = await assess(tx, ctx, input.outletId, plan, "import");
      const conflicts = conflictsOf(records);
      if (conflicts.length) {
        const report = await reportOf(tx, ctx, input.outletId, plan, "import", records);
        throw Object.assign(new ConflictError(`The Coders' Cafe data was not imported: ${conflicts.length} conflict${conflicts.length === 1 ? "" : "s"} with this restaurant's own data (${conflicts.slice(0, 3).join("; ")}${conflicts.length > 3 ? "; …" : ""}). Nothing was changed.`), { details: report });
      }
      const now = new Date();
      const actorId = ctx.userId === "system" ? null : ctx.userId;
      const audits: Prisma.AuditLogCreateManyInput[] = [];
      const audit = (action: string, entityType: string, entityId: string, after: unknown, outletId?: string) =>
        audits.push({ id: newId(), organizationId, outletId: outletId ?? null, actorId, action, entityType, entityId, before: null, after: JSON.stringify(after), createdAt: now });

      // Units (+ kg→g, L→ml): identical existing ones are reused.
      const unitId = new Map<string, string>(reuse.unitId);
      const units: Prisma.UnitCreateManyInput[] = [];
      for (const u of UNITS) if (!unitId.has(u.code)) {
        const id = newId();
        unitId.set(u.code, id);
        units.push({ id, organizationId, code: u.code, name: u.name, kind: u.kind, createdAt: now, updatedAt: now });
        audit("CREATE", "Unit", id, u);
      }
      const conversions: Prisma.UnitConversionCreateManyInput[] = CONVERSIONS.filter((c) => !reuse.conversions.has(`${c.from}>${c.to}`)).map((c) => ({ id: newId(), organizationId, fromUnitId: unitId.get(c.from)!, toUnitId: unitId.get(c.to)!, factor: D(c.factor), createdAt: now }));
      const u = (code: UnitCode | null) => (code ? unitId.get(code)! : null);

      // Material categories (existing ones of the same name are reused) + materials.
      const catId = new Map<string, string>(reuse.materialCategoryId);
      const materialCategories: Prisma.MaterialCategoryCreateManyInput[] = [];
      for (const name of [...new Set(plan.materials.map((m) => m.category))]) {
        if (catId.has(name)) continue;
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

      // Suppliers (PENDING until the owner approves them; an identical existing one is reused as it is) and their
      // invoice prices.
      const vendorId = new Map<string, string>(reuse.vendorId);
      const vendors: Prisma.VendorCreateManyInput[] = review.SUPPLIERS.filter((s) => !vendorId.has(s.key)).map((s) => {
        const id = newId();
        vendorId.set(s.key, id);
        audit("CREATE", "Vendor", id, { name: s.name, gstin: s.gstin, status: "PENDING" });
        return {
          id, organizationId, name: s.name, companyName: s.companyName, gstin: s.gstin, phone: "phone" in s ? s.phone : null, email: "email" in s ? s.email : null, address: "address" in s ? s.address : null,
          category: s.category, natureOfSupply: "GOODS", creditLimit: money(0), status: "PENDING", active: false, notes: `From ${s.source}`, createdById: actorId, createdAt: now, updatedAt: now,
        };
      });
      const vendorLinks: Prisma.VendorMaterialCreateManyInput[] = review.SUPPLIER_PRICES.map((p) => ({ id: newId(), organizationId, vendorId: vendorId.get(p.supplier)!, materialId: materialId.get(p.id)!, lastRate: money(p.perBase), leadTimeDays: 1, preferred: false, createdAt: now }));

      // Dine-in tables T01–T10 with random QR tokens (as the starter import); existing ones are kept as they are.
      const missing = reuse.tablesMissing;
      const floors: Prisma.FloorCreateManyInput[] = [];
      const tables: Prisma.RestaurantTableCreateManyInput[] = [];
      if (missing.length) {
        assertCan(ctx, "outlet.manage", input.outletId);
        let floorId = reuse.floorId;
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

      // The report counts what was actually written (the assessment above predicted the same).
      Object.assign(records.units, { created: units.length });
      Object.assign(records.unitConversions, { created: conversions.length });
      Object.assign(records.materialCategories, { created: materialCategories.length });
      Object.assign(records.materials, { created: materials.length });
      Object.assign(records.menuCategories, { created: categories.length });
      Object.assign(records.menuItems, { created: items.length });
      Object.assign(records.recipes, { created: recipes.length });
      Object.assign(records.recipeLines, { created: lines.length });
      Object.assign(records.vendors, { created: vendors.length });
      Object.assign(records.vendorPrices, { created: vendorLinks.length });
      Object.assign(records.floors, { created: floors.length });
      Object.assign(records.tables, { created: tables.length });
      const count = (rs: PlanRecipe[]) => ({ approved: rs.filter((r) => r.status === "APPROVED").length, draft: rs.filter((r) => r.status === "DRAFT").length });
      return { records, core: { materials: materials.length, batchRecipes: count(plan.preps), menuItems: items.length, dishRecipes: count(plan.items.map((i) => i.recipe)), vendors: vendors.length, tablesCreated: missing } };
    }, txOptions));
  }

  const openingStock = await postOpeningStock(ctx, input.outletId, db, records.openingStock, txOptions);
  const report = await reportOf(db, ctx, input.outletId, plan, already ? "resume" : "import", records);
  return { imported: !already, ...core, openingStock, report };
}
