/**
 * Chef data-capture templates for Coders' Cafe, pre-filled from the owner's supplied
 * file so the chef corrects instead of retyping. Staging only: nothing is imported.
 *
 *   node scripts/menu/coders-cafe-chef-templates.mjs <path to coders_cafe_recipes.json>
 *
 * Every supplied quantity, yield, price and storage note goes in a "supplied_*" column
 * (an ESTIMATE, not approved). Every "chef_*" / "approved_*" column is left blank: only
 * the chef fills those, and only rows with chef_approved_by + date may be imported.
 * Writes docs/handover/menu-staging/chef-*.csv.
 */
import fs from "node:fs";
import path from "node:path";

const src = process.argv[2];
if (!src || !fs.existsSync(src)) {
  console.error("usage: node scripts/menu/coders-cafe-chef-templates.mjs <coders_cafe_recipes.json>");
  process.exit(2);
}
const d = JSON.parse(fs.readFileSync(src, "utf8"));
const out = path.join(process.cwd(), "docs", "handover", "menu-staging");
fs.mkdirSync(out, { recursive: true });
const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
const write = (name, cols, rows) => {
  fs.writeFileSync(path.join(out, name), [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n");
  console.log(`${name}: ${rows.length} rows`);
};
const ing = new Map(d.ingredients.map((i) => [i.id, i]));
const prep = new Map(d.preps.map((p) => [p.id, p]));
const label = (type, id) => (type === "prep" ? prep.get(id)?.name : ing.get(id)?.name) ?? `UNKNOWN ${type} ${id}`;
const unitOf = (type, id) => (type === "prep" ? prep.get(id)?.unit : ing.get(id)?.recipe_unit) ?? "";

// 1. Ingredients: what is bought, in what unit, from whom, at what cost; allergens; opening stock.
write("chef-ingredients.csv",
  ["ingredient_id", "supplied_name", "supplied_category", "supplied_buy_unit", "supplied_price_per_buy_unit_inr", "supplied_recipe_unit",
    "chef_name_as_bought", "chef_base_unit", "supplier", "supplier_price_inr", "price_date", "pack_size", "storage", "shelf_life_days", "allergens", "opening_stock_qty", "opening_stock_counted_by", "chef_approved_by", "chef_approved_date"],
  d.ingredients.map((i) => ({ ingredient_id: i.id, supplied_name: i.name, supplied_category: i.category, supplied_buy_unit: i.buy_unit, supplied_price_per_buy_unit_inr: i.price_per_buy_unit, supplied_recipe_unit: i.recipe_unit })));

// 2. Sub-recipes (preps): batch yield, ingredients per batch, losses, storage.
const prepRows = [];
for (const p of d.preps) {
  for (const l of p.ingredients ?? []) {
    prepRows.push({ prep_id: p.id, prep_name: p.name, supplied_batch_yield: p.yield, supplied_yield_unit: p.unit, supplied_storage: p.storage ?? "", component_id: l.ingredient_id ?? l.prep_id, component_type: l.prep_id ? "prep" : "ingredient", component_name: l.prep_id ? label("prep", l.prep_id) : label("ingredient", l.ingredient_id), supplied_qty_estimate: l.qty, supplied_unit: l.prep_id ? unitOf("prep", l.prep_id) : unitOf("ingredient", l.ingredient_id) });
  }
}
write("chef-sub-recipes.csv",
  ["prep_id", "prep_name", "supplied_batch_yield", "supplied_yield_unit", "supplied_storage", "component_type", "component_id", "component_name", "supplied_qty_estimate", "supplied_unit",
    "chef_qty", "chef_unit", "chef_batch_yield", "prep_loss_pct", "cooking_loss_pct", "chef_storage", "chef_shelf_life_hours", "chef_approved_by", "chef_approved_date"],
  prepRows);

// 3. Dish recipes: one row per menu price point and component (portion), plus packaging and allergens per dish.
const dishRows = [];
for (const e of d.menu) {
  e.variants.forEach((v) => {
    const sizeTag = e.variants.length > 1 ? `-${v.size.replace(/[^A-Za-z0-9]+/g, "").toUpperCase()}` : "";
    const id = `CC-${String(e.sno).padStart(3, "0")}${sizeTag}`;
    const comps = v.components ?? [];
    if (!comps.length) dishRows.push({ staging_id: id, dish: e.name, size: v.size, component_type: "", component_name: "(no recipe supplied)" });
    for (const c of comps) dishRows.push({ staging_id: id, dish: e.name, size: v.size, component_type: c.type, component_id: c.id, component_name: label(c.type, c.id), supplied_qty_estimate: c.qty, supplied_unit: unitOf(c.type, c.id) });
  });
}
write("chef-dish-recipes.csv",
  ["staging_id", "dish", "size", "component_type", "component_id", "component_name", "supplied_qty_estimate", "supplied_unit",
    "chef_qty", "chef_unit", "portion_size", "packaging", "allergens", "chef_approved_by", "chef_approved_date"],
  dishRows);
