/**
 * Coders' Cafe import audit + restaurant acceptance run on a DISPOSABLE SQLite database.
 *
 *   npx tsx scripts/ops/coders-cafe-acceptance.ts <new or empty scratch folder>
 *
 * 1. Expected values straight from the owner's sources (prisma/coders-cafe/source: the recipe JSON + review.ts
 *    decisions), derived here, not by the importer.
 * 2. The real desktop first run (desktop/runtime/firstRun.ts) into <folder>/live/aharos.db.
 * 3. Database counts, duplicates and conflicts; then the same data read back through the real login and API route
 *    handlers (in process, session cookie from POST /api/auth/login).
 * 4. Import safety: a second import, the Menu screen's import (POST /api/menu/starter: the same reviewed data, desktop
 *    only) on the imported restaurant, a mid-import failure in a second restaurant (rolled back) and its retry.
 * 5. Acceptance through the API with an approved Coders' Cafe dish: order, KOT, kitchen states, payment, exact stock
 *    deduction vs the recipe, ledger, retries, bill / receipt tax, reports, a cancelled order, a kitchen void with
 *    waste, a GRN (refused from a PENDING supplier; then accepted after a SIMULATED owner approval in this scratch
 *    database only), and backup / restore of the resulting state.
 *
 * Refuses a folder that already holds files, so it can never touch a real installation. Prints a JSON report.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

const W = process.argv[2];
const live = path.join(W ?? "", "live", "aharos.db");
const restored = path.join(W ?? "", "restored", "aharos.db");
const backups = path.join(W ?? "", "backups");
const url = (f: string) => `file:${f.split(String.fromCharCode(92)).join("/")}`;
const cli = require.resolve("prisma/build/index.js");
const migrate = (f: string) => execFileSync(process.execPath, [cli, "migrate", "deploy"], { stdio: "ignore", env: { ...process.env, DATABASE_URL: url(f) } });
const PASSWORD = "Tandoor#Kitchen2026";
const OWNER_EMAIL = "owner@acceptance.example";
const checks: Array<{ check: string; ok: boolean; detail?: unknown }> = [];
const check = (name: string, ok: boolean, detail?: unknown) => { checks.push({ check: name, ok, ...(detail === undefined ? {} : { detail }) }); };
const round = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

type Comp = { type: "prep" | "ingredient"; id: string; qty: number };
type Src = {
  ingredients: Array<{ id: string; name: string; recipe_unit: string }>;
  preps: Array<{ id: string; name: string; yield: number; unit: string; ingredients: Array<{ ingredient_id: string; qty: number }> }>;
  menu: Array<{ sno: number; category: string; name: string; variants: Array<{ size: string; price: number; components: Comp[] }> }>;
};

async function main() {
  if (!W) throw new Error("Usage: npx tsx scripts/ops/coders-cafe-acceptance.ts <new or empty scratch folder>");
  if (fs.existsSync(W) && fs.readdirSync(W).length) throw new Error(`Refusing ${W}: the folder must be new or empty`);
  for (const d of ["live", "restored", "backups"]) fs.mkdirSync(path.join(W, d), { recursive: true });
  migrate(live);
  process.env.DATABASE_URL = url(live);
  process.env.AUTH_SECRET ||= "acceptance-run-only-secret-not-used-anywhere-0000";

  const review = await import("../../prisma/coders-cafe/source/review");
  const srcPath = path.join(process.cwd(), "prisma", "coders-cafe", "source", "coders_cafe_recipes.json");
  const srcText = fs.readFileSync(srcPath);
  const src = JSON.parse(srcText.toString("utf8")) as Src;
  const { prisma } = await import("@/server/db/client");
  const { runFirstRun } = await import("../../desktop/runtime/firstRun");
  const { buildAccessContext } = await import("@/server/auth/context");
  const { importCodersCafeData } = await import("@/server/services/codersCafeData");
  const { settleAfterCommit } = await import("@/server/services/afterCommit");
  const { receiptDoc, plain } = await import("@/integrations/printer/escpos");
  const { createVerifiedBackup, verifyBackupFile, sqliteUrl } = await import("../../desktop/runtime/backup");
  const { swapInDatabase } = await import("../../desktop/runtime/restore");
  const { NextRequest } = await import("next/server");
  const { SESSION_COOKIE } = await import("@/constants/auth");
  const Login = await import("@/app/api/auth/login/route");
  const Reauth = await import("@/app/api/auth/reauth/route");
  const Menu = await import("@/app/api/menu/[[...path]]/route");
  const Recipes = await import("@/app/api/recipes/[[...path]]/route");
  const Master = await import("@/app/api/master/[[...path]]/route");
  const Inventory = await import("@/app/api/inventory/[[...path]]/route");
  const Orders = await import("@/app/api/orders/[[...path]]/route");
  const Kitchen = await import("@/app/api/kitchen/[[...path]]/route");
  const Payments = await import("@/app/api/payments/[[...path]]/route");
  const Reports = await import("@/app/api/reports/[[...path]]/route");
  const Procurement = await import("@/app/api/procurement/[[...path]]/route");
  const out: Record<string, unknown> = {};

  // ---------------------------------------------------------------- 1. expected, from the sources
  const sha = crypto.createHash("sha256").update(srcText).digest("hex");
  check("source file is the reviewed one (sha256)", sha === review.SOURCE_SHA256, sha.slice(0, 16));
  const prepById = new Map(src.preps.map((p) => [p.id, p]));
  const prepOk = new Set(src.preps.filter((p) => review.PREP_REVIEW[p.id]?.status === "OK").map((p) => p.id));
  const editsFor = (r?: { edits?: Array<{ op: string; id: string; with?: string }> }) => r?.edits ?? [];
  const applyEdits = <T extends { id: string }>(rows: T[], edits: Array<{ op: string; id: string; with?: string }>) =>
    rows.filter((c) => !edits.some((e) => e.op === "remove" && e.id === c.id)).map((c) => { const rep = edits.find((e) => e.op === "replace" && e.id === c.id); return rep ? { ...c, id: rep.with! } : c; });
  const isAddOn = (cat: string) => (review.ADD_ON_CATEGORIES as readonly string[]).includes(cat);
  type Line = { sno: number; category: string; dish: string; size: string; price: number; comps: Comp[]; approved: boolean; reviewStatus: string };
  const lines: Line[] = [];
  for (const d of src.menu) for (const v of d.variants) {
    const r = review.DISH_REVIEW[d.sno];
    const comps = applyEdits(v.components, editsFor(r));
    const approved = r?.status === "OK" && comps.every((c) => c.type !== "prep" || prepOk.has(c.id));
    lines.push({ sno: d.sno, category: d.category, dish: d.name, size: v.size, price: review.PRICE_OVERRIDES[d.sno]?.price ?? v.price, comps, approved, reviewStatus: r?.status ?? "MISSING" });
  }
  const prepLineCount = src.preps.reduce((a, p) => a + applyEdits(p.ingredients.map((i) => ({ ...i, id: i.ingredient_id })), editsFor(review.PREP_REVIEW[p.id])).length, 0);
  const packagingLines = lines.reduce((a, l) => a + (isAddOn(l.category) ? 0 : review.PACKAGING_PER_ITEM.length + (l.category === review.PIZZA_CATEGORY ? review.PACKAGING_PER_PIZZA.length : 0)), 0);
  const dishLineCount = lines.reduce((a, l) => a + l.comps.length, 0);
  const expected = {
    categories: new Set(src.menu.map((d) => d.category)).size,
    menuEntries: src.menu.length,
    menuItems: lines.length,
    gstPct: review.MENU_GST_PCT,
    priceOverrides: Object.keys(review.PRICE_OVERRIDES).length,
    batchRecipes: { total: src.preps.length, approved: prepOk.size, draft: src.preps.length - prepOk.size },
    dishRecipes: { total: lines.length, approved: lines.filter((l) => l.approved).length, draft: lines.filter((l) => !l.approved).length },
    recipeLines: { dishComponents: dishLineCount, batchIngredients: prepLineCount, packaging: packagingLines, total: dishLineCount + prepLineCount + packagingLines },
    materials: { file: src.ingredients.length, chefExtra: review.EXTRA_INGREDIENTS.length, packaging: review.PACKAGING.length, prepared: src.preps.length, total: src.ingredients.length + review.EXTRA_INGREDIENTS.length + review.PACKAGING.length + src.preps.length },
    suppliers: review.SUPPLIERS.length,
    supplierPrices: review.SUPPLIER_PRICES.length,
    openingStockRows: review.OPENING_STOCK.length,
    tables: 10,
    reviewStatus: lines.reduce((a: Record<string, number>, l) => ({ ...a, [l.reviewStatus]: (a[l.reviewStatus] ?? 0) + 1 }), {}),
  };
  out.expected = expected;

  // ---------------------------------------------------------------- 2. the real first run
  const r = await runFirstRun(prisma, { organizationName: "Coders' Cafe", outletName: "Coders' Cafe", outletCode: "CC01", ownerName: "Acceptance Owner", ownerEmail: OWNER_EMAIL, ownerPassword: PASSWORD }, { starterMenu: true });
  out.firstRun = { starter: r.starter, setupCompleted: r.setupCompleted };
  check("first run imported the data and completed setup", !!r.starter && "items" in r.starter && r.setupCompleted === true, r.starter);
  const org = r.organizationId;
  const outletId = r.outletId;
  const where = { organizationId: org };

  // ---------------------------------------------------------------- 3a. database counts
  const items = await prisma.menuItem.findMany({ where, include: { category: true } });
  const recipes = await prisma.recipe.findMany({ where, include: { versions: { include: { lines: true } } } });
  const materials = await prisma.material.findMany({ where, include: { category: true, baseUnit: true } });
  const vendors = await prisma.vendor.findMany({ where });
  const tables = await prisma.restaurantTable.findMany({ where: { ...where, outletId }, orderBy: { code: "asc" } });
  const statusOf = (rc: (typeof recipes)[number]) => rc.versions.map((v) => v.status).sort().join("+");
  const sub = recipes.filter((x) => x.outputType === "SUB_RECIPE");
  const dishR = recipes.filter((x) => x.outputType === "MENU_ITEM");
  const byCat = (cat: string) => materials.filter((m) => m.category?.name === cat).length;
  const db = {
    categories: await prisma.menuCategory.count({ where }),
    menuItems: items.length,
    itemsNotAt5pct: items.filter((i) => Number(i.taxPct) !== 5).length,
    batchRecipes: { total: sub.length, approved: sub.filter((x) => statusOf(x) === "APPROVED").length, draft: sub.filter((x) => statusOf(x) === "DRAFT").length },
    dishRecipes: { total: dishR.length, approved: dishR.filter((x) => statusOf(x) === "APPROVED").length, draft: dishR.filter((x) => statusOf(x) === "DRAFT").length },
    recipeVersions: recipes.reduce((a, x) => a + x.versions.length, 0),
    recipeLines: recipes.reduce((a, x) => a + x.versions.reduce((b, v) => b + v.lines.length, 0), 0),
    materials: { total: materials.length, packaging: byCat("Packaging & disposables"), prepared: byCat("Prepared (batch recipes)") },
    vendors: vendors.length,
    vendorStatuses: [...new Set(vendors.map((v) => v.status))],
    vendorMaterials: await prisma.vendorMaterial.count({ where }),
    tables: tables.map((t) => t.code).join(","),
    openingStockRows: await prisma.inventoryLedger.count({ where: { ...where, txnType: "OPENING_BALANCE" } }),
    units: await prisma.unit.count({ where }),
    unitConversions: await prisma.unitConversion.count({ where }),
  };
  out.database = db;
  // Duplicates / conflicts in the database.
  const dupe = <T>(rows: T[], key: (t: T) => string) => { const seen = new Map<string, number>(); for (const x of rows) seen.set(key(x), (seen.get(key(x)) ?? 0) + 1); return [...seen].filter(([, n]) => n > 1).map(([k]) => k); };
  // The file writes some sizes as R / M / L; the menu spells them out.
  const SIZE_WORDS: Record<string, string> = { R: "Regular", M: "Medium", L: "Large", S: "Small" };
  const nameFor = (l: Line, many: boolean) => (many ? `${l.dish} (${SIZE_WORDS[l.size] ?? l.size})` : l.dish);
  const multi = new Set(src.menu.filter((d) => d.variants.length > 1).map((d) => d.sno));
  const priceMismatch: string[] = [];
  const missingItems: string[] = [];
  const byName = new Map(items.map((i) => [i.name.toLowerCase(), i]));
  for (const l of lines) {
    const it = byName.get(nameFor(l, multi.has(l.sno)).toLowerCase()) ?? byName.get(`${l.dish} (${l.size})`.toLowerCase()) ?? byName.get(l.dish.toLowerCase());
    if (!it) missingItems.push(`${l.sno} ${l.dish} ${l.size}`);
    else if (Number(it.price) !== l.price) priceMismatch.push(`${it.name}: ${Number(it.price)} vs source ${l.price}`);
  }
  out.dataQuality = {
    missingMenuItems: missingItems,
    priceMismatches: priceMismatch,
    duplicateMenuItems: dupe(items, (i) => `${i.category?.name}|${i.name}`.toLowerCase()),
    duplicateMaterialNames: dupe(materials, (m) => m.name.toLowerCase()),
    duplicateMaterialSkus: dupe(materials, (m) => m.sku),
    menuItemsWithoutRecipe: items.filter((i) => !dishR.some((x) => x.menuItemId === i.id)).length,
    recipesWithoutLines: recipes.filter((x) => x.versions.every((v) => v.lines.length === 0)).length,
    recipeLinesWithMissingMaterial: (await prisma.recipeLine.count({ where: { organizationId: org, componentType: "MATERIAL", materialId: null } })),
    materialsUsedByNoRecipe: materials.filter((m) => !recipes.some((x) => x.versions.some((v) => v.lines.some((ln) => ln.materialId === m.id))) && !sub.some((x) => x.outputMaterialId === m.id)).map((m) => m.sku),
    openingStockDuplicates: dupe(await prisma.inventoryLedger.findMany({ where: { ...where, txnType: "OPENING_BALANCE" }, select: { materialId: true } }), (x) => x.materialId),
    draftReasonsPresent: dishR.filter((x) => statusOf(x) === "DRAFT").every((x) => x.versions.some((v) => (v.notes ?? "").length > 0)),
  };
  check("menu: 149 items, 16 categories, every source line present at its source price, all at 5 % GST",
    db.menuItems === expected.menuItems && db.categories === expected.categories && missingItems.length === 0 && priceMismatch.length === 0 && db.itemsNotAt5pct === 0);
  check("recipes: approved / draft split equals the chef review", db.batchRecipes.approved === expected.batchRecipes.approved && db.batchRecipes.draft === expected.batchRecipes.draft && db.dishRecipes.approved === expected.dishRecipes.approved && db.dishRecipes.draft === expected.dishRecipes.draft, { db: [db.batchRecipes, db.dishRecipes], expected: [expected.batchRecipes, expected.dishRecipes] });
  check("recipe lines equal source lines − chef strikes + packaging", db.recipeLines === expected.recipeLines.total, { db: db.recipeLines, expected: expected.recipeLines });
  check("materials, suppliers, supplier prices, opening stock, tables", db.materials.total === expected.materials.total && db.vendors === expected.suppliers && db.vendorMaterials === expected.supplierPrices && db.openingStockRows === expected.openingStockRows && tables.length === 10 && db.vendorStatuses.join() === "PENDING");

  // ---------------------------------------------------------------- 3b. through the real login + API
  const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  const req = (method: string, p: string, o: { session?: string; body?: unknown; key?: string } = {}) => {
    const headers: Record<string, string> = { host: "localhost", "x-forwarded-for": ip, "content-type": "application/json" };
    if (o.session) headers.cookie = `${SESSION_COOKIE}=${o.session}`;
    if (method !== "GET") headers.origin = "http://localhost";
    if (o.key) headers["idempotency-key"] = o.key;
    return new NextRequest(new URL(`http://localhost${p}`), { method, headers, body: o.body === undefined ? undefined : JSON.stringify(o.body) });
  };
  type Mod = Record<string, (r: InstanceType<typeof NextRequest>, c: { params: Promise<{ path?: string[] }> }) => Promise<Response>>;
  const api = async (mod: object, method: string, sub: string, o: { session?: string; body?: unknown; key?: string } = {}) => {
    const res = await (mod as Mod)[method](req(method, `/api/x/${sub}`, o), { params: Promise.resolve({ path: sub.split("?")[0] ? sub.split("?")[0].split("/") : undefined }) });
    const json = (await res.json().catch(() => null)) as { data?: unknown; error?: { code?: string; message?: string } } | null;
    return { status: res.status, data: json?.data as never, error: json?.error };
  };
  // POST /api/auth/login = loginWithPassword (credentials, throttling, session row) + a cookie that only Next's own
  // request scope can write; outside the server the session comes from the same loginWithPassword call.
  const { loginWithPassword } = await import("@/server/auth/login");
  const signedIn = await loginWithPassword(prisma, { email: OWNER_EMAIL, password: PASSWORD } as never, { ip: "198.51.100.7", userAgent: "acceptance" });
  const session = signedIn.session.token;
  check("owner signs in with the first-run password (loginWithPassword, the login route's own check)", session.length > 20 && signedIn.user.email === OWNER_EMAIL);
  const wrong = await (Login as unknown as { POST: (r: InstanceType<typeof NextRequest>) => Promise<Response> }).POST(req("POST", "/api/auth/login", { body: { email: OWNER_EMAIL, password: "wrong-password-123" } }));
  check("a wrong password is refused", wrong.status === 401 || wrong.status === 400, wrong.status);
  const S = { session };
  const menuAll = await api(Menu, "GET", `?outletId=${outletId}`, S);
  const menuActive = await api(Menu, "GET", `?outletId=${outletId}&activeOnly=true`, S);
  const cats = await api(Menu, "GET", "categories", S);
  const apiRecipes = await api(Recipes, "GET", "?take=500", S);
  const apiMaterials = await api(Master, "GET", "materials?take=200", S);
  const apiVendors = await api(Master, "GET", "vendors?take=50", S);
  const apiTables = await api(Master, "GET", `tables?outletId=${outletId}`, S);
  const apiStock = await api(Inventory, "GET", `stock?outletId=${outletId}`, S);
  const len = (d: unknown) => (Array.isArray(d) ? d.length : d && typeof d === "object" && Array.isArray((d as { items?: unknown[] }).items) ? (d as { items: unknown[] }).items.length : -1);
  const menuItemsApi = len(menuAll.data);
  const menuActiveApi = len(menuActive.data);
  const apiPrices = new Map(((menuAll.data ?? []) as Array<{ name: string; price: unknown; taxPct: unknown }>).map((i) => [i.name.toLowerCase(), { price: Number(i.price), taxPct: Number(i.taxPct) }]));
  const apiPriceMismatch = lines.filter((l) => { const a = apiPrices.get(nameFor(l, multi.has(l.sno)).toLowerCase()); return !a || a.price !== l.price || a.taxPct !== 5; }).map((l) => `${l.sno} ${l.dish} ${l.size}`);
  out.api = {
    statuses: { menu: menuAll.status, categories: cats.status, recipes: apiRecipes.status, materials: apiMaterials.status, vendors: apiVendors.status, tables: apiTables.status, stock: apiStock.status },
    menuCategories: len(cats.data), menuItems: menuItemsApi, menuItemsOnSale: menuActiveApi, recipes: len(apiRecipes.data), materials: len(apiMaterials.data), vendors: len(apiVendors.data), tables: len(apiTables.data), stockRows: len(apiStock.data),
    menuLinesNotMatchingSourceByApi: apiPriceMismatch,
  };
  check("API (owner session) returns the same data: 149 items at source price and 5 %, 16 categories, 192 recipes, 172 materials, 3 suppliers, 10 tables, 11 stock rows",
    menuItemsApi === 149 && apiPriceMismatch.length === 0 && len(cats.data) === 16 && len(apiRecipes.data) === 192 && len(apiMaterials.data) === 172 && len(apiVendors.data) === 3 && len(apiTables.data) === 10 && len(apiStock.data) === 11, out.api);

  // ---------------------------------------------------------------- 4. import safety
  const ownerUser = await prisma.user.findUniqueOrThrow({ where: { email: OWNER_EMAIL } });
  const ctx = await buildAccessContext(prisma, ownerUser.id);
  const COUNTED = ["menuCategory", "menuItem", "recipe", "recipeLine", "material", "vendor", "vendorMaterial", "restaurantTable", "inventoryLedger", "unit"] as const;
  const countAll = async (orgId: string) => Object.fromEntries(await Promise.all(COUNTED.map(async (m) => [m, await (prisma[m] as unknown as { count(a: unknown): Promise<number> }).count({ where: { organizationId: orgId } })])));
  const beforeSecond = await countAll(org);
  const second = await importCodersCafeData(ctx, { outletId }, prisma);
  check("a second import changes nothing (idempotent)", JSON.stringify(await countAll(org)) === JSON.stringify(beforeSecond), { imported: second.imported, openingStock: second.openingStock });
  // The Menu screen's import runs the same reviewed importer (audit F1): on this restaurant it creates nothing, record by
  // record. It exists only in RESTORA Desktop (this script runs the server code in-process, so the edition is set here).
  const edition0 = process.env.AHAROS_DESKTOP;
  process.env.AHAROS_DESKTOP = "1";
  const menuImport = await api(Menu, "POST", "starter", { ...S, body: { outletId } });
  if (edition0 === undefined) delete process.env.AHAROS_DESKTOP;
  else process.env.AHAROS_DESKTOP = edition0;
  type Rec = { created: number; updated: number; conflicts: string[]; failed: string[] };
  const menuRecords = Object.values(((menuImport.data ?? {}) as { report?: { records?: Record<string, Rec> } }).report?.records ?? {}) as Rec[];
  check("the Menu screen's import (desktop) is the reviewed data and creates nothing on an imported restaurant",
    menuImport.status === 200 && (menuImport.data as { imported?: boolean })?.imported === false && menuRecords.length === 13 && menuRecords.every((r) => r.created === 0 && r.updated === 0 && r.failed.length === 0) && JSON.stringify(await countAll(org)) === JSON.stringify(beforeSecond),
    { status: menuImport.status, error: menuImport.error?.message });
  const hostedImport = await api(Menu, "POST", "starter", { ...S, body: { outletId } });
  check("the hosted edition has no Coders' Cafe import (404)", hostedImport.status === 404, hostedImport.status);
  // A second restaurant: a failure in the middle of the import leaves nothing behind; the retry imports everything.
  const org2 = await prisma.organization.create({ data: { name: "Rollback Rehearsal" } });
  const outlet2 = await prisma.outlet.create({ data: { organizationId: org2.id, code: "RB01", name: "Rollback", timezone: "Asia/Kolkata" } });
  const u2 = await prisma.user.create({ data: { organizationId: org2.id, email: "owner2@acceptance.example", name: "Owner 2", passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: org2.id, userId: u2.id, outletId: null, role: "OWNER" } });
  const ctx2 = await buildAccessContext(prisma, u2.id);
  let n = 0;
  const failed = await importCodersCafeData(ctx2, { outletId: outlet2.id }, prisma, () => { if (++n === 5) throw new Error("injected failure"); return crypto.randomBytes(16).toString("hex"); }).then(() => "no error", (e: Error) => e.message);
  const afterFail = await countAll(org2.id);
  check("a failure in the middle of the import leaves the restaurant empty", failed === "injected failure" && Object.values(afterFail).every((v) => v === 0), afterFail);
  const retry = await importCodersCafeData(ctx2, { outletId: outlet2.id }, prisma);
  check("the retry imports everything", retry.menuItems === expected.menuItems && (await countAll(org2.id)).recipeLine === db.recipeLines, { menuItems: retry.menuItems });

  // ---------------------------------------------------------------- 5. acceptance with an approved dish
  // Expected consumption per portion, from the sources (chef edits applied, batch recipes scaled by their yield).
  const expectedUse = (l: Line, qty: number) => {
    const use = new Map<string, number>();
    const add = (id: string, q: number) => use.set(id, (use.get(id) ?? 0) + q);
    for (const c of l.comps) {
      if (c.type === "ingredient") add(c.id, c.qty * qty);
      else {
        const p = prepById.get(c.id)!;
        for (const i of applyEdits(p.ingredients.map((x) => ({ ...x, id: x.ingredient_id })), editsFor(review.PREP_REVIEW[p.id]))) add(i.id, (i.qty * c.qty / p.yield) * qty);
      }
    }
    if (!isAddOn(l.category)) {
      for (const pk of review.PACKAGING_PER_ITEM) add(pk.id, pk.qty * qty);
      if (l.category === review.PIZZA_CATEGORY) for (const pk of review.PACKAGING_PER_PIZZA) add(pk.id, pk.qty * qty);
    }
    return use;
  };
  const stocked = new Set<string>(review.OPENING_STOCK.map((o) => o.id));
  const pick = lines.find((l) => l.approved && expectedUse(l, 1).has("chk_wings")) ?? lines.find((l) => l.approved && [...expectedUse(l, 1).keys()].some((k) => stocked.has(k)))!;
  const QTY = 2;
  const want = expectedUse(pick, QTY);
  const dishItem = byName.get(nameFor(pick, multi.has(pick.sno)).toLowerCase()) ?? byName.get(pick.dish.toLowerCase())!;
  const matBySku = new Map(materials.map((m) => [m.sku, m]));
  const stockOf = async () => new Map(((await api(Inventory, "GET", `stock?outletId=${outletId}`, S)).data as Array<{ materialId: string; quantity: number }>).map((x) => [x.materialId, x.quantity]));
  const s0 = await stockOf();
  const t01 = tables.find((t) => t.code === "T01")!;
  const placeBody = { outletId, channel: "DINE_IN", tableId: t01.id, covers: 2, submit: true, items: [{ menuItemId: dishItem.id, qty: QTY }] };
  const placed = await api(Orders, "POST", "", { ...S, body: placeBody, key: "acceptance-order-1-key" });
  const order = placed.data as { id: string; total: string | number; subtotal: string | number; tax: string | number; status: string; items: Array<{ id: string; menuItemId: string; qty: unknown; unitPrice: unknown }> } | undefined;
  out.acceptance = { dish: `${pick.sno} ${pick.dish} / ${pick.size} (₹${pick.price}, chef review ${pick.reviewStatus}, recipe APPROVED)`, menuItem: dishItem.name, orderQty: QTY, placeStatus: placed.status, placeError: placed.error };
  const expTotal = round(pick.price * QTY * 1.05, 2);
  check("order through POST /api/orders: price from the menu, 5 % added on top", placed.status === 200 && Number(order?.total) === expTotal && Number(order?.subtotal) === pick.price * QTY, { total: order?.total, expected: expTotal });
  const ledgerFor = async (orderId: string, type?: string) => prisma.inventoryLedger.findMany({ where: { ...where, sourceId: orderId, ...(type ? { txnType: type } : {}) } });
  const beforePay = (await ledgerFor(order!.id)).length;
  const kots = ((await api(Kitchen, "GET", `kots?outletId=${outletId}`, S)).data as Array<{ id: string; orderId: string; status: string; items?: Array<{ name: string; qty: unknown }> }>).filter((k) => k.orderId === order!.id);
  let moved = kots.length === 1;
  for (const st of ["ACCEPTED", "PREPARING", "READY", "SERVED"]) moved = moved && (await api(Kitchen, "POST", `kots/${kots[0]?.id}/status`, { ...S, body: { status: st } })).status === 200;
  check("one KOT with the dish and quantity; moved NEW → ACCEPTED → PREPARING → READY → SERVED", moved && Number(kots[0]?.items?.[0]?.qty) === QTY, { kots: kots.length, items: kots[0]?.items });
  const total = Number(order!.total);
  const pay = await api(Payments, "POST", "", { ...S, body: { orderId: order!.id, method: "CASH", amount: total }, key: "acceptance-pay-1-key" });
  const payId = (pay.data as { id?: string } | undefined)?.id ?? "";
  const verified = await api(Payments, "POST", `${payId}/verify`, { ...S, body: {} });
  await settleAfterCommit();
  const settled = await api(Orders, "GET", order!.id, S);
  check("cash payment verified; order PAID", verified.status === 200 && (settled.data as { status?: string })?.status === "PAID", { pay: pay.status, verify: verified.status, status: (settled.data as { status?: string })?.status });
  const sale = await ledgerFor(order!.id, "SALE_CONSUMPTION");
  const actual = new Map<string, number>();
  for (const row of sale) { const m = materials.find((x) => x.id === row.materialId)!; actual.set(m.sku.replace(/^CC-/, ""), round((actual.get(m.sku.replace(/^CC-/, "")) ?? 0) + Math.abs(Number(row.qty)))); }
  const s1 = await stockOf();
  const rows = [...want].map(([id, q]) => {
    const m = matBySku.get(`CC-${id}`);
    const start = m ? s0.get(m.id) ?? 0 : null;
    const end = m ? s1.get(m.id) ?? 0 : null;
    return { material: m?.name ?? id, unit: m?.baseUnit?.code, start, expectedDeduction: round(q), actualDeduction: actual.get(id) ?? 0, end, endMinusStart: start === null || end === null ? null : round(end - start) };
  });
  out.stock = { ledgerRowsBeforePayment: beforePay, saleConsumptionRows: sale.length, rows };
  check("every material deducted exactly as the recipe says (expected = actual = start − end)", rows.every((x) => Math.abs(x.expectedDeduction - x.actualDeduction) < 1e-6 && x.endMinusStart !== null && Math.abs(-x.endMinusStart - x.expectedDeduction) < 1e-6) && actual.size === want.size, rows.filter((x) => Math.abs(x.expectedDeduction - x.actualDeduction) >= 1e-6));
  // Retries: the same order request and payment request, and a second verify.
  const placedAgain = await api(Orders, "POST", "", { ...S, body: placeBody, key: "acceptance-order-1-key" });
  const payAgain = await api(Payments, "POST", "", { ...S, body: { orderId: order!.id, method: "CASH", amount: total }, key: "acceptance-pay-1-key" });
  const verifyAgain = await api(Payments, "POST", `${payId}/verify`, { ...S, body: {} });
  await settleAfterCommit();
  const sale2 = await ledgerFor(order!.id, "SALE_CONSUMPTION");
  // The kitchen list shows open tickets only; count this order's tickets in the database.
  const retryFacts = {
    sameOrder: (placedAgain.data as { id?: string })?.id === order!.id, samePayment: (payAgain.data as { id?: string })?.id === payId,
    kots: await prisma.kot.count({ where: { orderId: order!.id } }),
    payments: await prisma.payment.count({ where: { orderId: order!.id } }), ledgerRows: [sale.length, sale2.length], statuses: [placedAgain.status, payAgain.status, verifyAgain.status],
  };
  check("retries (same order key, same payment key, verify again) change nothing: one order, one KOT, one payment, no second deduction",
    retryFacts.sameOrder && retryFacts.samePayment && retryFacts.kots === 1 && retryFacts.payments === 1 && sale2.length === sale.length, retryFacts);
  // Bill and printed receipt.
  const bill = (await api(Orders, "GET", `${order!.id}/bill`, S)).data as Parameters<typeof receiptDoc>[0];
  const receipt = plain(receiptDoc(bill, 48, { at: { date: "19/11/2026", time: "08:40 PM" } }));
  out.bill = { subtotal: bill?.subtotal, taxes: bill?.taxes, total: bill?.total, invoice: bill?.invoice ? { number: bill.invoice.number, supplyType: bill.invoice.supplyType, sellerGstin: bill.invoice.sellerGstin } : null, receiptTaxLines: receipt.split("\n").filter((x) => /^(CGST|SGST|IGST|Tax)\b/.test(x)).map((x) => x.replace(/ +/g, " ")) };
  check("bill: subtotal + 5 % = total; no GSTIN configured, so the tax prints as \"Tax 5%\"", Number(bill?.total) === expTotal && (out.bill as { receiptTaxLines: string[] }).receiptTaxLines.join() === `Tax 5% Rs.${(pick.price * QTY * 0.05).toFixed(2)}`, out.bill);
  // Reports for today.
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const rep = async (id: string) => api(Reports, "GET", `${id}?outletId=${outletId}&from=${day}&to=${day}`, S);
  const [daily, itemSales, consumption, inventory, tax] = await Promise.all(["DAILY_SALES", "ITEM_SALES", "MATERIAL_CONSUMPTION", "INVENTORY", "TAX_SUMMARY"].map(rep));
  const rowsOf = (x: { data: unknown }) => ((x.data as { rows?: Array<Record<string, unknown>> } | undefined)?.rows ?? []);
  out.reports = {
    DAILY_SALES: rowsOf(daily).slice(0, 3), ITEM_SALES: rowsOf(itemSales).filter((x) => String(Object.values(x).join(" ")).includes(pick.dish)).slice(0, 3),
    MATERIAL_CONSUMPTION_wings: rowsOf(consumption).filter((x) => String(Object.values(x).join(" ")).toLowerCase().includes("wing")).slice(0, 3),
    INVENTORY_wings: rowsOf(inventory).filter((x) => String(Object.values(x).join(" ")).toLowerCase().includes("wing")).slice(0, 2),
    TAX_SUMMARY: rowsOf(tax).slice(0, 3), statuses: [daily.status, itemSales.status, consumption.status, inventory.status, tax.status],
  };
  // A dish whose recipe is still a DRAFT (chef has not approved it) sells normally and deducts nothing.
  const draftLine = lines.find((l) => !l.approved && !isAddOn(l.category))!;
  const draftItem = byName.get(nameFor(draftLine, multi.has(draftLine.sno)).toLowerCase())!;
  const dOrder = await api(Orders, "POST", "", { ...S, body: { outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: draftItem.id, qty: 1 }] }, key: "acceptance-draft-key" });
  const dId = (dOrder.data as { id?: string; total?: unknown })?.id ?? "";
  const dPay = await api(Payments, "POST", "", { ...S, body: { orderId: dId, method: "CASH", amount: Number((dOrder.data as { total?: unknown })?.total) }, key: "acceptance-draft-pay" });
  await api(Payments, "POST", `${(dPay.data as { id?: string })?.id}/verify`, { ...S, body: {} });
  await settleAfterCommit();
  const draftRecipeStatus = statusOf(dishR.find((x) => x.menuItemId === draftItem.id)!);
  const draftLedger = (await ledgerFor(dId, "SALE_CONSUMPTION")).length;
  out.draftSale = { dish: `${draftLine.sno} ${draftItem.name}`, reviewStatus: draftLine.reviewStatus, recipeStatus: draftRecipeStatus, orderStatus: (await prisma.order.findUniqueOrThrow({ where: { id: dId } })).status, saleConsumptionRows: draftLedger };
  check("a dish with a DRAFT recipe sells and is paid, but deducts no stock (drafts stay drafts)", draftRecipeStatus === "DRAFT" && draftLedger === 0 && (out.draftSale as { orderStatus: string }).orderStatus === "PAID", out.draftSale);
  // A cancelled order: sent to the kitchen, cancelled before payment.
  const c = await api(Orders, "POST", "", { ...S, body: { outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dishItem.id, qty: 1 }] }, key: "acceptance-order-2-key" });
  const cId = (c.data as { id?: string })?.id ?? "";
  const sBeforeCancel = await stockOf();
  const noReauth = await api(Orders, "POST", `${cId}/cancel`, { ...S, body: { reason: "Guest left before the food was made" } });
  check("cancelling an order needs the password again (re-auth), even for the owner", noReauth.status === 403 && noReauth.error?.code === "ReauthRequiredError", noReauth.status);
  await (Reauth as unknown as { POST: (r: InstanceType<typeof NextRequest>) => Promise<Response> }).POST(req("POST", "/api/auth/reauth", { session, body: { password: PASSWORD, scope: "order.void" } }));
  const cancelled = await api(Orders, "POST", `${cId}/cancel`, { ...S, body: { reason: "Guest left before the food was made" } });
  await settleAfterCommit();
  const sAfterCancel = await stockOf();
  const cancelLedger = (await ledgerFor(cId)).length;
  check("an unpaid order cancelled before cooking: no stock movement", cancelled.status === 200 && cancelLedger === 0 && [...sBeforeCancel].every(([k, v]) => sAfterCancel.get(k) === v), { status: cancelled.status, error: cancelled.error, ledgerRows: cancelLedger });
  // A kitchen void after the food was made: a manager removes it with a fresh password, written off as waste.
  const v = await api(Orders, "POST", "", { ...S, body: { outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dishItem.id, qty: 1 }] }, key: "acceptance-order-3-key" });
  const vOrder = v.data as { id: string; items: Array<{ id: string }> };
  const vKot = ((await api(Kitchen, "GET", `kots?outletId=${outletId}`, S)).data as Array<{ id: string; orderId: string }>).find((k) => k.orderId === vOrder.id);
  await api(Kitchen, "POST", `kots/${vKot?.id}/status`, { ...S, body: { status: "CANCELLED" } });
  const sBeforeVoid = await stockOf();
  await (Reauth as unknown as { POST: (r: InstanceType<typeof NextRequest>) => Promise<Response> }).POST(req("POST", "/api/auth/reauth", { session, body: { password: PASSWORD, scope: "order.void_item" } }));
  // "Food was made": waste is written off only when every ingredient is in stock; the Coders' Cafe opening stock covers
  // 11 of 172 materials, so this dish's waste is refused as a whole (no partial write-off) until stock is entered.
  const wasted = await api(Orders, "POST", `items/${vOrder.items[0].id}/remove-voided`, { ...S, body: { reason: "Dropped on the floor", wasted: true } });
  const sAfterWasteTry = await stockOf();
  const wasteRows = await prisma.inventoryLedger.count({ where: { ...where, txnType: "WASTAGE" } });
  out.void = { wastedStatus: wasted.status, wastedError: wasted.error?.message, wasteRows, stockUnchangedByRefusal: [...sBeforeVoid].every(([k, x]) => sAfterWasteTry.get(k) === x) };
  check("FINDING: a void 'food was made' is refused while the dish's ingredients have no stock (whole removal refused, nothing written)", wasted.status === 422 && wasteRows === 0 && (out.void as { stockUnchangedByRefusal: boolean }).stockUnchangedByRefusal, out.void);
  // "Food not made": the line comes off the bill with no stock movement.
  const notMade = await api(Orders, "POST", `items/${vOrder.items[0].id}/remove-voided`, { ...S, body: { reason: "Not prepared", wasted: false } });
  await settleAfterCommit();
  const sAfterVoid = await stockOf();
  const voidLedger = (await ledgerFor(vOrder.id)).length;
  check("kitchen void, food not made: the manager removes the line; no stock movement, no sale", notMade.status === 200 && voidLedger === 0 && [...sBeforeVoid].every(([k, x]) => sAfterVoid.get(k) === x), { status: notMade.status, error: notMade.error, ledgerRows: voidLedger });
  // Procurement: a GRN from a PENDING supplier is refused; after a SIMULATED owner approval (scratch database only) it posts.
  const hyper = vendors.find((x) => x.gstin === "29AAACZ8867B1ZW")!;
  const olive = matBySku.get("CC-olive_oil")!;
  const grnBody = { outletId, vendorId: hyper.id, lines: [{ materialId: olive.id, qty: 1000, rate: 0.278 }] };
  const refused = await api(Procurement, "POST", "grns", { ...S, body: grnBody, key: "acceptance-grn-0" });
  const approve = await api(Master, "POST", `vendors/${hyper.id}/status`, { ...S, body: { status: "ACTIVE", reason: "SIMULATED owner approval in a disposable acceptance database" } });
  const sBeforeGrn = await stockOf();
  const grn = await api(Procurement, "POST", "grns", { ...S, body: grnBody, key: "acceptance-grn-1" });
  const grnId = (grn.data as { id?: string })?.id ?? "";
  const posted = await api(Procurement, "POST", `grns/${grnId}/post`, { ...S, body: {} });
  const postedAgain = await api(Procurement, "POST", `grns/${grnId}/post`, { ...S, body: {} });
  const sAfterGrn = await stockOf();
  out.grn = { pendingVendorStatus: refused.status, pendingVendorError: refused.error?.message, approve: approve.status, create: grn.status, post: posted.status, postAgain: postedAgain.status, oliveBefore: sBeforeGrn.get(olive.id), oliveAfter: sAfterGrn.get(olive.id) };
  check("GRN: refused from a PENDING supplier; after approval 1 L olive oil (1000 ml) is added once", refused.status === 422 && posted.status === 200 && round((sAfterGrn.get(olive.id) ?? 0) - (sBeforeGrn.get(olive.id) ?? 0)) === 1000, out.grn);

  // ---------------------------------------------------------------- 5b. adjustments, waste with stock, a count, ledger
  // Isolated test data in this scratch database only: the dish's ingredients without stock are ADJUSTED in, so that a
  // "food was made" void can be written off exactly; a stock count then corrects chicken wings; finally every touched
  // material's stock is recomputed from the movements made here (source quantities, not the ledger) and compared with
  // the API and with the ledger.
  const ADJ = 5000; // base units (g / ml / pc)
  const sBeforeAdj = await stockOf();
  const toAdjust = [...want.keys()].map((id) => matBySku.get(`CC-${id}`)!).filter((m) => (sBeforeAdj.get(m.id) ?? 0) < ADJ);
  const adjust = (m: { id: string }, qty: number, reason: string, key: string) => api(Inventory, "POST", "adjustments", { ...S, body: { outletId, materialId: m.id, qty, reason, note: "Acceptance test stock (scratch database only)" }, key });
  const adjStatuses: number[] = [];
  for (const m of toAdjust) adjStatuses.push((await adjust(m, ADJ, "FOUND", `acceptance-adj-${m.sku}`)).status);
  const adjRetry = await adjust(toAdjust[0], ADJ, "FOUND", `acceptance-adj-${toAdjust[0].sku}`);
  const tooMuch = await adjust(toAdjust[0], -10_000_000, "THEFT_OR_LOSS", "acceptance-adj-too-much");
  const sAfterAdj = await stockOf();
  const adjRows = await prisma.inventoryLedger.count({ where: { ...where, txnType: "OTHER_ADJUSTMENT" } });
  out.adjustments = {
    retryStatus: adjRetry.status, tooMuch: { status: tooMuch.status, error: tooMuch.error?.message }, ledgerRows: adjRows,
    rows: toAdjust.map((m) => ({ material: m.name, unit: m.baseUnit?.code, start: round(sBeforeAdj.get(m.id) ?? 0), expected: ADJ, actual: round((sAfterAdj.get(m.id) ?? 0) - (sBeforeAdj.get(m.id) ?? 0)), end: round(sAfterAdj.get(m.id) ?? 0) })),
  };
  check("stock adjustments: +5,000 each, exactly once (a retry with the same key posts nothing); taking out more than is on hand is refused",
    toAdjust.length > 0 && adjStatuses.every((s) => s === 200) && adjRetry.status === 200 && tooMuch.status === 422 && adjRows === toAdjust.length && (out.adjustments as { rows: Array<{ actual: number }> }).rows.every((x) => x.actual === ADJ), out.adjustments);

  // A kitchen void after the food was made, now that every ingredient is in stock: written off as waste, exactly.
  const w = await api(Orders, "POST", "", { ...S, body: { outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dishItem.id, qty: 1 }] }, key: "acceptance-order-4-key" });
  const wOrder = w.data as { id: string; items: Array<{ id: string }> };
  const wKot = ((await api(Kitchen, "GET", `kots?outletId=${outletId}`, S)).data as Array<{ id: string; orderId: string }>).find((k) => k.orderId === wOrder.id);
  await api(Kitchen, "POST", `kots/${wKot?.id}/status`, { ...S, body: { status: "CANCELLED" } });
  await (Reauth as unknown as { POST: (r: InstanceType<typeof NextRequest>) => Promise<Response> }).POST(req("POST", "/api/auth/reauth", { session, body: { password: PASSWORD, scope: "order.void_item" } }));
  const sBeforeWaste = await stockOf();
  const wasteMade = await api(Orders, "POST", `items/${wOrder.items[0].id}/remove-voided`, { ...S, body: { reason: "Dropped on the floor", wasted: true } });
  const wasteAgain = await api(Orders, "POST", `items/${wOrder.items[0].id}/remove-voided`, { ...S, body: { reason: "Dropped on the floor", wasted: true } });
  await settleAfterCommit();
  const sAfterWaste = await stockOf();
  const wantWaste = expectedUse(pick, 1);
  const wasteLedger = await prisma.inventoryLedger.findMany({ where: { ...where, txnType: "WASTAGE" } });
  const wasteTable = [...wantWaste].map(([id, q]) => { const m = matBySku.get(`CC-${id}`)!; return { material: m.name, unit: m.baseUnit?.code, start: round(sBeforeWaste.get(m.id) ?? 0), expected: round(q), actual: round((sBeforeWaste.get(m.id) ?? 0) - (sAfterWaste.get(m.id) ?? 0)), end: round(sAfterWaste.get(m.id) ?? 0) }; });
  out.waste = { status: wasteMade.status, error: wasteMade.error?.message, againStatus: wasteAgain.status, ledgerRows: wasteLedger.length, rows: wasteTable };
  check("kitchen void, food was made, ingredients in stock: written off as waste exactly as the recipe; a repeat writes nothing",
    wasteMade.status === 200 && wasteAgain.status !== 200 && wasteLedger.length === wantWaste.size && wasteTable.every((x) => Math.abs(x.expected - x.actual) < 1e-6), out.waste);

  // A stock count: chicken wings are counted 250 g short; approving posts one correction; approving again posts nothing.
  const wingsM = matBySku.get("CC-chk_wings")!;
  const book = round((await stockOf()).get(wingsM.id) ?? 0);
  const cnt = await api(Inventory, "POST", "counts", { ...S, body: { outletId } });
  const cntId = (cnt.data as { id?: string })?.id ?? "";
  const counted = [
    cnt.status,
    (await api(Inventory, "POST", `counts/${cntId}/start`, { ...S, body: { materialIds: [wingsM.id] } })).status,
    (await api(Inventory, "POST", `counts/${cntId}/entries`, { ...S, body: { entries: [{ materialId: wingsM.id, physicalQty: book - 250 }] } })).status,
    (await api(Inventory, "POST", `counts/${cntId}/submit`, { ...S, body: {} })).status,
    (await api(Inventory, "POST", `counts/${cntId}/approve`, { ...S, body: {} })).status,
  ];
  const approveAgain = await api(Inventory, "POST", `counts/${cntId}/approve`, { ...S, body: {} });
  const afterCount = round((await stockOf()).get(wingsM.id) ?? 0);
  const countLedger = await prisma.inventoryLedger.findMany({ where: { ...where, sourceId: cntId } });
  out.count = { statuses: counted, approveAgain: approveAgain.status, wings: { start: book, physical: book - 250, expected: -250, actual: round(afterCount - book), end: afterCount }, ledger: countLedger.map((r) => ({ txnType: r.txnType, qty: Number(r.qty) })) };
  check("stock count: wings counted 250 g short → one correction of −250 g, stock = the count; approving again posts nothing",
    counted.every((s) => s === 200) && approveAgain.status !== 200 && afterCount === book - 250 && countLedger.length === 1 && Number(countLedger[0].qty) === -250, out.count);

  // Ledger consistency: for EVERY material the API stock equals the sum of its ledger rows; and each touched material
  // equals what the sources say it must be: opening sheet − the paid sale + adjustment − waste (+ GRN, − count).
  const finalStock = await stockOf();
  const ledgerSums = new Map((await prisma.inventoryLedger.groupBy({ by: ["materialId"], where: { ...where, outletId }, _sum: { qty: true } })).map((g) => [g.materialId, round(Number(g._sum.qty ?? 0))]));
  const ledgerMismatch = [...new Set([...finalStock.keys(), ...ledgerSums.keys()])].filter((id) => Math.abs((finalStock.get(id) ?? 0) - (ledgerSums.get(id) ?? 0)) > 1e-6);
  const openingBase = new Map<string, number>(review.OPENING_STOCK.map((o) => [o.id as string, o.qty * 1000]));
  const finalTable = [...new Set([...want.keys(), ...wantWaste.keys(), "olive_oil"])].map((id) => {
    const m = matBySku.get(`CC-${id}`)!;
    const expected = round((openingBase.get(id) ?? 0) - (want.get(id) ?? 0) + (toAdjust.some((x) => x.id === m.id) ? ADJ : 0) - (wantWaste.get(id) ?? 0) + (id === "olive_oil" ? 1000 : 0) - (id === "chk_wings" ? 250 : 0));
    return { material: m.name, unit: m.baseUnit?.code, opening: openingBase.get(id) ?? 0, expected, api: round(finalStock.get(m.id) ?? 0), ledger: ledgerSums.get(m.id) ?? 0 };
  });
  out.ledger = {
    materialsWithMovements: ledgerSums.size, mismatches: ledgerMismatch,
    byType: Object.fromEntries((await prisma.inventoryLedger.groupBy({ by: ["txnType"], where, _count: true, _sum: { qty: true } })).map((g) => [g.txnType, { rows: g._count, qty: round(Number(g._sum.qty ?? 0)) }])),
    finalTable,
  };
  check("ledger consistency: API stock = ledger for every material; touched materials = opening − sale + adjustment − waste + GRN − count, from the sources",
    ledgerMismatch.length === 0 && finalTable.every((x) => Math.abs(x.expected - x.api) < 1e-6 && Math.abs(x.api - x.ledger) < 1e-6), out.ledger);

  // ---------------------------------------------------------------- backup / restore of the resulting state
  const open = (f: string) => new PrismaClient({ datasources: { db: { url: sqliteUrl(f) } } });
  const manifest = await createVerifiedBackup({ db: prisma, open, backupDir: backups, reason: "manual", appVersion: "acceptance" });
  migrate(restored);
  const fallback = path.join(W, "restored", "pre-restore.db");
  fs.copyFileSync(restored, fallback);
  const verify = async (f: string) => { const x = await verifyBackupFile(open, f).catch((e) => ({ ok: false, error: String(e) })); return { ok: x.ok, error: "error" in x ? (x as { error?: string }).error : undefined }; };
  await swapInDatabase({ dbFile: restored, candidate: path.join(backups, manifest.file), fallback, verify, migrate: async () => migrate(restored) });
  const rdb = open(restored);
  const stockSum = async (d: PrismaClient) => Object.fromEntries((await d.inventoryLedger.groupBy({ by: ["materialId"], where, _sum: { qty: true } })).map((g) => [g.materialId, Number(g._sum.qty)]));
  const [a, b] = [await stockSum(prisma as unknown as PrismaClient), await stockSum(rdb)];
  const rOrder = await rdb.order.findUniqueOrThrow({ where: { id: order!.id } });
  check("backup → restore keeps the whole resulting state (stock per material, the paid order, menu, recipes)",
    JSON.stringify(a) === JSON.stringify(b) && rOrder.status === "PAID" && (await rdb.menuItem.count({ where })) === db.menuItems && (await rdb.recipeLine.count({ where: { organizationId: org } })) === db.recipeLines,
    { backup: manifest.file, integrity: manifest.integrity });
  await rdb.$disconnect();
  await prisma.$disconnect();

  out.checks = checks;
  console.log(JSON.stringify(out, null, 1));
  const failedChecks = checks.filter((x) => !x.ok);
  console.log(failedChecks.length ? `ACCEPTANCE: ${failedChecks.length} of ${checks.length} checks FAILED` : `ACCEPTANCE PASSED (${checks.length} checks)`);
  if (failedChecks.length) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
