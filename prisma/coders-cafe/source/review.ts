/**
 * Coders' Cafe — everything layered on top of the owner's recipe file
 * (coders_cafe_recipes.json, sha256 4c6191aa…, prices as of 2026-10-25) before it is
 * imported on first run (src/server/services/codersCafeData.ts).
 *
 * Every value here comes from a named source; nothing is invented. Sources:
 *   OWNER-2026-11-02  owner's answers in the 2026-11-02 session (GST, packaging scope, hot-drink prices, meaning of X)
 *   OWNER-RULES       owner's packaging rules (2026-11-01 session: types; 2026-11-02 session: quantities)
 *   PDF               Downloads/"DocScanner 01 Nov 2026 02-02 pm.pdf" — printed recipe manual with the chef's marks
 *   WA-BOARDS         Downloads/"WhatsApp Unknown 2026-11-01 at 2.10.41 PM" — menu boards photographed 2026-11-01
 *   WA-MANUAL         Downloads/"WhatsApp Unknown 2026-11-01 at 2.10.46 PM" — manual pages 32–43 with the chef's marks
 *   WA-STOCK          Downloads/"WhatsApp Unknown 2026-11-01 at 2.25.36 PM" — stock sheets 31/10/26 + supplier invoices
 *
 * Chef marks: OK = approved as printed; X = "recipe needs changing" (OWNER-2026-11-02: the dish stays on sale,
 * its recipe stays a draft); AMBIGUOUS = a handwritten change that cannot be applied exactly; UNMARKED = no mark,
 * or the page is not among the photos. Only OK recipes are approved (and so deduct stock); a dish is approved only
 * when every batch recipe it uses is approved. Drafts carry their reason in the version notes for the chef.
 */

export const SOURCE_SHA256 = "4c6191aa919404354988cd13ab6f47673da6386b2bdbca261bafae464d4165b0";

/** OWNER-2026-11-02: 5 % GST on every menu item, added on top of the menu price (CGST 2.5 % + SGST 2.5 %). */
export const MENU_GST_PCT = 5;

/** OWNER-2026-11-02: the 2026-11-01 board prices replace the recipe file's hot-drink prices (WA-BOARDS, 2.06.06 PM). */
export const PRICE_OVERRIDES: Record<number, { price: number; source: string }> = {
  37: { price: 140, source: "WA-BOARDS 2.06.06 PM: Americano 140 (file: 70)" },
  38: { price: 130, source: "WA-BOARDS 2.06.06 PM: Cappuccino 130 (file: 75)" },
  39: { price: 90, source: "WA-BOARDS 2.06.06 PM: Flat White 90 (file: 70)" },
  40: { price: 160, source: "WA-BOARDS 2.06.06 PM: Hot Chocolate 160 (file: 90)" },
};

export type ReviewStatus = "OK" | "X" | "AMBIGUOUS" | "UNMARKED";
/** remove = every line of that component (the printed manual merges duplicate lines); replace = same quantity, other ingredient. */
export type ChefEdit = { op: "remove"; id: string } | { op: "replace"; id: string; with: string };
export type Review = { status: ReviewStatus; source: string; edits?: ChefEdit[]; note?: string };

const ok = (source: string, edits?: ChefEdit[], note?: string): Review => ({ status: "OK", source, ...(edits ? { edits } : {}), ...(note ? { note } : {}) });
const rm = (...ids: string[]): ChefEdit[] => ids.map((id) => ({ op: "remove", id }));
const palm: ChefEdit[] = [{ op: "replace", id: "oil", with: "palm_oil" }];

