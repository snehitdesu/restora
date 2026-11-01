/**
 * Setup API: recipe and opening-stock tests.
 *
 * The first two describe blocks are pure (no database). The opening-stock
 * import blocks below run the real service, ledger service and route against
 * the vitest SQLite database — no mocks.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { createSession } from "@/server/auth/session";
import { SESSION_COOKIE } from "@/constants/auth";
import { type AccessContext, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { currentQuantity, getAvgCost } from "@/server/services/inventory";
import { importOpeningStock, validateStockImport, type StockImportItem } from "@/server/services/stockImport";
import * as SetupRoute from "@/app/api/setup/[[...path]]/route";
import { num } from "@/domain/money";

// (The former "Recipe Setup API" block only compared literals; recipe import is
// tested against the database in tests/integration/setup-complete-workflow.test.ts.)

describe("Opening Stock Setup API", () => {
  it("should validate positive quantities", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Flour",
        quantity: 100,
        unit: "kg",
        costPerUnit: 50,
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(1);
    expect(result.summary.invalid).toBe(0);
  });

  it("should reject zero or negative quantities", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Sugar",
        quantity: 0,
        unit: "kg",
      },
      {
        ingredientName: "Salt",
        quantity: -10,
        unit: "kg",
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.invalid).toBe(2);
  });

  it("should reject missing ingredient name", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "",
        quantity: 100,
        unit: "kg",
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.invalid).toBe(1);
  });

  it("should handle cost tracking", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Paneer",
        quantity: 50,
        unit: "kg",
        costPerUnit: 300,
      },
      {
        ingredientName: "Butter",
        quantity: 20,
        unit: "kg",
        costPerUnit: 400,
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(2);
    expect(items[0].costPerUnit).toBe(300);
    expect(items[1].costPerUnit).toBe(400);
  });

  it("should validate batch numbers are optional", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Milk",
        quantity: 100,
        unit: "liters",
        batchNo: "BATCH-001",
      },
      {
        ingredientName: "Oil",
        quantity: 50,
        unit: "liters",
        // No batch number
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(2);
  });

  it("rejects duplicate ingredient rows (case-insensitive), inconsistent costs and non-numeric quantities", () => {
    const result = validateStockImport([
      { ingredientName: "Tomato", quantity: 1, unit: "kg" },
      { ingredientName: "  TOMATO ", quantity: 2, unit: "kg" },
      { ingredientName: "Rice", quantity: 2, unit: "kg", costPerUnit: 10, totalCost: 25 },
      { ingredientName: "Dal", quantity: "3", unit: "kg" },
    ]);
    expect(result.summary).toEqual({ valid: 1, invalid: 3 });
    expect(result.invalid.map((r) => r.row)).toEqual([2, 3, 4]);
    expect(result.invalid[0].error).toMatch(/duplicate/);
    expect(result.invalid[1].error).toMatch(/does not match totalCost/);
    expect(result.invalid[2].error).toMatch(/quantity must be positive/);
  });
});

// ------------------------------------------------------------------
// Database-backed: the real service, the real ledger service it delegates to,
// and the SQLite test database (vitest.config.ts). No mocks.
// ------------------------------------------------------------------
const RUN = Date.now().toString(36);
let orgId: string, A: string, B: string, foreignOrg: string, foreignOutlet: string;
let kg: string, g: string;
let sys: AccessContext, store: AccessContext, kitchen: AccessContext, storeB: AccessContext, owner: AccessContext;

const role = (id: string, outlet: string, r: string): AccessContext => ({ userId: `${id}-${RUN}`, organizationId: orgId, outletIds: [outlet], roles: [r], outletRoles: { [outlet]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const mat = (org: string, name: string, unit: string) => prisma.material.create({ data: { organizationId: org, sku: `${name}-${RUN}-${Math.random().toString(36).slice(2, 7)}`, name, baseUnitId: unit } }).then((m) => m.id);
const qty = async (outletId: string, materialId: string) => num(await currentQuantity(prisma, sys, outletId, materialId));
async function snapshot() {
  const where = { organizationId: orgId };
  return {
    ledger: await prisma.inventoryLedger.count({ where }),
    costs: await prisma.outletMaterialCost.count({ where }),
    audits: await prisma.auditLog.count({ where: { ...where, entityType: "OpeningStock" } }),
  };
}
/** Every procurement / payable record the organization has: opening stock must create none. */
async function procurementCounts(org: string) {
  const where = { organizationId: org };
  return {
    goodsReceipts: await prisma.goodsReceipt.count({ where }),
    goodsReceiptLines: await prisma.goodsReceiptLine.count({ where }),
    purchaseOrders: await prisma.purchaseOrder.count({ where }),
    purchaseBills: await prisma.purchaseBill.count({ where }),
    vendorPayments: await prisma.vendorPayment.count({ where }),
    vendors: await prisma.vendor.count({ where }),
  };
}
const NONE = { goodsReceipts: 0, goodsReceiptLines: 0, purchaseOrders: 0, purchaseBills: 0, vendorPayments: 0, vendors: 0 };

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `OpenStock ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `OSA${RUN}`, name: "OS A" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `OSB${RUN}`, name: "OS B" } })).id;
  sys = systemContext(orgId, [A, B]);
  store = role("store", A, "STORE");
  kitchen = role("kitchen", A, "KITCHEN");
  storeB = role("storeb", B, "STORE");
  owner = { userId: `owner-${RUN}`, organizationId: orgId, outletIds: [A, B], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: "kg", name: "Kilogram", kind: "WEIGHT" } })).id;
  g = (await prisma.unit.create({ data: { organizationId: orgId, code: "g", name: "Gram", kind: "WEIGHT" } })).id;
  await prisma.unit.create({ data: { organizationId: orgId, code: "pc", name: "Piece", kind: "COUNT" } });
  await prisma.unitConversion.create({ data: { organizationId: orgId, fromUnitId: g, toUnitId: kg, factor: 0.001 } });
  foreignOrg = (await prisma.organization.create({ data: { name: `OpenStock Foreign ${RUN}` } })).id;
  foreignOutlet = (await prisma.outlet.create({ data: { organizationId: foreignOrg, code: `OSF${RUN}`, name: "F" } })).id;
  const fkg = (await prisma.unit.create({ data: { organizationId: foreignOrg, code: "kg", name: "Kilogram", kind: "WEIGHT" } })).id;
  await mat(foreignOrg, "Saffron", fkg); // exists ONLY in the other organization
});

afterAll(async () => { await prisma.$disconnect(); });

describe("importOpeningStock (database-backed)", () => {
  let tomato: string, rice: string;
  const firstImport = () => ({
    outletId: A,
    items: [
      { ingredientName: "tomato", quantity: 3000, unit: "g", costPerUnit: 0.03 } as Record<string, unknown>, // 3 kg @ 30/kg, name matched case-insensitively
      { ingredientName: "Rice", quantity: 10, unit: "KG", totalCost: 500, batchNo: "R-01" } as Record<string, unknown>, // 10 kg @ 50/kg
    ],
  });

  beforeAll(async () => {
    tomato = await mat(orgId, "Tomato", kg);
    rice = await mat(orgId, "Rice", kg);
  });

  it("posts OPENING_BALANCE ledger rows in base units; ledger, stock and cost reconcile; no procurement records", async () => {
    const res = await importOpeningStock(store, firstImport());
    expect(res).toMatchObject({ importedCount: 2, replayedCount: 0, totalValue: "590.00" });

    const rows = await prisma.inventoryLedger.findMany({ where: { organizationId: orgId, outletId: A } });
    expect(rows).toHaveLength(2);
    const t = rows.find((r) => r.materialId === tomato)!;
    const r = rows.find((r) => r.materialId === rice)!;
    expect([t.txnType, t.sourceType, t.sourceRef, num(t.qty), num(t.rate), t.unitId]).toEqual(["OPENING_BALANCE", "MANUAL", `opening:${A}:${tomato}`, 3, 30, kg]);
    expect([r.sourceRef, num(r.qty), num(r.rate), r.batchNo]).toEqual([`opening:${A}:${rice}`, 10, 50, "R-01"]);

    // Ledger <-> stock balance <-> weighted-average cost <-> reported value.
    expect(await qty(A, tomato)).toBe(3);
    expect(await qty(A, rice)).toBe(10);
    expect(num(await getAvgCost(prisma, sys, A, tomato))).toBe(30);
    expect(num(await getAvgCost(prisma, sys, A, rice))).toBe(50);
    expect(rows.reduce((s, x) => s + num(x.amount), 0).toFixed(2)).toBe(res.totalValue);

    // Opening stock is not a purchase: no GRN, PO, bill, payment or vendor exists.
    expect(await procurementCounts(orgId)).toEqual(NONE);
  });

  it("an identical retry is a no-op: no duplicate ledger rows, balances unchanged", async () => {
    const before = await snapshot();
    const res = await importOpeningStock(store, firstImport());
    expect(res).toMatchObject({ importedCount: 0, replayedCount: 2, totalValue: "590.00" });
    expect(await snapshot()).toEqual(before);
    expect(await qty(A, tomato)).toBe(3);
    expect(await qty(A, rice)).toBe(10);
  });

  it("a retry with a changed quantity or batch number is refused and changes nothing", async () => {
    const before = await snapshot();
    const changed = firstImport();
    changed.items[1] = { ...changed.items[1], quantity: 12, totalCost: 600 };
    await expect(importOpeningStock(store, changed)).rejects.toThrow(/already posted with different values/);
    const rebatched = firstImport();
    rebatched.items[1] = { ...rebatched.items[1], batchNo: "R-02" };
    await expect(importOpeningStock(store, rebatched)).rejects.toThrow(/already posted with different values/);
    expect(await snapshot()).toEqual(before);
    expect(await qty(A, rice)).toBe(10);
  });

  it("a missing material rejects the entire import, naming every bad row; nothing is written", async () => {
    const onion = await mat(orgId, "Onion", kg);
    const before = await snapshot();
    const err = await importOpeningStock(store, {
      outletId: A,
      items: [
        { ingredientName: "Onion", quantity: 5, unit: "kg", costPerUnit: 20 },
        { ingredientName: "Dragonfruit", quantity: 1, unit: "kg" },
        { ingredientName: "Saffron", quantity: 1, unit: "kg" }, // another organization's material
      ],
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as ValidationError).details).toEqual({
      errors: [
        { row: 2, ingredientName: "Dragonfruit", error: "material not found in inventory" },
        { row: 3, ingredientName: "Saffron", error: "material not found in inventory" },
      ],
    });
    expect(await snapshot()).toEqual(before);
    expect(await qty(A, onion)).toBe(0);
  });

  it("a failure after rows were written rolls the whole transaction back", async () => {
    const garlic = await mat(orgId, "Garlic", kg);
    const oil = await mat(orgId, "Oil", kg);
    // Oil already moved at A, so recordOpeningStock refuses it — AFTER Garlic's ledger row and cost row were written in the transaction.
    await prisma.inventoryLedger.create({ data: { organizationId: orgId, outletId: A, materialId: oil, txnType: "OTHER_ADJUSTMENT", qty: 1, rate: 0, amount: 0 } });
    const before = await snapshot();
    await expect(importOpeningStock(store, {
      outletId: A,
      items: [
        { ingredientName: "Garlic", quantity: 4, unit: "kg", costPerUnit: 100 },
        { ingredientName: "Oil", quantity: 2, unit: "kg", costPerUnit: 150 },
      ],
    })).rejects.toThrow(/already has stock movements/);
    expect(await snapshot()).toEqual(before);
    expect(await prisma.inventoryLedger.count({ where: { materialId: garlic } })).toBe(0);
    expect(await prisma.outletMaterialCost.count({ where: { materialId: garlic } })).toBe(0);
  });

  it("rejects duplicate rows, unknown units and unconvertible units before writing", async () => {
    const pepper = await mat(orgId, "Pepper", kg);
    const before = await snapshot();
    const dup = await importOpeningStock(store, { outletId: A, items: [
      { ingredientName: "Pepper", quantity: 1, unit: "kg" },
      { ingredientName: "PEPPER ", quantity: 1, unit: "kg" },
    ] }).catch((e) => e);
    expect(dup).toBeInstanceOf(ValidationError);
    expect((dup as ValidationError).details).toEqual({ errors: [expect.objectContaining({ row: 2, error: expect.stringMatching(/duplicate/) })] });
    const pc = await importOpeningStock(store, { outletId: A, items: [{ ingredientName: "Pepper", quantity: 1, unit: "pc" }] }).catch((e) => e);
    expect((pc as ValidationError).details).toEqual({ errors: [{ row: 1, ingredientName: "Pepper", error: `unit "pc" cannot be converted to this material's base unit` }] });
    const crate = await importOpeningStock(store, { outletId: A, items: [{ ingredientName: "Pepper", quantity: 1, unit: "crate" }] }).catch((e) => e);
    expect((crate as ValidationError).details).toEqual({ errors: [{ row: 1, ingredientName: "Pepper", error: `unit "crate" not found` }] });
    expect(await snapshot()).toEqual(before);
    expect(await qty(A, pepper)).toBe(0);
  });

  it("enforces the inventory.adjust permission and outlet access; another organization's outlet is not found", async () => {
    const leek = await mat(orgId, "Leek", kg);
    const input = { outletId: A, items: [{ ingredientName: "Leek", quantity: 1, unit: "kg", costPerUnit: 10 }] };
    const before = await snapshot();
    await expect(importOpeningStock(kitchen, input)).rejects.toBeInstanceOf(ForbiddenError); // no inventory.adjust
    await expect(importOpeningStock(storeB, input)).rejects.toBeInstanceOf(ForbiddenError); // no access to outlet A
    await expect(importOpeningStock(owner, { ...input, outletId: foreignOutlet })).rejects.toBeInstanceOf(NotFoundError); // org-wide, but not this org's outlet
    expect(await snapshot()).toEqual(before);
    expect(await qty(A, leek)).toBe(0);
    // A store user at outlet B can open stock there; outlet A is untouched.
    expect((await importOpeningStock(storeB, { ...input, outletId: B })).importedCount).toBe(1);
    expect(await qty(B, leek)).toBe(1);
    expect(await qty(A, leek)).toBe(0);
    expect(await procurementCounts(orgId)).toEqual(NONE);
  });
});

