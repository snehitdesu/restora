/**
 * Recipe import (setup / onboarding).
 *
 * Takes recipes keyed by MENU ITEM name with ingredients keyed by material
 * name and unit code, resolves them inside the caller's organization, and
 * creates each one through the existing recipe service `createRecipe`
 * (recipe.ts): a MENU_ITEM recipe with version 1 as a DRAFT. Nothing is ever
 * approved here; approval stays the separate recipe.approve step
 * (approveRecipeVersion), which also re-validates units and cycles.
 *
 * - All-or-nothing: every recipe and ingredient is resolved (menu item,
 *   material, unit, unit conversion) before any write, and all recipes are
 *   created in ONE runInTx transaction.
 * - Unknown, ambiguous (two materials with the same name) or inactive
 *   materials, unknown units and unconvertible units reject the import, with
 *   every problem listed.
 * - Retry policy: a menu item has at most one recipe (Recipe.menuItemId is
 *   unique), so re-importing a recipe that already exists is REFUSED (use a
 *   new recipe version to change it); nothing is duplicated.
 */
import { z } from "zod";
import { D } from "@/domain/money";
import { ValidationError, type AccessContext } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { prisma } from "@/server/db/client";
import { runInTx, type Client } from "@/server/services/_workflow";
import { convertToBase, createRecipe } from "@/server/services/recipe";

export interface RecipeImportIngredient {
  ingredientName: string;
  qty: number;
  unit: string; // unit code, e.g. "g"
  wastagePct?: number;
}

export interface RecipeImportItem {
  itemName: string; // the menu item this recipe makes
  yieldQty: number;
  yieldUnit?: string; // unit code; when given it must exist in the organization
  description?: string; // stored as the version's notes
  foodCost?: number; // source estimate, kept in the notes only (cost is computed from ingredients)
  estimated?: boolean; // quantities are estimates: approval is blocked until confirmed
  ingredients: RecipeImportIngredient[];
}

export interface RecipeImportRowError {
  row: number;
  itemName: string;
  error: string;
}

export interface RecipeImportResult {
  summary: { valid: number; invalid: number; duplicates: number };
  valid: RecipeImportItem[];
  invalid: RecipeImportRowError[];
  duplicates: { itemName: string; count: number }[];
}

/** Kept for importReconciliation.ts. */
export interface RecipeImportReport {
  sourceCount: number;
  importedCount: number;
  duplicatesFound: number;
  validationErrors: number;
  itemsWithMissingRecipes: string[];
  itemsWithMissingIngredients: { itemName: string; missingIngredients: string[] }[];
  importedRecipes: { itemName: string; recipeId: string; versionId: string; status: string }[];
}