/** Batch recipes (preps[].id). Pages 2–4, 7, 9 (two copies), 10–11 of the manual are in the PDF; 5, 6, 8 are not photographed. */
export const PREP_REVIEW: Record<string, Review> = {
  fc_marinated: ok("PDF p.2 ✓"),
  boneless_mar: ok("PDF p.2 ✓", undefined, 'Handwritten "17 Gm 2G" beside the yield is unexplained; quantities kept as printed.'),
  c65_mar: ok("PDF p.2 ✓"),
  tikka_chk: ok("PDF p.3 ✓", palm, 'Chef wrote "PALM OIL" over refined sunflower oil; a scribble above "Curd 200 g" is not a legible change.'),
  bbq_chk: ok("PDF p.3 ✓", palm, 'Chef wrote "PALM OIL" beside the oil.'),
  spicy_chk: ok("PDF p.3 ✓", palm, 'Chef wrote "Palm oil" over refined sunflower oil.'),
  herb_chk: ok("PDF p.3 ✓", undefined, 'Handwritten "Sano" beside olive oil (the Sano pomace olive oil on the Hyperpure challan); ingredient unchanged.'),
  tandoori_paneer: ok("PDF p.4 ok", palm, 'Chef wrote "palm oil" under refined sunflower oil.'),
  meatballs: ok("PDF p.4 OK", [{ op: "replace", id: "parmesan", with: "mozz" }], 'Chef wrote "MOZZERELLA CHEESE" against parmesan 20 g.'),
  kheema: ok("PDF p.4 OK", palm, 'Chef wrote "palm oil" over refined sunflower oil.'),
  seasoned_flour: { status: "X", source: "PDF p.4 X" },
  egg_wash: { status: "UNMARKED", source: "PDF p.4 (continues on p.5, not photographed)" },
  arrabbiata: { status: "AMBIGUOUS", source: "PDF p.7", note: 'Chef: "Replace by pizza sauce recipe, sent on WhatsApp" — that recipe is not among the supplied files.' },
  cheese_sauce: { status: "X", source: "PDF p.7 X" },
  burger_mayo: { status: "X", source: "PDF p.7 X" },
  peri_mayo: { status: "UNMARKED", source: "PDF p.7 (no mark)" },
  garlic_mayo: ok("PDF p.7 ok"),
  spicy_sauce: ok("PDF p.9 OK (both copies)"),
  loaded_veg: { status: "X", source: "PDF p.9 X (both copies)" },
  jalapeno_mix: ok("PDF p.9 OK (both copies)"),
  chk_cheese_mix: ok("PDF p.9 OK (both copies)"),
  mush_fill: { status: "AMBIGUOUS", source: "PDF p.9", note: "One copy of page 9 is marked X, the other OK with a struck mark." },
  kibbeh_mix: ok("PDF p.10 ok"),
  rice_cooked: { status: "AMBIGUOUS", source: "PDF p.10", note: '"Salt 10 g" struck with "VINEGAR" written above; no vinegar quantity given.' },
  noodles_boiled: ok("PDF p.10 OK"),
  penne_boiled: ok("PDF p.10 OK"),
  spag_boiled: ok("PDF p.10–11 OK"),
  espresso: { status: "UNMARKED", source: "PDF p.11 (no mark)" },
  sugar_syrup: { status: "UNMARKED", source: "PDF p.11 (no mark)" },
  choc_sauce: { status: "UNMARKED", source: "PDF p.11 (no mark)" },
  // Pages 5, 6 and 8 of the manual (these preparations) are not among the photographs.
  veg_slurry: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  manch_batter: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  cajun_batter: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  indochinese: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  makhani: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  pizza_dough: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  pizza_sauce: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  alfredo: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  mint_mayo: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  salsa: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  greek_dress: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  bg_sauce: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
  creamy_sauce: { status: "UNMARKED", source: "manual p.5–8 not photographed" },
};

const PASTA_VEG = rm("mushroom", "corn", "parmesan");
const FRIES_BASE = ["oil", "salt"];

