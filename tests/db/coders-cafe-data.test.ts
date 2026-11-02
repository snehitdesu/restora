/**
 * Coders' Cafe data import (services/codersCafeData.ts) from the owner's own file
 * (prisma/coders-cafe/source/coders_cafe_recipes.json) and the reviewed corrections
 * (prisma/coders-cafe/source/review.ts):
 *  - the plan reproduces the source exactly, with only the reviewed changes;
 *  - the import writes it in one transaction, a second run changes nothing, a failed run leaves nothing;
 *  - a paid order deducts exactly what the recipe (batch recipes and packaging included) says.
 * Runs on SQLite and PostgreSQL (npm run test:pg; CI runs tests/db on PostgreSQL 16).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/server/db/client";
import { buildAccessContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { D, num } from "@/domain/money";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { buildCodersCafePlan, importCodersCafeData, type CafePlan } from "@/server/services/codersCafeData";
import * as review from "../../prisma/coders-cafe/source/review";
import source from "../../prisma/coders-cafe/source/coders_cafe_recipes.json";

type Src = { ingredients: Array<{ id: string }>; preps: Array<{ id: string; yield: number; ingredients: Array<{ ingredient_id: string; qty: number }> }>; menu: Array<{ sno: number; name: string; category: string; variants: Array<{ size: string; price: number; components: Array<{ type: string; id: string; qty: number }> }> }> };
const SRC = source as unknown as Src;
const RUN = Date.now().toString(36);
let plan: CafePlan;

async function newRestaurant(tag: string) {
  const org = await prisma.organization.create({ data: { name: `Coders Test ${tag} ${RUN}` } });
  const outlet = await prisma.outlet.create({ data: { organizationId: org.id, code: `CC${tag}${RUN}`.slice(0, 12), name: "Coders' Cafe" } });
  const owner = await prisma.user.create({ data: { organizationId: org.id, email: `owner-${tag}-${RUN}@coders.example`, name: "Owner", passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: org.id, userId: owner.id, outletId: null, role: "OWNER" } });
  return { orgId: org.id, outletId: outlet.id, ctx: await buildAccessContext(prisma, owner.id) };
}

beforeAll(() => {
  plan = buildCodersCafePlan();
});
afterAll(async () => {
  await settleAfterCommit();
  await prisma.$disconnect();
});

describe("the plan reproduces the owner's file", () => {
  it("is the file the reconciliation names (sha256)", () => {
    const bytes = fs.readFileSync(path.join(process.cwd(), "prisma", "coders-cafe", "source", "coders_cafe_recipes.json"));
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(review.SOURCE_SHA256);
  });

  it("every priced line is a menu item, at the file's price except the board's hot-drink prices", () => {
    const lines = SRC.menu.flatMap((m) => m.variants.map((v) => ({ m, v })));
    expect(lines).toHaveLength(149);
    expect(plan.items).toHaveLength(149);
    expect(plan.categories).toHaveLength(16);
    for (const { m, v } of lines) {
      const item = plan.items.find((i) => i.key === `${m.sno}:${v.size}`)!;
      expect(item.price, item.name).toBe(review.PRICE_OVERRIDES[m.sno]?.price ?? v.price);
      expect(item.category).toBe(m.category);
    }
    expect(Object.fromEntries(["Americano", "Cappuccino", "Flat White", "Hot Chocolate"].map((n) => [n, plan.items.find((i) => i.name === n)!.price]))).toEqual({ Americano: 140, Cappuccino: 130, "Flat White": 90, "Hot Chocolate": 160 });
  });

  it("recipes keep every source quantity; only the chef's struck lines and substitutions differ", () => {
    for (const m of SRC.menu) for (const v of m.variants) {
      const item = plan.items.find((i) => i.key === `${m.sno}:${v.size}`)!;
      const edits = review.DISH_REVIEW[m.sno].edits ?? [];
      const removed = new Set(edits.filter((e) => e.op === "remove").map((e) => e.id));
      const expected = v.components.filter((c) => !removed.has(c.id)).map((c) => `${c.id}:${c.qty}`);
      const got = item.recipe.lines.filter((l) => !l.key.startsWith("pk_")).map((l) => `${l.key}:${l.qty}`);
      expect(got, item.name).toEqual(expected);
    }
    for (const p of SRC.preps) {
      const r = plan.preps.find((x) => x.key === p.id)!;
      const replaced = new Map((review.PREP_REVIEW[p.id].edits ?? []).filter((e) => e.op === "replace").map((e) => [e.id, (e as { with: string }).with]));
      expect(r.yieldQty).toBe(p.yield);
      expect(r.lines.map((l) => `${l.key}:${l.qty}`), p.id).toEqual(p.ingredients.map((l) => `${replaced.get(l.ingredient_id) ?? l.ingredient_id}:${l.qty}`));
    }
    // Spot checks against the photographed corrections.
    const keys = (n: string) => plan.items.find((i) => i.name === n)!.recipe.lines.map((l) => l.key);
    expect(keys('Classic Margherita Pizza (Medium 10")')).not.toContain("tomato");
    expect(keys("Veg Creamy Alfredo Pasta")).not.toEqual(expect.arrayContaining(["mushroom"]));
    expect(plan.preps.find((p) => p.key === "meatballs")!.lines.map((l) => l.key)).toEqual(expect.arrayContaining(["mozz"]));
    expect(plan.preps.find((p) => p.key === "tikka_chk")!.lines.map((l) => l.key)).toContain("palm_oil");
  });

  it("packaging is on every sellable item (2 tissues, spoon, fork), plus 2 + 2 sachets on pizzas; add-ons carry none", () => {
    for (const it of plan.items) {
      const pk = Object.fromEntries(it.recipe.lines.filter((l) => l.key.startsWith("pk_")).map((l) => [l.key, l.qty]));
      if ((review.ADD_ON_CATEGORIES as readonly string[]).includes(it.category)) expect(pk, it.name).toEqual({});
      else if (it.category === "Pizza") expect(pk, it.name).toEqual({ pk_tissue: 2, pk_spoon: 1, pk_fork: 1, pk_oregano_sachet: 2, pk_chilli_sachet: 2 });
      else expect(pk, it.name).toEqual({ pk_tissue: 2, pk_spoon: 1, pk_fork: 1 });
    }
  });

  it("only chef-OK recipes are approved, and a dish only when all its batch recipes are", () => {
    const prepOk = new Map(plan.preps.map((p) => [p.key, p.status === "APPROVED"]));
    for (const p of plan.preps) expect(p.status === "APPROVED", p.key).toBe(review.PREP_REVIEW[p.key].status === "OK");
    for (const it of plan.items) {
      const subsOk = it.recipe.lines.filter((l) => l.kind === "SUB_RECIPE").every((l) => prepOk.get(l.key));
      expect(it.recipe.status === "APPROVED", it.name).toBe(review.DISH_REVIEW[it.sno].status === "OK" && subsOk);
      if (it.recipe.status === "DRAFT") expect(it.recipe.notes.join(" ").length, it.name).toBeGreaterThan(10);
    }
  });
});

describe("importing into a new restaurant", () => {
  let r: Awaited<ReturnType<typeof newRestaurant>>;
  beforeAll(async () => {
    r = await newRestaurant("A");
  }, 60_000);

  it("writes the whole plan, at 5% GST, and posts the 31/10/26 opening stock", async () => {
    const res = await importCodersCafeData(r.ctx, { outletId: r.outletId }, prisma);
    expect(res.imported).toBe(true);
    expect(res.menuItems).toBe(149);
    expect(res.materials).toBe(plan.materials.length);
    expect(res.vendors).toBe(3);
    expect(res.tablesCreated).toHaveLength(10);
    expect(res.openingStock).toEqual({ posted: review.OPENING_STOCK.length, replayed: 0 });
    const where = { organizationId: r.orgId };
    expect(await prisma.menuItem.count({ where })).toBe(149);
    expect(await prisma.menuItem.count({ where: { ...where, taxPct: { not: 5 } } })).toBe(0);
    expect(await prisma.recipe.count({ where })).toBe(149 + 43);
    expect(await prisma.recipeLine.count({ where })).toBe(plan.preps.reduce((s, p) => s + p.lines.length, 0) + plan.items.reduce((s, i) => s + i.recipe.lines.length, 0));
    expect(await prisma.recipeVersion.count({ where: { ...where, status: "APPROVED" } })).toBe(res.batchRecipes.approved + res.dishRecipes.approved);
    expect(await prisma.vendor.count({ where: { ...where, status: "PENDING" } })).toBe(3);
    expect(await prisma.inventoryLedger.count({ where: { ...where, txnType: "OPENING_BALANCE" } })).toBe(review.OPENING_STOCK.length);
    const wings = await prisma.material.findFirstOrThrow({ where: { ...where, sku: "CC-chk_wings" } });
    const row = await prisma.inventoryLedger.findFirstOrThrow({ where: { ...where, materialId: wings.id, txnType: "OPENING_BALANCE" } });
    expect(num(row.qty)).toBe(28_000); // 28 kg in grams
  }, 120_000);

  it("a second run changes nothing (restart / retry)", async () => {
    const counts = async () => Promise.all([prisma.menuItem.count({ where: { organizationId: r.orgId } }), prisma.material.count({ where: { organizationId: r.orgId } }), prisma.recipeLine.count({ where: { organizationId: r.orgId } }), prisma.inventoryLedger.count({ where: { organizationId: r.orgId } }), prisma.vendor.count({ where: { organizationId: r.orgId } })]);
    const before = await counts();
    const again = await importCodersCafeData(r.ctx, { outletId: r.outletId }, prisma);
    expect(again.imported).toBe(false);
    expect(again.openingStock).toEqual({ posted: 0, replayed: review.OPENING_STOCK.length });
    expect(await counts()).toEqual(before);
  }, 120_000);

  it("a paid order deducts exactly the recipe (through a batch recipe) and the packaging", async () => {
    const item = plan.items.find((i) => i.recipe.status === "APPROVED" && i.recipe.lines.some((l) => l.kind === "SUB_RECIPE"))!;
    expect(item).toBeTruthy();
    // Expected raw quantities for 2 portions, worked out from the source plan alone.
    const expected = new Map<string, number>();
    const add = (k: string, q: number) => expected.set(k, (expected.get(k) ?? 0) + q);
    for (const l of item.recipe.lines) {
      if (l.kind === "MATERIAL") add(l.key, 2 * l.qty);
      else {
        const p = plan.preps.find((x) => x.key === l.key)!;
        for (const pl of p.lines) add(pl.key, (2 * l.qty * pl.qty) / p.yieldQty);
      }
    }
    const menuItem = await prisma.menuItem.findFirstOrThrow({ where: { organizationId: r.orgId, name: item.name } });
    const order = await placeOrder(r.ctx, { outletId: r.outletId, channel: "TAKEAWAY", submit: true, idempotencyKey: `cc-${RUN}`, items: [{ menuItemId: menuItem.id, qty: 2 }] });
    const fresh = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(num(fresh.total)).toBeCloseTo(2 * item.price * 1.05, 2); // 5% GST on top
    const pay = await createPayment(r.ctx, order.id, { method: "CASH", amount: num(fresh.total), idempotencyKey: `cc-pay-${RUN}` });
    await verifyPayment(r.ctx, pay.id);
    const rows = await prisma.inventoryLedger.findMany({ where: { organizationId: r.orgId, txnType: "SALE_CONSUMPTION", sourceRef: { startsWith: `order:${order.id}:` } }, include: { material: { select: { sku: true } } } });
    const got = new Map(rows.map((x) => [x.material.sku.replace(/^CC-/, ""), D(x.qty).abs().toNumber()]));
    expect([...got.keys()].sort()).toEqual([...expected.keys()].sort());
    for (const [k, q] of expected) expect(got.get(k), k).toBeCloseTo(q, 3);
    expect(got.get("pk_tissue")).toBe(4);
  }, 120_000);
});

describe("a failed import leaves nothing behind", () => {
  it("rolls back completely, then a retry imports everything", async () => {
    const r = await newRestaurant("B");
    let n = 0;
    await expect(importCodersCafeData(r.ctx, { outletId: r.outletId }, prisma, () => { if (++n === 5) throw new Error("injected failure"); return `tok-${RUN}-${n}-${Math.random().toString(36).slice(2)}`; })).rejects.toThrow("injected failure");
    for (const m of ["material", "menuItem", "recipe", "recipeLine", "vendor", "restaurantTable", "inventoryLedger"] as const) {
      expect(await (prisma[m] as unknown as { count(a: unknown): Promise<number> }).count({ where: { organizationId: r.orgId } }), m).toBe(0);
    }
    const res = await importCodersCafeData(r.ctx, { outletId: r.outletId }, prisma);
    expect(res.imported).toBe(true);
    expect(res.menuItems).toBe(149);
  }, 120_000);
});
