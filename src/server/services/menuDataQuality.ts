/**
 * Must-do (data): menu data that quietly makes food cost or GST wrong, for the people who run the outlet.
 *  - active dishes with no approved recipe (only once the restaurant uses recipes at all: a café that does not track
 *    stock is not nagged);
 *  - GST rates outside the slabs (0, 5, 12, 18, 28 %);
 *  - ingredients in approved recipes with no cost at this outlet (food cost counts them as free).
 * At most SAMPLE names per check.
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { D } from "@/domain/money";

export const GST_SLABS = [0, 5, 12, 18, 28];
const SAMPLE = 5;

export type DataCheck = { key: "no_recipe" | "odd_gst" | "no_cost"; count: number; names: string[] };
export type MenuDataQuality = { problems: number; checks: DataCheck[] };

export async function menuDataQuality(db: PrismaClient, ctx: AccessContext, outletId: string): Promise<MenuDataQuality> {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  const org = ctx.organizationId;
  const [items, recipes] = await Promise.all([
    db.menuItem.findMany({ where: { organizationId: org, active: true }, select: { name: true, taxPct: true, recipe: { select: { versions: { where: { status: "APPROVED" }, select: { id: true }, take: 1 } } } }, orderBy: { name: "asc" } }),
    db.recipe.count({ where: { organizationId: org } }),
  ]);
  const checks: DataCheck[] = [];
  const add = (key: DataCheck["key"], names: string[]) => { if (names.length) checks.push({ key, count: names.length, names: names.slice(0, SAMPLE) }); };

  if (recipes > 0) add("no_recipe", items.filter((i) => !i.recipe?.versions.length).map((i) => i.name));
  add("odd_gst", items.filter((i) => !GST_SLABS.some((s) => D(i.taxPct).eq(s))).map((i) => i.name));

  const lines = await db.recipeLine.findMany({
    where: { organizationId: org, componentType: "MATERIAL", materialId: { not: null }, recipeVersion: { status: "APPROVED" } },
    select: { materialId: true, material: { select: { name: true } } },
  });
  const materialIds = [...new Set(lines.map((l) => l.materialId!))];
  if (materialIds.length) {
    const costed = await db.outletMaterialCost.findMany({ where: { organizationId: org, outletId, materialId: { in: materialIds }, avgCost: { gt: 0 } }, select: { materialId: true } });
    const has = new Set(costed.map((c) => c.materialId));
    const names = [...new Map(lines.filter((l) => !has.has(l.materialId!)).map((l) => [l.materialId!, l.material?.name ?? "?"])).values()].sort();
    add("no_cost", names);
  }
  return { problems: checks.reduce((a, c) => a + c.count, 0), checks };
}

export const DATA_CHECK_WORDS: Record<DataCheck["key"], string> = {
  no_recipe: "dishes without an approved recipe",
  odd_gst: "dishes with an unusual GST rate",
  no_cost: "recipe ingredients with no cost",
};
