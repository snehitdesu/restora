/**
 * Builds the Coders' Cafe menu STAGING dataset from the owner's supplied menu file.
 * Staging only: nothing is imported, seeded or written to any database.
 *
 *   node scripts/menu/coders-cafe-staging.mjs <path to coders_cafe_recipes.json>
 *
 * Writes docs/handover/menu-staging/coders-cafe-menu-staging.{csv,json}: one row per
 * sellable price point (entry x size), with the supplied name, category and price
 * kept exactly as supplied (source data), the match against the seeded 64-item menu
 * (docs/handover/coders-cafe-menu-gap-list-2026-10-26.csv), and every decision the
 * owner, accountant or chef still has to make. Proposals (kitchen routing, add-on
 * groups, combo contents read from the combo's name) are labelled as proposals.
 * GST, availability, recipes and approval are never filled in: they are PENDING.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const src = process.argv[2];
if (!src || !fs.existsSync(src)) {
  console.error("usage: node scripts/menu/coders-cafe-staging.mjs <coders_cafe_recipes.json>");
  process.exit(2);
}
const root = process.cwd();
const raw = fs.readFileSync(src);
const supplied = JSON.parse(raw.toString("utf8"));
const outDir = path.join(root, "docs", "handover", "menu-staging");

/** Minimal CSV reader for the gap list (quoted fields, "" escapes). */
function readCsv(file) {
  const text = fs.readFileSync(file, "utf8");
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') q = false;
      else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}
const gap = new Map(readCsv(path.join(root, "docs", "handover", "coders-cafe-menu-gap-list-2026-10-26.csv")).map((r) => [Number(r.sno), r]));

// Drinks have no station in RESTORA yet (every seeded item is on KITCHEN): a proposal only.
const DRINK_CATEGORIES = new Set(["Beverages - Cold", "Beverages - Hot", "Mocktails"]);
// Add-on rows (supplied as menu rows) and the items they would apply to: proposals only.
const ADD_ON_GROUPS = {
  41: "Beverage add-ons (hot and cold coffee / shakes)", 42: "Beverage add-ons (hot and cold coffee / shakes)", 43: "Beverage add-ons (hot and cold coffee / shakes)", 44: "Beverage add-ons (hot and cold coffee / shakes)",
  83: "Pizza Add-ons", 84: "Pizza Add-ons", 85: "Pizza Add-ons",
  105: "Loaded Fries Add-ons", 106: "Loaded Fries Add-ons", 107: "Loaded Fries Add-ons", 108: "Loaded Fries Add-ons", 109: "Loaded Fries Add-ons",
};
// Combo contents as the combo's NAME and plating text state them (not invented; the owner confirms).
const COMBO_CONTENTS = {
  1: "9 pc fried chicken (bone-in) + garlic mayo dip [from plating text]",
  2: "1 pc Hot & Crispy chicken + 2 Peri Peri chicken strips + 1 cola (300 ml) + dip [from name and plating]",
  3: "Popcorn Chicken (Large) + Fries (Medium) + dip [from name; supplied sizes Large / Med]",
  4: "2 pc boneless Hot Crispy fillets + Popcorn Chicken (Regular) + 2 cola (300 ml each) + 2 dips [from name and plating]",
  5: "12 pc fried chicken (bone-in) + 2 garlic mayo dips [from plating text]",
};