/** Menu entries (menu[].sno). */
export const DISH_REVIEW: Record<number, Review> = {
  1: { status: "AMBIGUOUS", source: "PDF img-19", note: 'Chef: "[CHICKEN STRIPS — sent on WhatsApp, replace]"; the replacement is not specified for this combo.' },
  2: ok("PDF img-20 ok"), 3: ok("PDF img-20 ok"), 4: ok("PDF img-20 ok"), 5: ok("PDF p.13 ✓"),
  6: { status: "UNMARKED", source: "PDF p.13 (no mark)" },
  7: ok("PDF p.13 ✓"), 8: ok("PDF p.14 OK"), 9: ok("PDF p.14 OK"), 10: ok("PDF p.14 OK"),
  11: { status: "AMBIGUOUS", source: "PDF img-24", note: "Refined sunflower oil 5 ml struck; cabbage partly struck — unclear whether removed." },
  12: { status: "AMBIGUOUS", source: "PDF img-24", note: "Cabbage partly struck — unclear whether removed." },
  13: ok("PDF img-24 ok"), 14: ok("PDF p.16 OK"), 15: ok("PDF p.16 OK"), 16: ok("PDF p.16 OK"),
  17: { status: "AMBIGUOUS", source: "PDF img-26", note: "OK plus a large scribble beside parmesan — unclear whether parmesan is removed." },
  18: ok("PDF img-26 OK"), 19: ok("PDF img-26 OK"),
  20: ok("PDF img-01 OK"), 21: ok("PDF img-01 OK"), 22: ok("PDF img-01 OK"), 23: ok("PDF img-01 OK"),
  24: ok("PDF img-03 OK"), 25: ok("PDF img-03 OK"), 26: ok("PDF img-03 OK"),
  27: ok("PDF img-28 ✓OK"), 28: ok("PDF img-28 ✓OK"),
  29: { status: "X", source: "PDF img-28 X" },
  30: ok("PDF p.21 OK"), 31: ok("PDF p.21 OK"), 32: ok("PDF p.21 OK"), 33: ok("PDF p.21 OK"), 34: ok("PDF img-29 OK"),
  35: { status: "X", source: "PDF img-29 X" },
  36: ok("PDF img-29 OK"), 37: ok("PDF img-29 OK"), 38: ok("PDF img-30 OK"), 39: ok("PDF img-30 OK"), 40: ok("PDF img-30 OK"), 41: ok("PDF img-30 OK"),
  42: { status: "X", source: "PDF img-30/31 X" },
  43: { status: "UNMARKED", source: "PDF img-31 (no mark)" },
  44: { status: "X", source: "PDF img-31 X" },
  45: ok("PDF img-31 OK✓"), 46: ok("PDF img-33 OK"), 47: ok("PDF img-33 OK"), 48: ok("PDF img-34 OK"), 49: ok("PDF img-34 ok"), 50: ok("PDF img-34 ok"),
  51: { status: "UNMARKED", source: "page not photographed" },
  52: { status: "UNMARKED", source: "page not photographed" },
  53: ok("PDF img-35 OK"), 54: ok("PDF img-35 OK (plating text struck only)"), 55: ok("PDF img-35 OK"), 56: ok("PDF img-36 ok"),
  57: ok("PDF img-36 OK"), 58: ok("PDF img-36 OK"), 59: ok("PDF img-36 ✓"), 60: ok("PDF img-05 ok"), 61: ok("PDF img-05 OK"), 62: ok("PDF img-05 OK"),
  63: ok("PDF p.31 ok"), 64: ok("PDF p.31 ok"), 65: ok("WA-MANUAL p.32 ok"), 66: ok("WA-MANUAL p.32 ok"),
  67: ok("WA-MANUAL p.32 OK", rm("salsa")),
  68: ok("WA-MANUAL p.32 ok", rm("jalapeno", "salsa", "olives"), '"Mozzarella" struck and rewritten "mozzarella" — unchanged.'),
  69: ok("WA-MANUAL p.33 OK", rm("jalapeno", "salsa")),
  70: ok("WA-MANUAL p.33 ok", PASTA_VEG), 71: ok("WA-MANUAL p.33 OK", PASTA_VEG), 72: ok("WA-MANUAL p.34 (marks as p.33)", PASTA_VEG),
  73: ok("WA-MANUAL p.34", PASTA_VEG), 74: ok("WA-MANUAL p.34", PASTA_VEG), 75: ok("WA-MANUAL p.34", PASTA_VEG),
  76: { status: "UNMARKED", source: "WA-MANUAL p.34 (no mark)" },
  77: ok("WA-MANUAL p.35 ok", rm("parmesan")), 78: ok("WA-MANUAL p.35 ok", rm("mushroom", "parmesan")), 79: ok("WA-MANUAL p.35 OK", rm("parmesan")),
  80: ok("WA-MANUAL p.35 OK", rm("parmesan")), 81: ok("WA-MANUAL p.35 OK", rm("mushroom", "parmesan")), 82: ok("WA-MANUAL p.36 OK", rm("parmesan")),
  83: ok("WA-MANUAL p.36 OK"), 84: ok("WA-MANUAL p.36 OK"),
  85: { status: "UNMARKED", source: "WA-MANUAL p.37 (mark placed beside item 86)" },
  86: ok("WA-MANUAL p.37 ok", rm("tomato", "basil")), 87: ok("WA-MANUAL p.37 ok"), 88: ok("WA-MANUAL p.37 ok"), 89: ok("WA-MANUAL p.37 ok"), 90: ok("WA-MANUAL p.37 OK"),
  91: ok("WA-MANUAL p.37 OK", rm("onion", "peri_mayo")), 92: ok("WA-MANUAL p.38 OK"),
  93: { status: "AMBIGUOUS", source: "WA-MANUAL p.38", note: '"Tandoori paneer, marinated 30 g" struck, "/ 54 g" left — unclear whether the topping is removed or changed.' },
  94: ok("WA-MANUAL p.38 OK", rm("mint_mayo")), 95: ok("WA-MANUAL p.38 OK"), 96: ok("WA-MANUAL p.38 OK"), 97: ok("WA-MANUAL p.38 OK"),
  98: ok("WA-MANUAL p.39 OK", rm("mint_mayo")), 99: ok("WA-MANUAL p.39 OK"),
  100: { status: "AMBIGUOUS", source: "WA-MANUAL p.39", note: 'Oil, salt and jalapeno struck; "GARLIC AD" written beside peri peri mayo — unclear whether it becomes garlic mayo.' },
  101: ok("WA-MANUAL p.39 OK", rm(...FRIES_BASE, "indochinese", "spr_onion")),
  102: ok("WA-MANUAL p.40 OK", rm(...FRIES_BASE, "onion")),
  103: ok("WA-MANUAL p.40 OK", rm(...FRIES_BASE, "cheese_sauce", "olives")),
  104: { status: "AMBIGUOUS", source: "WA-MANUAL p.40", note: "Oil, cheese sauce, jalapeno and spicy wing sauce struck; the strike also touches the spicy chicken 70 g — unclear." },
  105: { status: "UNMARKED", source: "WA-MANUAL p.41 (add-on table, no mark)" },
  106: { status: "UNMARKED", source: "WA-MANUAL p.41 (add-on table, no mark)" },
  107: { status: "UNMARKED", source: "WA-MANUAL p.41 (add-on table, no mark)" },
  108: { status: "UNMARKED", source: "WA-MANUAL p.41 (add-on table, no mark)" },
  109: { status: "UNMARKED", source: "WA-MANUAL p.41 (add-on table, no mark)" },
  110: ok("WA-MANUAL p.41 ok"), 111: ok("WA-MANUAL p.41 OK"), 112: ok("WA-MANUAL p.42 OK"),
  113: { status: "AMBIGUOUS", source: "WA-MANUAL p.42", note: '"Ice 120 g ; Banana 80 g" partly struck — unclear which is removed.' },
  114: ok("WA-MANUAL p.42 OK"), 115: ok("WA-MANUAL p.42 OK"), 116: ok("WA-MANUAL p.42 OK"),
};