// ------------------------------------------------------------------
// HTTP: the real route handler, a real session cookie, the shared router.
// ------------------------------------------------------------------
type Mod = Record<string, (req: NextRequest, c: { params: Promise<{ path?: string[] }> }) => Promise<Response>>;
async function call(path: string, opts: { token?: string; body?: unknown; origin?: string } = {}) {
  const headers: Record<string, string> = { host: "localhost" };
  if (opts.token) headers.cookie = `${SESSION_COOKIE}=${opts.token}`;
  if (opts.origin) headers.origin = opts.origin;
  const req = new NextRequest(new URL(`http://localhost/api/setup/opening-stock/${path}`), { method: "POST", headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const segs = ["opening-stock", ...(path ? path.split("/") : [])];
  const res = await (SetupRoute as unknown as Mod).POST(req, { params: Promise.resolve({ path: segs }) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function session(org: string, r: string, outlet: string | null) {
  const u = await prisma.user.create({ data: { organizationId: org, email: `${r}-${RUN}-${Math.random().toString(36).slice(2, 6)}@openstock.test`, name: r, passwordHash: "not-a-real-hash" } });
  await prisma.membership.create({ data: { organizationId: org, userId: u.id, outletId: outlet, role: r } });
  return (await createSession(prisma, u.id)).token;
}

describe("POST /api/setup/opening-stock (route, database-backed)", () => {
  it("authenticates, authorizes, checks origin and tenant, and imports through the service", async () => {
    const basil = await mat(orgId, "Basil", kg);
    const manager = await session(orgId, "MANAGER", A);
    const kitchenTok = await session(orgId, "KITCHEN", A);
    const foreignOwner = await session(foreignOrg, "OWNER", null);
    const body = { outletId: A, items: [{ ingredientName: "Basil", quantity: 2, unit: "kg", costPerUnit: 80 }] };

    expect((await call("", { body })).status).toBe(401);
    expect((await call("", { token: kitchenTok, body })).status).toBe(403);
    expect((await call("", { token: manager, body, origin: "https://evil.example" })).status).toBe(403);
    expect((await call("", { token: foreignOwner, body })).status).toBe(404); // another organization's outlet
    expect(await qty(A, basil)).toBe(0);

    const bad = await call("", { token: manager, body: { outletId: A, items: [{ ingredientName: "Nope", quantity: 1, unit: "kg" }] } });
    expect(bad.status).toBe(422);
    expect(bad.json.error.details.errors).toEqual([{ row: 1, ingredientName: "Nope", error: "material not found in inventory" }]);

    const ok = await call("", { token: manager, body });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ ok: true, data: { importedCount: 1, replayedCount: 0, totalValue: "160.00" } });
    expect((await call("", { token: manager, body })).json.data).toMatchObject({ importedCount: 0, replayedCount: 1 });
    expect(await qty(A, basil)).toBe(2);

    const v = await call("validate", { token: manager, body: { items: [{ ingredientName: "X", quantity: 0, unit: "kg" }] } });
    expect(v.status).toBe(200);
    expect(v.json.data.summary).toEqual({ valid: 0, invalid: 1 });
    expect((await call("validate", { body: { items: [] } })).status).toBe(401);
  });
});

// ------------------------------------------------------------------
// Concurrency: simultaneous imports of the same opening stock. On PostgreSQL these
// really interleave (SERIALIZABLE transactions, retried by runInTx; the unique
// InventoryLedger.sourceRef decides the race). SQLite has one writer, so there they
// are serialized — the same assertions hold, but only PostgreSQL proves the race.
// ------------------------------------------------------------------
describe("importOpeningStock under concurrent retries (database-backed)", () => {
  const rows = (materialId: string) => prisma.inventoryLedger.findMany({ where: { organizationId: orgId, outletId: A, materialId } });

  it("identical imports racing each other post exactly one ledger row; every caller succeeds", async () => {
    const fig = await mat(orgId, "Fig", kg);
    const input = { outletId: A, items: [{ ingredientName: "Fig", quantity: 7, unit: "kg", costPerUnit: 120 }] };
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => importOpeningStock(store, input)));
    const failures = results.filter((r) => r.status === "rejected").map((r) => String((r as PromiseRejectedResult).reason));
    expect(failures).toEqual([]);
    const ok = results.map((r) => (r as PromiseFulfilledResult<Awaited<ReturnType<typeof importOpeningStock>>>).value);
    expect(ok.reduce((s, r) => s + r.importedCount, 0)).toBe(1);
    expect(ok.reduce((s, r) => s + r.replayedCount, 0)).toBe(5);
    const ledger = await rows(fig);
    expect(ledger.map((l) => [l.sourceRef, num(l.qty), num(l.rate)])).toEqual([[`opening:${A}:${fig}`, 7, 120]]);
    expect(await qty(A, fig)).toBe(7);
  });

  it("conflicting imports racing each other: exactly one wins, the others are refused, nothing is overwritten", async () => {
    const kiwi = await mat(orgId, "Kiwi", kg);
    const attempt = (quantity: number) => importOpeningStock(store, { outletId: A, items: [{ ingredientName: "Kiwi", quantity, unit: "kg", costPerUnit: 50 }] });
    const results = await Promise.allSettled([attempt(1), attempt(2), attempt(3)]);
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r) => r.status === "rejected").map((r) => String((r as PromiseRejectedResult).reason));
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(2);
    for (const reason of lost) expect(reason).toMatch(/already posted with different values/);
    const ledger = await rows(kiwi);
    expect(ledger).toHaveLength(1);
    const winner = [1, 2, 3][results.findIndex((r) => r.status === "fulfilled")];
    expect(num(ledger[0].qty)).toBe(winner);
    expect(await qty(A, kiwi)).toBe(winner);
  });
});