const rows = [];
for (const e of supplied.menu) {
  const g = gap.get(e.sno) ?? {};
  const kind = g.kind || (e.category.startsWith("Coders Fried Combos") ? "COMBO" : "ITEM");
  const seededPrices = (g["seeded_price(s)"] || "").split("/").map((s) => s.trim()).filter(Boolean);
  e.variants.forEach((v, i) => {
    const flags = [];
    if (kind === "CHOICE") flags.push("name offers a choice (A / B): owner decides separate items, a required one-of option, or one item");
    if (kind === "COMBO") flags.push("combo: see combo design; sell as one item with its own recipe until a combo model exists");
    if (g.status === "MATCHED_WITH_DIFFERENCES" || (seededPrices.length && seededPrices[i] && Number(seededPrices[i]) !== v.price)) flags.push(`PRICE CONFLICT: supplied ${v.price} vs seeded ${seededPrices[i] ?? seededPrices.join("/")}`);
    if (/^5 PC$/i.test(v.size)) flags.push("SIZE CONFLICT: supplied 5 PC vs seeded 6 Pc (board): owner confirms");
    if (g.notes && /spelling|label differs/.test(g.notes)) flags.push("name differs from the seeded/board spelling: owner picks the printed name");
    if (DRINK_CATEGORIES.has(e.category)) flags.push("routing: no bar/counter station exists; owner decides");
    if (e.category === "Beverages - Hot" && kind === "ADD-ON") flags.push("add-on supplied in the Hot category: confirm whether it also applies to cold drinks");
    const sizeTag = e.variants.length > 1 ? `-${v.size.replace(/[^A-Za-z0-9]+/g, "").toUpperCase()}` : "";
    rows.push({
      staging_id: `CC-${String(e.sno).padStart(3, "0")}${sizeTag}`,
      sno: e.sno,
      supplied_category: e.category,
      supplied_name: e.name,
      entry_type: kind === "ADD-ON" ? "ADD_ON" : kind === "CHOICE" ? "CHOICE_ITEM" : kind,
      size_or_variant: v.size,
      sizes_on_entry: e.variants.length,
      supplied_price_inr: v.price,
      veg: e.veg ? "VEG" : "NON-VEG",
      add_on_group_proposed: ADD_ON_GROUPS[e.sno] ?? "",
      add_on_price_inr: kind === "ADD-ON" ? v.price : "",
      combo_contents_from_name: COMBO_CONTENTS[e.sno] ?? "",
      kitchen_routing_proposed: DRINK_CATEGORIES.has(e.category) ? "BAR / COUNTER (station does not exist yet: owner decides; today it would be KITCHEN)" : "KITCHEN",
      seeded_status: g.status || "UNKNOWN",
      seeded_counterpart: g.seeded_counterpart || "",
      seeded_price_inr: seededPrices[i] ?? (seededPrices.length === 1 ? seededPrices[0] : ""),
      availability: "PENDING OWNER",
      gst: "PENDING OWNER / ACCOUNTANT (no rate assumed)",
      recipe: v.components?.length ? `SUPPLIED ESTIMATE (${v.components.length} components, food cost ${v.food_cost_pct ?? "?"}%): NOT CHEF-APPROVED` : "NONE SUPPLIED",
      chef_approval: "PENDING",
      owner_approval: "PENDING",
      flags: flags.join(" | "),
    });
  });
}

fs.mkdirSync(outDir, { recursive: true });
const cols = Object.keys(rows[0]);
const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
fs.writeFileSync(path.join(outDir, "coders-cafe-menu-staging.csv"), [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n") + "\n");
const summary = {
  source: { file: path.basename(src), sha256: crypto.createHash("sha256").update(raw).digest("hex"), pricesAsOf: supplied.meta?.prices_as_of ?? null, entries: supplied.menu.length },
  status: "STAGING ONLY: not imported; every price, GST rate, availability, recipe and combo needs approval",
  rows: rows.length,
  byType: rows.reduce((a, r) => ((a[r.entry_type] = (a[r.entry_type] ?? 0) + 1), a), {}),
  bySeededStatus: [...new Set(supplied.menu.map((e) => e.sno))].reduce((a, sno) => {
    const s = gap.get(sno)?.status || "UNKNOWN";
    a[s] = (a[s] ?? 0) + 1;
    return a;
  }, {}),
  flagged: rows.filter((r) => r.flags).length,
  priceConflicts: rows.filter((r) => r.flags.includes("PRICE CONFLICT")).map((r) => r.staging_id),
  sizeConflicts: rows.filter((r) => r.flags.includes("SIZE CONFLICT")).map((r) => r.staging_id),
};
fs.writeFileSync(path.join(outDir, "coders-cafe-menu-staging.json"), JSON.stringify({ summary, rows }, null, 2) + "\n");
console.log(JSON.stringify(summary, null, 2));