/** Ingredients the chef's corrections introduce that are not in the recipe file. No price is known for them. */
export const EXTRA_INGREDIENTS = [
  { id: "palm_oil", name: "Refined palm oil", category: "Oils", buy_unit: "L", recipe_unit: "ml", source: 'PDF p.3–4 "PALM OIL"; WA-STOCK Metro invoice line "CKPL REF PALM OIL 1L"' },
] as const;

/** Packaging and disposables (OWNER-RULES), with the unit price where an invoice gives one exactly. */
export const PACKAGING = [
  { id: "pk_tissue", name: "Paper tissue 22 × 22 cm, 1 ply", source: "WA-STOCK Hyperpure challan 16 Oct 2026, line 4 (₹556 per pack of 40 × 100 pulls — per-tissue price not stated)" },
  { id: "pk_spoon", name: "Wooden spoon 160 mm", unitPrice: 0.62, source: "WA-STOCK Hyperpure line 40: ₹62 per pack of 100" },
  { id: "pk_fork", name: "Wooden fork 140 mm", unitPrice: 0.45, source: "WA-STOCK Hyperpure line 39: ₹45 per pack of 100" },
  { id: "pk_oregano_sachet", name: "Oregano sachet 0.8 g", unitPrice: 0.56, source: "WA-STOCK Hyperpure line 44: ₹167 per pack of 300" },
  { id: "pk_chilli_sachet", name: "Chilli-flakes sachet", source: "No purchase found (stock sheet 31/10/26: 0)" },
  { id: "pk_parcel_box", name: "Parcel box", source: "No price or per-order quantity supplied" },
  { id: "pk_parcel_cover", name: "Parcel cover / bag", source: "No price or per-order quantity supplied" },
  { id: "pk_tape", name: "Packing tape roll, 55 m", source: "WA-STOCK Hyperpure line 3: ₹345 per pack of 12 rolls; per-parcel use not supplied" },
] as const;

