/**
 * Setup / onboarding workflow over the REAL route handlers, sessions and
 * services, against the vitest database (SQLite by default). No mocks.
 *
 *   Menu import → recipe draft import → review / approval (/api/recipes)
 *   → opening stock → status → completion (+ the owner redirect guard)
 *
 * Also: 401 / 403 / cross-organization behaviour, invalid payloads, duplicate
 * and retry policies, transaction rollback after rows were written (a real
 * database failure injected with a trigger), and the setup screen's own API
 * client reading the real responses.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { createSession } from "@/server/auth/session";
import { systemContext } from "@/server/auth/context";
import { SESSION_COOKIE } from "@/constants/auth";
import type { AccessContext } from "@/server/db/scope";
import { createMenuItem } from "@/server/services/menu";
import { parseMenuCSV, validateMenuImport } from "@/server/services/menuImport";
import { setupRedirectFor } from "@/lib/auth/setupCheck";
import { api, ApiError } from "@/lib/api/client";
import { rowErrorsOf, stockPayload, type SetupStatus } from "@/features/backoffice/setup";
import * as SetupRoute from "@/app/api/setup/[[...path]]/route";
import * as RecipesRoute from "@/app/api/recipes/[[...path]]/route";

const RUN = Date.now().toString(36);
const pg = /^postgres(ql)?:/.test(process.env.DATABASE_URL ?? "");
let orgId: string, A: string, org2: string, foreignOrg: string;
let owner: string, manager: string, kitchen: string, owner2: string, foreignOwner: string;
let ownerCtx: AccessContext;

type Mod = Record<string, (req: NextRequest, c: { params: Promise<{ path?: string[] }> }) => Promise<Response>>;
const MOUNTS: Array<[string, unknown]> = [["/api/setup", SetupRoute], ["/api/recipes", RecipesRoute]];

/** Dispatch a request to the real route handler that serves `url` (as Next's file router would). */
async function dispatch(url: URL, init: { method: string; headers: Record<string, string>; body?: string }) {
  const hit = MOUNTS.find(([prefix]) => url.pathname === prefix || url.pathname.startsWith(`${prefix}/`));
  if (!hit) throw new Error(`no route mounted for ${url.pathname}`);
  const segs = url.pathname.slice(hit[0].length).split("/").filter(Boolean);
  const req = new NextRequest(url, { method: init.method, headers: { host: "localhost", ...init.headers }, body: init.body });
  return (hit[1] as Mod)[init.method](req, { params: Promise.resolve({ path: segs.length ? segs : undefined }) });
}
async function call(method: string, p: string, opts: { token?: string; body?: unknown; origin?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers.cookie = `${SESSION_COOKIE}=${opts.token}`;
  if (opts.origin) headers.origin = opts.origin;
  const res = await dispatch(new URL(`http://localhost${p}`), { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function session(org: string, role: string, outlet: string | null) {
  const u = await prisma.user.create({ data: { organizationId: org, email: `${role}-${RUN}-${Math.random().toString(36).slice(2, 7)}@setup.test`, name: role, passwordHash: "not-a-real-hash" } });
  await prisma.membership.create({ data: { organizationId: org, userId: u.id, outletId: outlet, role } });
  return (await createSession(prisma, u.id)).token;
}
/**
 * Make the database itself reject INSERTs of `name` into `table` (a real failure in the middle of the
 * import's transaction, after earlier rows were written). SQLite: RAISE(ABORT); PostgreSQL: a PL/pgSQL
 * trigger that RAISEs. Returns the cleanup.
 */
async function poison(table: "MenuItem" | "Recipe", name: string, tag: string): Promise<() => Promise<void>> {
  const id = `setup_poison_${tag}_${RUN}`.toLowerCase();
  const literal = name.replace(/'/g, "''");
  if (pg) {
    await prisma.$executeRawUnsafe(`CREATE FUNCTION ${id}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."name" = '${literal}' THEN RAISE EXCEPTION 'injected failure'; END IF; RETURN NEW; END $$;`);
    await prisma.$executeRawUnsafe(`CREATE TRIGGER ${id} BEFORE INSERT ON "${table}" FOR EACH ROW EXECUTE FUNCTION ${id}();`);
    return async () => {
      await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${id} ON "${table}";`);
      await prisma.$executeRawUnsafe(`DROP FUNCTION IF EXISTS ${id}();`);
    };
  }
  await prisma.$executeRawUnsafe(`CREATE TRIGGER ${id} BEFORE INSERT ON "${table}" WHEN NEW."name" = '${literal}' BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`);
  return async () => { await prisma.$executeRawUnsafe(`DROP TRIGGER IF EXISTS ${id};`); };
}
const counts = async (org: string) => ({
  categories: await prisma.menuCategory.count({ where: { organizationId: org } }),
  items: await prisma.menuItem.count({ where: { organizationId: org } }),
  recipes: await prisma.recipe.count({ where: { organizationId: org } }),
  versions: await prisma.recipeVersion.count({ where: { organizationId: org } }),
  lines: await prisma.recipeLine.count({ where: { organizationId: org } }),
  ledger: await prisma.inventoryLedger.count({ where: { organizationId: org } }),
});

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Setup Flow ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SFA${RUN}`, name: "Setup A" } })).id;
  org2 = (await prisma.organization.create({ data: { name: `Setup Flow 2 ${RUN}` } })).id;
  await prisma.outlet.create({ data: { organizationId: org2, code: `SF2${RUN}`, name: "Setup 2" } });
  foreignOrg = (await prisma.organization.create({ data: { name: `Setup Foreign ${RUN}` } })).id;
  owner = await session(orgId, "OWNER", null);
  manager = await session(orgId, "MANAGER", A);
  kitchen = await session(orgId, "KITCHEN", A);
  owner2 = await session(org2, "OWNER", null);
  foreignOwner = await session(foreignOrg, "OWNER", null);
  ownerCtx = { userId: `owner-${RUN}`, organizationId: orgId, outletIds: [A], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };

  // Test fixtures (a test organization; not CodersCafe data): units, conversions, materials.
  const unit = async (code: string, kind: string) => (await prisma.unit.create({ data: { organizationId: orgId, code, name: code, kind } })).id;
  const kg = await unit("kg", "WEIGHT"), g = await unit("g", "WEIGHT"), l = await unit("l", "VOLUME"), ml = await unit("ml", "VOLUME");
  await unit("pc", "COUNT");
  await prisma.unitConversion.create({ data: { organizationId: orgId, fromUnitId: g, toUnitId: kg, factor: 0.001 } });
  await prisma.unitConversion.create({ data: { organizationId: orgId, fromUnitId: ml, toUnitId: l, factor: 0.001 } });
  const mat = (name: string, baseUnitId: string, active = true) => prisma.material.create({ data: { organizationId: orgId, sku: `${name}-${Math.random().toString(36).slice(2, 8)}`, name, baseUnitId, active } });
  await mat("Paneer", kg); await mat("Butter", kg); await mat("Cream", l); await mat("Onion", kg);
  await mat("Old Ghee", kg, false); // inactive
  await mat("Salt", kg); await mat("Salt", kg); // ambiguous name
  // A material that exists only in ANOTHER organization.
  const fkg = (await prisma.unit.create({ data: { organizationId: foreignOrg, code: "kg", name: "kg", kind: "WEIGHT" } })).id;
  await prisma.material.create({ data: { organizationId: foreignOrg, sku: `saffron-${RUN}`, name: "Saffron", baseUnitId: fkg } });
});

afterAll(async () => { await prisma.$disconnect(); });

const MENU_CSV = [
  "category,itemName,price,isVeg,gst,description",
  'Mains,Test Paneer Curry,209,true,5,"Paneer, gravy"',
  "Starters,Test Onion Rings,99,veg,,Crisp rings, with dip",
  "Mains,Test Butter Toast,120.5,true,0,Toast",
].join("\n");

describe("setup endpoints: authentication and origin", () => {
  it("every endpoint answers 401 without a session and 403 for a cross-site request", async () => {
    const endpoints: Array<[string, string, unknown?]> = [
      ["GET", "/api/setup/status"], ["POST", "/api/setup/complete"],
      ["POST", "/api/setup/menu/validate", { csv: MENU_CSV }], ["POST", "/api/setup/menu/import", { csv: MENU_CSV }],
      ["POST", "/api/setup/recipes/validate", { recipes: [] }], ["POST", "/api/setup/recipes/import", { recipes: [] }],
      ["POST", "/api/setup/opening-stock/validate", { items: [] }], ["POST", "/api/setup/opening-stock", { outletId: A, items: [] }],
    ];
    for (const [method, p, body] of endpoints) {
      expect((await call(method, p, { body })).status, `${method} ${p}`).toBe(401);
      if (method === "POST") expect((await call(method, p, { body, token: owner, origin: "https://evil.example" })).status, `${method} ${p} cross-site`).toBe(403);
    }
    // The removed duplicate endpoints no longer exist (staff and recipe review use /api/staff and /api/recipes).
    expect((await call("POST", "/api/setup/staff", { token: owner, body: { staff: [] } })).status).toBe(404);
    expect((await call("GET", "/api/setup/roles", { token: owner })).status).toBe(404);
    expect(await counts(orgId)).toMatchObject({ categories: 0, items: 0, recipes: 0, ledger: 0 });
  });
});

describe("menu import", () => {
  it("validate lists every bad row; an invalid file imports nothing", async () => {
    const bad = ["category,itemName,price,isVeg", "Mains,Dup Dish,100,true", "Mains,dup dish,110,true", "Mains,Free Dish,0,true", "Mains,Mystery Dish,50,maybe"].join("\n");
    const v = await call("POST", "/api/setup/menu/validate", { token: owner, body: { csv: bad } });
    expect(v.status).toBe(200);
    expect(v.json.data.summary).toEqual({ total: 4, valid: 0, invalid: 4 });
    expect(v.json.data.invalid.map((r: { row: number }) => r.row)).toEqual([2, 3, 4, 5]);
    expect(v.json.data.duplicates).toEqual([{ itemName: "Dup Dish", count: 2, rows: [2, 3] }]);

    const header = await call("POST", "/api/setup/menu/validate", { token: owner, body: { csv: "name,cost\nX,1" } });
    expect([header.status, header.json.error.message]).toEqual([422, expect.stringMatching(/missing column/)]);

    const imp = await call("POST", "/api/setup/menu/import", { token: owner, body: { csv: bad } });
    expect(imp.status).toBe(422);
    expect(imp.json.error.details.invalid).toHaveLength(4);
    expect(await counts(orgId)).toMatchObject({ categories: 0, items: 0 });
  });

  it("needs an org-wide role with menu.manage", async () => {
    expect((await call("POST", "/api/setup/menu/import", { token: kitchen, body: { csv: MENU_CSV } })).status).toBe(403);
    expect((await call("POST", "/api/setup/menu/import", { token: manager, body: { csv: MENU_CSV } })).status).toBe(403); // outlet-level manager
    expect((await counts(orgId)).items).toBe(0);
  });

  it("imports categories and items exactly as written; a second import is refused (409) and changes nothing", async () => {
    const res = await call("POST", "/api/setup/menu/import", { token: owner, body: { csv: MENU_CSV } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ ok: true, data: { categoriesCreated: 2, categoriesReused: 0, itemsCreated: 3 } });
    const items = await prisma.menuItem.findMany({ where: { organizationId: orgId }, include: { category: true }, orderBy: { name: "asc" } });
    expect(items.map((i) => [i.name, i.category?.name, Number(i.price), i.isVeg, Number(i.taxPct), i.description])).toEqual([
      ["Test Butter Toast", "Mains", 120.5, true, 0, "Toast"],
      ["Test Onion Rings", "Starters", 99, true, 5, "Crisp rings, with dip"],
      ["Test Paneer Curry", "Mains", 209, true, 5, "Paneer, gravy"],
    ]);
    const before = await counts(orgId);
    const again = await call("POST", "/api/setup/menu/import", { token: owner, body: { csv: MENU_CSV } });
    expect(again.status).toBe(409);
    expect(await counts(orgId)).toEqual(before);
  });

  it("the committed CodersCafe menu file parses with no invalid rows and keeps full descriptions", () => {
    const csv = fs.readFileSync(path.join(process.cwd(), "data", "coderscafe-menu.csv"), "utf8");
    const rows = parseMenuCSV(csv);
    const result = validateMenuImport(rows);
    expect(result.summary.invalid).toBe(0);
    expect(result.duplicates).toEqual([]);
    expect(result.summary.valid).toBe(rows.length);
    expect(result.valid.find((i) => i.itemName === "Paneer Butter Masala")?.description).toBe("Paneer 120g, Makhani gravy 250g, Butter 10g, Fresh cream 15ml, Kasuri methi, Coriander");
  });

  it("a database failure on a later row rolls back every category and item (trigger-injected)", async () => {
    const cleanup = await poison("MenuItem", `Poison ${RUN}`, "menu");
    try {
      const csv = ["category,itemName,price,isVeg", "Alpha,First Dish,10,true", "Beta,Second Dish,20,false", `Beta,Poison ${RUN},30,true`].join("\n");
      const res = await call("POST", "/api/setup/menu/import", { token: owner2, body: { csv } });
      expect(res.status).toBe(500);
      expect(await counts(org2)).toMatchObject({ categories: 0, items: 0 });
    } finally {
      await cleanup();
    }
  });
});

describe("recipe import, review and approval", () => {
  const good = [
    { itemName: "Test Paneer Curry", yieldQty: 1, ingredients: [{ ingredientName: "paneer", qty: 120, unit: "g" }, { ingredientName: "Cream", qty: 15, unit: "ml", wastagePct: 5 }] },
    { itemName: "test onion rings", yieldQty: 1, yieldUnit: "pc", ingredients: [{ ingredientName: "Onion", qty: 100, unit: "g" }] },
    { itemName: "Test Butter Toast", yieldQty: 1, estimated: true, foodCost: 12.5, ingredients: [{ ingredientName: "Butter", qty: 10, unit: "g" }] },
  ];

  it("unknown, ambiguous, inactive, cross-organization materials and bad units reject the whole import", async () => {
    const before = await counts(orgId);
    const bad = await call("POST", "/api/setup/recipes/import", { token: owner, body: { recipes: [
      good[0],
      { itemName: "Test Onion Rings", yieldQty: 1, ingredients: [{ ingredientName: "Dragonfruit", qty: 1, unit: "g" }, { ingredientName: "Salt", qty: 1, unit: "g" }, { ingredientName: "Old Ghee", qty: 1, unit: "g" }, { ingredientName: "Saffron", qty: 1, unit: "g" }] },
      { itemName: "Test Butter Toast", yieldQty: 1, ingredients: [{ ingredientName: "Butter", qty: 1, unit: "ml" }, { ingredientName: "Paneer", qty: 1, unit: "tsp" }] },
      { itemName: "No Such Dish", yieldQty: 1, ingredients: [{ ingredientName: "Onion", qty: 1, unit: "g" }] },
    ] } });
    expect(bad.status).toBe(422);
    const errors = bad.json.error.details.errors as Array<{ row: number; error: string }>;
    expect(errors.map((e) => e.row)).toEqual([2, 3, 4]);
    expect(errors[0].error).toMatch(/"Dragonfruit": material not found.*"Salt": ambiguous.*"Old Ghee": material is inactive.*"Saffron": material not found/);
    expect(errors[1].error).toMatch(/"Butter": unit "ml" cannot be converted.*"Paneer": unit "tsp" not found/);
    expect(errors[2].error).toMatch(/menu item not found/);
    expect(await counts(orgId)).toEqual(before); // the valid first recipe was not written either

    const fmt = await call("POST", "/api/setup/recipes/validate", { token: owner, body: { recipes: [good[0], { ...good[0], itemName: "TEST PANEER CURRY" }, { itemName: "X", yieldQty: 0, ingredients: [] }] } });
    expect(fmt.json.data.summary).toEqual({ valid: 0, invalid: 3, duplicates: 1 });
  });

  // Stage A (2026-11-03): recipes are the shared catalogue. recipe.manage counts through an organization-wide role or at
  // EVERY active outlet, so this one-outlet organization's Manager may import (tests/auth/stage-a-rbac.test.ts); a
  // manager of one outlet among several may not. Imported versions stay DRAFT; approval is the Owner's.
  it("kitchen staff and a manager of one outlet among several cannot import recipes", async () => {
    expect((await call("POST", "/api/setup/recipes/import", { token: kitchen, body: { recipes: good } })).status).toBe(403);
    const multi = (await prisma.organization.create({ data: { name: `Setup multi ${RUN}` } })).id;
    const m1 = (await prisma.outlet.create({ data: { organizationId: multi, code: `SFM1${RUN}`, name: "Multi 1" } })).id;
    await prisma.outlet.create({ data: { organizationId: multi, code: `SFM2${RUN}`, name: "Multi 2" } });
    const partialManager = await session(multi, "MANAGER", m1);
    expect((await call("POST", "/api/setup/recipes/import", { token: partialManager, body: { recipes: good } })).status).toBe(403);
    expect((await call("POST", "/api/setup/recipes/import", { token: foreignOwner, body: { recipes: good } })).status).toBe(422); // their org has none of these menu items
    expect((await counts(orgId)).recipes).toBe(0);
  });

  it("imports DRAFT versions only; a retry is refused; approval goes through /api/recipes", async () => {
    const res = await call("POST", "/api/setup/recipes/import", { token: owner, body: { recipes: good } });
    expect(res.status).toBe(200);
    expect(res.json.data.importedCount).toBe(3);
    const versions = await prisma.recipeVersion.findMany({ where: { organizationId: orgId }, include: { lines: true, recipe: { include: { menuItem: true } } } });
    expect(versions.every((v) => v.status === "DRAFT" && v.approvedAt === null)).toBe(true);
    const curry = versions.find((v) => v.recipe.menuItem?.name === "Test Paneer Curry")!;
    expect(curry.lines.map((l) => [Number(l.qty), Number(l.wastagePct)]).sort()).toEqual([[120, 0], [15, 5]]);
    const toast = versions.find((v) => v.recipe.menuItem?.name === "Test Butter Toast")!;
    expect([toast.estimated, toast.notes]).toEqual([true, "Source food cost estimate: 12.5"]);

    const status = await call("GET", "/api/setup/status", { token: owner });
    expect(status.json.data).toMatchObject({ recipes: 3, approvedRecipes: 0, draftRecipes: 3 });

    const before = await counts(orgId);
    const retry = await call("POST", "/api/setup/recipes/import", { token: owner, body: { recipes: [good[0]] } });
    expect([retry.status, retry.json.error.details.errors[0].error]).toEqual([422, expect.stringMatching(/already has a recipe/)]);
    expect(await counts(orgId)).toEqual(before);

    expect((await call("POST", `/api/recipes/versions/${curry.id}/approve`, { token: kitchen })).status).toBe(403);
    const ok = await call("POST", `/api/recipes/versions/${curry.id}/approve`, { token: owner });
    expect([ok.status, ok.json.data.status]).toEqual([200, "APPROVED"]);
    const blocked = await call("POST", `/api/recipes/versions/${toast.id}/approve`, { token: owner });
    expect([blocked.status, blocked.json.error.message]).toEqual([422, expect.stringMatching(/estimated quantities/)]);
    expect((await call("GET", "/api/setup/status", { token: owner })).json.data).toMatchObject({ approvedRecipes: 1, draftRecipes: 2 });
  });

  it("a database failure on a later recipe rolls back every recipe, version and line (trigger-injected)", async () => {
    const sys = systemContext(orgId, [A]);
    await createMenuItem(sys, { name: `Rollback One ${RUN}`, price: 10 });
    await createMenuItem(sys, { name: `Rollback Two ${RUN}`, price: 10 });
    const cleanup = await poison("Recipe", `Rollback Two ${RUN}`, "recipe");
    try {
      const before = await counts(orgId);
      const res = await call("POST", "/api/setup/recipes/import", { token: owner, body: { recipes: [
        { itemName: `Rollback One ${RUN}`, yieldQty: 1, ingredients: [{ ingredientName: "Onion", qty: 5, unit: "g" }] },
        { itemName: `Rollback Two ${RUN}`, yieldQty: 1, ingredients: [{ ingredientName: "Onion", qty: 5, unit: "g" }] },
      ] } });
      expect(res.status).toBe(500);
      expect(await counts(orgId)).toEqual(before);
    } finally {
      await cleanup();
    }
  });
});

describe("opening stock, status and completion", () => {
  it("opening stock through the setup router posts once and replays without duplicates", async () => {
    const body = { outletId: A, items: [{ ingredientName: "Paneer", quantity: 5, unit: "kg", costPerUnit: 300 }, { ingredientName: "Cream", quantity: 2000, unit: "ml", costPerUnit: 0.2 }] };
    const first = await call("POST", "/api/setup/opening-stock", { token: manager, body });
    expect(first.json.data).toMatchObject({ importedCount: 2, replayedCount: 0, totalValue: "1900.00" });
    const ledger = (await counts(orgId)).ledger;
    const replay = await call("POST", "/api/setup/opening-stock", { token: manager, body });
    expect(replay.json.data).toMatchObject({ importedCount: 0, replayedCount: 2 });
    expect((await counts(orgId)).ledger).toBe(ledger);
    expect((await call("POST", "/api/setup/opening-stock", { token: foreignOwner, body })).status).toBe(404);
  });

  it("status is per organization; only an org-wide owner completes; completion is idempotent and ends the redirect", async () => {
    const s = await call("GET", "/api/setup/status", { token: owner });
    expect(s.json.data).toEqual({
      setupCompleted: false, menuItems: (await counts(orgId)).items, recipes: 3, approvedRecipes: 1, draftRecipes: 2, openingStockLines: 2, people: expect.any(Number),
      // Roadmap G-40: the path to a first bill.
      tables: expect.any(Number), printers: expect.any(Number), firstBillAt: null, startedAt: expect.any(String),
    });
    expect((await call("GET", "/api/setup/status", { token: foreignOwner })).json.data).toMatchObject({ setupCompleted: false, menuItems: 0, openingStockLines: 0 });

    expect(await setupRedirectFor(ownerCtx, "/dashboard")).toBe("/setup?next=%2Fdashboard");
    expect(await setupRedirectFor(ownerCtx, "/setup")).toBeNull(); // never to itself
    expect(await setupRedirectFor(ownerCtx, "/master/materials")).toBeNull(); // setup depends on it
    expect(await setupRedirectFor(ownerCtx, null)).toBeNull(); // no path header: no guess
    expect(await setupRedirectFor({ ...ownerCtx, roles: ["MANAGER"], orgRoles: [], isOrgWide: false }, "/dashboard")).toBeNull();

    expect((await call("POST", "/api/setup/complete", { token: manager })).status).toBe(403);
    expect((await call("POST", "/api/setup/complete", { token: kitchen })).status).toBe(403);
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: orgId } })).setupCompleted).toBe(false);

    const done = await call("POST", "/api/setup/complete", { token: owner });
    expect(done.json).toEqual({ ok: true, data: { setupCompleted: true, changed: true } });
    expect((await call("POST", "/api/setup/complete", { token: owner })).json.data).toEqual({ setupCompleted: true, changed: false });
    expect(await prisma.auditLog.count({ where: { organizationId: orgId, entityType: "OrganizationSetup" } })).toBe(1);
    expect((await call("GET", "/api/setup/status", { token: owner })).json.data.setupCompleted).toBe(true);
    expect(await setupRedirectFor(ownerCtx, "/dashboard")).toBeNull();
    expect((await prisma.organization.findUniqueOrThrow({ where: { id: foreignOrg } })).setupCompleted).toBe(false);
  });
});