export const MAX_RECIPES_PER_IMPORT = 200;
const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Format validation (no database access). Each menu item may appear once per import. */
export function validateRecipeImport(items: unknown[]): RecipeImportResult {
  const invalid: RecipeImportRowError[] = [];
  const candidates: Array<{ row: number; item: RecipeImportItem }> = [];
  const byName = new Map<string, { name: string; rows: number[] }>();

  items.forEach((raw, idx) => {
    const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const row = idx + 1;
    const errors: string[] = [];
    const itemName = text(r.itemName);
    if (!itemName) errors.push("itemName is required");
    if (!isNum(r.yieldQty) || r.yieldQty <= 0) errors.push("yieldQty must be positive");
    if (r.yieldUnit !== undefined && r.yieldUnit !== null && !text(r.yieldUnit)) errors.push("yieldUnit must be a unit code");
    if (r.foodCost !== undefined && (!isNum(r.foodCost) || r.foodCost < 0)) errors.push("foodCost must be a non-negative number");
    if (r.estimated !== undefined && typeof r.estimated !== "boolean") errors.push("estimated must be true or false");
    const ingredients = Array.isArray(r.ingredients) ? r.ingredients : [];
    if (ingredients.length === 0) errors.push("at least one ingredient is required");
    if (ingredients.length > 200) errors.push("at most 200 ingredients per recipe");
    const seenIng = new Set<string>();
    const parsed: RecipeImportIngredient[] = [];
    ingredients.forEach((rawIng, i) => {
      const ing = (rawIng && typeof rawIng === "object" ? rawIng : {}) as Record<string, unknown>;
      const n = i + 1;
      const name = text(ing.ingredientName);
      const unit = text(ing.unit);
      if (!name) errors.push(`ingredient ${n}: name is required`);
      if (!isNum(ing.qty) || ing.qty <= 0) errors.push(`ingredient ${n}: qty must be positive`);
      if (!unit) errors.push(`ingredient ${n}: unit is required`);
      if (ing.wastagePct !== undefined && (!isNum(ing.wastagePct) || ing.wastagePct < 0 || ing.wastagePct > 100)) errors.push(`ingredient ${n}: wastagePct must be between 0 and 100`);
      if (name) {
        if (seenIng.has(norm(name))) errors.push(`ingredient ${n}: "${name}" is listed twice in this recipe`);
        seenIng.add(norm(name));
      }
      parsed.push({ ingredientName: name, qty: ing.qty as number, unit, ...(isNum(ing.wastagePct) ? { wastagePct: ing.wastagePct } : {}) });
    });

    if (errors.length) {
      invalid.push({ row, itemName: itemName || `Row ${row}`, error: errors.join("; ") });
      return;
    }
    const seen = byName.get(norm(itemName)) ?? { name: itemName, rows: [] };
    seen.rows.push(row);
    byName.set(norm(itemName), seen);
    candidates.push({
      row,
      item: {
        itemName,
        yieldQty: r.yieldQty as number,
        ...(text(r.yieldUnit) ? { yieldUnit: text(r.yieldUnit) } : {}),
        ...(text(r.description) ? { description: text(r.description) } : {}),
        ...(isNum(r.foodCost) ? { foodCost: r.foodCost } : {}),
        ...(typeof r.estimated === "boolean" ? { estimated: r.estimated } : {}),
        ingredients: parsed,
      },
    });
  });

  const duplicates = [...byName.values()].filter((d) => d.rows.length > 1).map((d) => ({ itemName: d.name, count: d.rows.length, rows: d.rows }));
  const dupRows = new Set(duplicates.flatMap((d) => d.rows));
  const valid: RecipeImportItem[] = [];
  for (const c of candidates) {
    if (dupRows.has(c.row)) invalid.push({ row: c.row, itemName: c.item.itemName, error: "duplicate: this menu item has more than one recipe in the import" });
    else valid.push(c.item);
  }
  invalid.sort((a, b) => a.row - b.row);
  return {
    summary: { valid: valid.length, invalid: invalid.length, duplicates: duplicates.length },
    valid,
    invalid,
    duplicates: duplicates.map(({ itemName, count }) => ({ itemName, count })),
  };
}

const importInput = z.object({ recipes: z.array(z.unknown()).min(1, "Add at least one recipe").max(MAX_RECIPES_PER_IMPORT) });

export interface RecipeImportOutcome {
  importedCount: number;
  recipes: Array<{ itemName: string; menuItemId: string; recipeId: string; versionId: string; status: "DRAFT"; lines: number; estimated: boolean }>;
}

/**
 * Import recipes as DRAFT versions, all-or-nothing. Needs org-wide
 * recipe.manage (recipes are organization-wide). Throws ValidationError (422)
 * with `details.errors` listing every problem; nothing is written then.
 */