/** OWNER-RULES + OWNER-2026-11-02 (all orders): per sellable item, plus extra per pizza. Add-ons are not served on their own. */
export const PACKAGING_PER_ITEM = [
  { id: "pk_tissue", qty: 2 },
  { id: "pk_spoon", qty: 1 },
  { id: "pk_fork", qty: 1 },
] as const;
export const PACKAGING_PER_PIZZA = [
  { id: "pk_oregano_sachet", qty: 2 },
  { id: "pk_chilli_sachet", qty: 2 },
] as const;
export const PIZZA_CATEGORY = "Pizza";
export const ADD_ON_CATEGORIES = ["Pizza Add-ons", "Loaded Cheesy Fries - Add-on"] as const;

/**
 * Suppliers from the invoices (WA-STOCK). GSTINs verified with the app's checksum. They are imported PENDING:
 * the owner approves each before purchase orders (the app's normal vendor rule).
 */
export const SUPPLIERS = [
  { key: "metro", name: "Reliance Cash and Carry (Metro), Guntur", companyName: "Reliance Cash and Carry India Limited", gstin: "37AACCM4684P1ZQ", address: "Mangalagiri Road, Guntur 522503", category: "Wholesale", source: "Tax invoice TORH1022690312O, 31/10/2026, ₹32,262.78" },
  { key: "finest", name: "Finest Traders", companyName: "Finest Traders (bakery & restaurant raw materials)", gstin: "37AVMPJ7778F2ZW", phone: "9398851491", email: "finesttraders20@gmail.com", address: "D.No.7-11-197/B, Kakumanuvari Thota, Donka Road, Guntur 522002", category: "Restaurant raw materials", source: "Tax invoice FIT/26-27/436, 30-10-2026, ₹36,565; cash bill 12, 30/10/26, ₹2,490" },
  { key: "hyperpure", name: "Zomato Hyperpure", companyName: "Zomato Hyperpure Private Limited", gstin: "29AAACZ8867B1ZW", category: "Groceries & packaging", source: "Delivery challan HPAP27-OR-0031134984, 16 Oct 2026, ₹53,073.38" },
] as const;