describe("the setup screen's API client against the real handlers", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });
  /** The browser sends the session cookie itself; here the stub adds it and hands the request to the route handler. */
  const as = (token: string) => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://localhost");
      return dispatch(url, { method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string>), cookie: `${SESSION_COOKIE}=${token}` }, body: init?.body as string | undefined });
    }) as typeof fetch;
  };

  it("unwraps { ok, data } and turns a 422 into per-row errors the screen lists", async () => {
    as(owner);
    const status = await api<SetupStatus>("/api/setup/status");
    expect(status).toMatchObject({ setupCompleted: true, menuItems: (await counts(orgId)).items });

    const items = stockPayload([
      { ingredientName: "Onion", quantity: "3", unit: "kg", costPerUnit: "", batchNo: "" },
      { ingredientName: "Nope", quantity: "1", unit: "kg", costPerUnit: "2.5", batchNo: " B1 " },
      { ingredientName: "", quantity: "", unit: "", costPerUnit: "", batchNo: "" }, // an empty row is dropped
    ]);
    expect(items).toEqual([{ ingredientName: "Onion", quantity: 3, unit: "kg" }, { ingredientName: "Nope", quantity: 1, unit: "kg", costPerUnit: 2.5, batchNo: "B1" }]);
    const err = await api("/api/setup/opening-stock", { method: "POST", body: { outletId: A, items } }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(422);
    expect(rowErrorsOf(err)).toEqual([{ row: 2, ingredientName: "Nope", error: "material not found in inventory" }]);

    const menuErr = await api("/api/setup/menu/import", { method: "POST", body: { csv: "category,itemName,price,isVeg\nX,Y,0,true" } }).catch((e) => e);
    expect(rowErrorsOf(menuErr)).toEqual([expect.objectContaining({ row: 2, error: expect.stringMatching(/price must be a positive number/) })]);

    as(kitchen);
    const forbidden: unknown = await api("/api/setup/complete", { method: "POST" }).catch((e: unknown) => e);
    expect(forbidden).toBeInstanceOf(ApiError);
    expect([(forbidden as ApiError).status, rowErrorsOf(forbidden)]).toEqual([403, []]);
  });
});