export async function importRecipes(ctx: AccessContext, input: unknown, db: Client = prisma): Promise<RecipeImportOutcome> {
  // Catalogue scope (rbac.ts): an organization-wide role, or recipe.manage at every active outlet. Imported versions
  // are DRAFTs; making one the production recipe stays recipe.approve (the Owner).
  assertCan(ctx, "recipe.manage");
  const { recipes } = importInput.parse(input);
  const format = validateRecipeImport(recipes);
  if (format.invalid.length) {
    throw new ValidationError(`Recipe import rejected: ${format.invalid.length} invalid recipe(s); nothing was imported`, { errors: format.invalid });
  }

  return runInTx(db, async (tx) => {
    const organizationId = ctx.organizationId;
    const [menuItems, materials, units] = await Promise.all([
      tx.menuItem.findMany({ where: { organizationId }, select: { id: true, name: true, recipe: { select: { id: true } } } }),
      tx.material.findMany({ where: { organizationId }, select: { id: true, name: true, active: true } }),
      tx.unit.findMany({ where: { organizationId }, select: { id: true, code: true, active: true } }),
    ]);
    const group = <T extends { name: string }>(rows: T[]) => {
      const m = new Map<string, T[]>();
      for (const r of rows) m.set(norm(r.name), [...(m.get(norm(r.name)) ?? []), r]);
      return m;
    };
    const itemsByName = group(menuItems);
    const materialsByName = group(materials);
    const unitByCode = (code: string) => {
      const exact = units.filter((u) => u.code === code);
      const hits = exact.length ? exact : units.filter((u) => u.code.toLowerCase() === code.toLowerCase());
      if (hits.length !== 1) return { error: hits.length ? `ambiguous unit "${code}"` : `unit "${code}" not found` };
      if (!hits[0].active) return { error: `unit "${code}" is inactive` };
      return { id: hits[0].id };
    };

    const errors: RecipeImportRowError[] = [];
    const plans: Array<{ item: RecipeImportItem; menuItemId: string; yieldUnitId?: string; lines: Array<{ componentType: "MATERIAL"; materialId: string; qty: number; unitId: string; wastagePct?: number }> }> = [];
    for (const [idx, item] of format.valid.entries()) {
      const problems: string[] = [];
      const menuHits = itemsByName.get(norm(item.itemName)) ?? [];
      if (menuHits.length === 0) problems.push("menu item not found (import the menu first)");
      else if (menuHits[0].recipe) problems.push("this menu item already has a recipe; change it with a new recipe version");
      let yieldUnitId: string | undefined;
      if (item.yieldUnit) {
        const u = unitByCode(item.yieldUnit);
        if ("error" in u) problems.push(`yield ${u.error}`);
        else yieldUnitId = u.id;
      }
      const lines: (typeof plans)[number]["lines"] = [];
      for (const ing of item.ingredients) {
        const hits = materialsByName.get(norm(ing.ingredientName)) ?? [];
        if (hits.length === 0) { problems.push(`"${ing.ingredientName}": material not found in inventory`); continue; }
        if (hits.length > 1) { problems.push(`"${ing.ingredientName}": ambiguous, more than one material has this name`); continue; }
        if (!hits[0].active) { problems.push(`"${ing.ingredientName}": material is inactive`); continue; }
        const u = unitByCode(ing.unit);
        if ("error" in u) { problems.push(`"${ing.ingredientName}": ${u.error}`); continue; }
        try {
          await convertToBase(tx, ctx, hits[0].id, D(1), u.id);
        } catch (e) {
          if (!(e instanceof ValidationError)) throw e;
          problems.push(`"${ing.ingredientName}": unit "${ing.unit}" cannot be converted to the material's base unit`);
          continue;
        }
        lines.push({ componentType: "MATERIAL", materialId: hits[0].id, qty: ing.qty, unitId: u.id, ...(ing.wastagePct !== undefined ? { wastagePct: ing.wastagePct } : {}) });
      }
      if (problems.length) errors.push({ row: idx + 1, itemName: item.itemName, error: problems.join("; ") });
      else plans.push({ item, menuItemId: menuHits[0].id, yieldUnitId, lines });
    }
    if (errors.length) {
      throw new ValidationError(`Recipe import rejected: ${errors.length} recipe(s) could not be resolved; nothing was imported`, { errors });
    }

    const out: RecipeImportOutcome["recipes"] = [];
    for (const p of plans) {
      const notes = [p.item.description, p.item.foodCost !== undefined ? `Source food cost estimate: ${p.item.foodCost}` : undefined].filter(Boolean).join("\n") || undefined;
      // Joins this transaction: a failure on any recipe rolls back every recipe of the import.
      const { recipe, version } = await createRecipe(ctx, {
        name: p.item.itemName, outputType: "MENU_ITEM", menuItemId: p.menuItemId,
        yieldQty: p.item.yieldQty, yieldUnitId: p.yieldUnitId, estimated: p.item.estimated ?? false, notes, lines: p.lines,
      }, tx);
      out.push({ itemName: p.item.itemName, menuItemId: p.menuItemId, recipeId: recipe.id, versionId: version.id, status: "DRAFT", lines: p.lines.length, estimated: version.estimated });
    }
    return { importedCount: out.length, recipes: out };
  });
}