/** Exact invoice prices, per the material's base unit (g / ml / pc). lastRate is stored to 2 decimals by the app. */
export const SUPPLIER_PRICES = [
  { supplier: "finest", id: "mozz", perBase: 0.438, source: "FIT/26-27/436 line 7: Goodrich Mozzarella diced ₹438 / kg" },
  { supplier: "finest", id: "chilli_flakes", perBase: 0.524, source: "FIT/26-27/436 line 5: Chilli flakes 500 g (Symega) ₹262" },
  { supplier: "finest", id: "fries", perBase: 0.0992, source: "FIT/26-27/436 line 6: Iscon Hungritos fries 2.5 kg (6 mm) ₹248 — recipe file specifies 9 mm" },
  { supplier: "finest", id: "peri_seas", perBase: 0.362, source: "FIT/26-27/436 line 8: Peri peri sprinkler 500 g (Symega) ₹181" },
  { supplier: "hyperpure", id: "olive_oil", perBase: 0.278, source: "Hyperpure line 13: Sano pomace olive oil 1 L ₹278" },
  { supplier: "hyperpure", id: "penne", perBase: 0.102, source: "Hyperpure line 38: Gustora penne rigate 500 g ₹51" },
  { supplier: "hyperpure", id: "noodles", perBase: 0.142, source: "Hyperpure line 52: Golden Crown hakka noodles 1 kg ₹142" },
  { supplier: "hyperpure", id: "vinegar", perBase: 0.0765, source: "Hyperpure line 2: Golden Crown synthetic vinegar 680 ml ₹52" },
  { supplier: "hyperpure", id: "pk_spoon", perBase: 0.62, source: "Hyperpure line 40" },
  { supplier: "hyperpure", id: "pk_fork", perBase: 0.45, source: "Hyperpure line 39" },
  { supplier: "hyperpure", id: "pk_oregano_sachet", perBase: 0.5567, source: "Hyperpure line 44" },
] as const;

/**
 * Opening stock: the stock sheets counted 31/10/26 (WA-STOCK 2.25.23 / 2.25.24 PM), only the rows with a written unit
 * and an unambiguous ingredient. Rate: the invoice price where one exists, otherwise the recipe file's price
 * (approximate trade rate, as the costing workbook states). Rows left out are listed in the reconciliation report.
 */
/**
 * Open questions in the owner's data that nothing above resolves (docs/handover/coders-cafe-data-reconciliation.md,
 * "Open items for the owner"). The import keeps the data exactly as above and reports these; the owner / chef answers
 * them. (Draft recipes, pending suppliers, missing prices and the GSTIN are reported from the data itself.)
 */
export const OPEN_QUESTIONS = [
  { topic: "Wings piece count", question: "the recipe file sells 5 / 9 / 12 pc; the earlier menu-board transcription said 6 pc. Imported as in the recipe file.", source: "JSON vs prisma/coders-cafe/menu.ts" },
  { topic: "Fries cut", question: "Finest Traders supplies 6 mm fries; the recipe file specifies 9 mm. Imported as in the recipe file.", source: "WA-STOCK FIT/26-27/436 line 6" },
  { topic: "Recipes sent on WhatsApp", question: "the replacement pizza-sauce (arrabbiata) and chicken-strips recipes are not among the supplied files; those recipes stay drafts.", source: "PDF p.7, PDF img-19" },
  { topic: "Parcel packaging", question: "no per-order quantity is supplied for parcel boxes, covers and tape, so they are never deducted.", source: "OWNER-RULES" },
] as const;

export const OPENING_STOCK_COUNT_DATE = "2026-10-31";
export const OPENING_STOCK = [
  { id: "chk_wings", qty: 28, unit: "kg", sheet: "Chicken Wings 28 kg" },
  { id: "chk_boneless", qty: 87.5, unit: "kg", sheet: "Chicken Boneless 87.5 kg" },
  { id: "gchilli", qty: 1, unit: "kg", sheet: "Green Chilli 1 kg" },
  { id: "capsicum", qty: 12, unit: "kg", sheet: "Capsicum Green 12 kg" },
  { id: "bell_pep", qty: 15, unit: "kg", sheet: "Capsicum Red 7 kg + Capsicum Yellow 8 kg" },
  { id: "carrot", qty: 5, unit: "kg", sheet: "Carrot 5 kg" },
  { id: "mushroom", qty: 8, unit: "kg", sheet: "Mushroom 8 kg" },
  { id: "cabbage", qty: 5, unit: "kg", sheet: "Cabbage 5 kg" },
  { id: "ketchup", qty: 16, unit: "kg", sheet: "Tomato Ketchup 16 kg" },
  { id: "kashmiri", qty: 1, unit: "kg", sheet: "Kashmiri Chilli Powder 1 kg" },
  { id: "olive_oil", qty: 3, unit: "L", sheet: "Olive Oil 3 Ltr", rate: 278 },
] as const;
