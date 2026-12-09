/**
 * Roadmap G-20: the owner profit cockpit, with figures worked out by hand.
 *
 * Window: "now" is 15 June 2026 12:00 IST, so the cockpit covers the completed business days 8-14 June; orders on the
 * 7th and on the 15th (today) are outside it.
 *
 *  MID (70% coverage): Dosa ₹400 costing ₹120 and Idli ₹300 costing ₹90 (costed), an open item ₹300 (not costed).
 *       Coverage 700 / 1000 = 70% → food cost 210 / 700 = 30%, gross profit on costed dishes 490.
 *       A count approved on the 11th found rice 2 kg (₹100) and dal 1 kg (₹30) short; wastage oil ₹45 + rice ₹25 = ₹70.
 *  LOW (40% coverage): ₹400 of ₹1,000 costed → no food-cost % ("not enough recipes yet"); no count, no wastage.
 *  EMPTY: no sales.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { contextFromMemberships } from "@/server/auth/context";
import { ForbiddenError } from "@/server/db/scope";
import { COCKPIT_COVERAGE_MIN, pickDishes, profitCockpit, type CockpitDish } from "@/server/services/profitCockpit";

const RUN = Date.now().toString(36);
const NOW = new Date("2026-06-15T06:30:00Z");
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
let orgId: string, kg: string;
const O: Record<string, string> = {};
const M: Record<string, string> = {};

async function paid(outlet: string, at: Date, lines: Array<{ name: string; value: number; cost: number | null }>) {
  const subtotal = lines.reduce((a, l) => a + l.value, 0);
  await prisma.order.create({
    data: {
      organizationId: orgId, outletId: O[outlet], status: "PAID", channel: "DINE_IN", source: "POS", subtotal, discount: 0, tax: 0, total: subtotal, createdAt: at,
      items: { create: lines.map((l) => ({ organizationId: orgId, outletId: O[outlet], name: l.name, unitPrice: l.value, lineTotal: l.value, lineCost: l.cost })) },
    },
  });
}
const move = (outlet: string, mat: string, txnType: string, qty: number, amount: number, at: Date) =>
  prisma.inventoryLedger.create({ data: { organizationId: orgId, outletId: O[outlet], materialId: M[mat], txnType, qty, rate: Math.abs(amount / qty), amount, createdAt: at } });
const asRole = (role: string) => contextFromMemberships({ id: `u-${role}`, organizationId: orgId, isSuperAdmin: false }, [{ role, outletId: role === "OWNER" || role === "ADMIN" ? null : O.MID }], Object.values(O).map((id) => ({ id, active: true })));

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Cockpit ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  for (const o of ["MID", "LOW", "EMPTY"]) O[o] = (await prisma.outlet.create({ data: { organizationId: orgId, code: `CK${o}${RUN}`, name: `Cockpit ${o}`, timezone: "Asia/Kolkata" } })).id;
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  for (const m of ["rice", "dal", "oil"]) M[m] = (await prisma.material.create({ data: { organizationId: orgId, sku: `${m}-${RUN}`, name: `${m[0].toUpperCase()}${m.slice(1)} ${RUN}`, baseUnitId: kg } })).id;

  await paid("MID", ist("2026-06-10", "13:00"), [{ name: "Dosa", value: 400, cost: 120 }, { name: "Idli", value: 300, cost: 90 }]);
  await paid("MID", ist("2026-06-12", "20:00"), [{ name: "Chef's special", value: 300, cost: null }]);
  await paid("MID", ist("2026-06-07", "23:00"), [{ name: "Before the window", value: 5000, cost: null }]);
  await paid("MID", ist("2026-06-15", "09:00"), [{ name: "Today", value: 7000, cost: null }]);
  await prisma.stockCount.create({ data: { organizationId: orgId, outletId: O.MID, number: `SC-${RUN}`, status: "APPROVED", approvedAt: ist("2026-06-11", "22:00") } });
  await move("MID", "rice", "COUNT_ADJUSTMENT", -2, -100, ist("2026-06-11", "22:00"));
  await move("MID", "dal", "COUNT_ADJUSTMENT", -1, -30, ist("2026-06-11", "22:00"));
  await move("MID", "oil", "WASTAGE", -1, -45, ist("2026-06-09", "15:00"));
  await move("MID", "rice", "SPOILAGE", -0.5, -25, ist("2026-06-13", "15:00"));

  await paid("LOW", ist("2026-06-09", "13:00"), [{ name: "Thali", value: 400, cost: 160 }, { name: "Open item", value: 600, cost: null }]);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("profit cockpit", () => {
  it("food cost and gross profit from costed lines only, with the coverage they rest on", async () => {
    const c = await profitCockpit(prisma, asRole("OWNER"), { outletId: O.MID, now: NOW });
    expect(c.window).toEqual({ from: "2026-06-08", to: "2026-06-14", days: 7 });
    expect(c.foodCost).toEqual({ state: "OK", pct: 30, coveragePct: 70, soldValue: 1000, costedSales: 700, costedCost: 210, grossProfit: 490 });
  });

  it("below half the sales costed, no food-cost % is stated; no sales says so", async () => {
    expect(COCKPIT_COVERAGE_MIN).toBe(50);
    const low = await profitCockpit(prisma, asRole("OWNER"), { outletId: O.LOW, now: NOW });
    expect(low.foodCost).toEqual({ state: "NOT_ENOUGH_RECIPES", coveragePct: 40, soldValue: 1000, costedSales: 400 });
    expect((await profitCockpit(prisma, asRole("OWNER"), { outletId: O.EMPTY, now: NOW })).foodCost).toEqual({ state: "NO_SALES" });
  });

  it("stock missing at a count and wastage are kept apart; a week without a count says so", async () => {
    const mid = await profitCockpit(prisma, asRole("OWNER"), { outletId: O.MID, now: NOW });
    expect(mid.countLoss).toEqual({ state: "OK", counts: 1, top: { materialId: M.rice, name: `Rice ${RUN}`, unit: `kg${RUN}`, qty: 2, cost: 100 }, totalCost: 130 });
    expect(mid.wastage).toEqual({ state: "OK", cost: 70, topName: `Oil ${RUN}`, topCost: 45 });
    const low = await profitCockpit(prisma, asRole("OWNER"), { outletId: O.LOW, now: NOW });
    expect(low.countLoss).toEqual({ state: "NO_COUNT" });
    expect(low.wastage).toEqual({ state: "NONE" });
    expect(low.priceRises).toEqual({ state: "NONE", days: 30 });
  });

  it("without costed dishes to compare, the dish cards give the reason", async () => {
    const c = await profitCockpit(prisma, asRole("OWNER"), { outletId: O.MID, now: NOW });
    expect(c.dishes).toMatchObject({ state: "INSUFFICIENT", reason: expect.stringMatching(/two dishes with an approved recipe/) });
  });

  it("only the owner view may read it; an admin sees every section", async () => {
    for (const role of ["MANAGER", "CASHIER", "KITCHEN"]) await expect(profitCockpit(prisma, asRole(role), { outletId: O.MID, now: NOW })).rejects.toBeInstanceOf(ForbiddenError);
    const admin = await profitCockpit(prisma, asRole("ADMIN"), { outletId: O.MID, now: NOW });
    expect([admin.dishes, admin.countLoss, admin.wastage, admin.priceRises].map((s) => s.state)).not.toContain("NOT_ALLOWED");
  });
});

describe("best and weakest dishes", () => {
  const d = (name: string, sold: number, marginPct: number, totalMargin: number, highCost = false): CockpitDish => ({ menuItemId: name, name, sold, marginPct, totalMargin, highCost, label: null });
  it("best by margin earned, weakest by margin %, only dishes that sold, never in both lists", () => {
    const rows = [d("Biryani", 40, 55, 6000), d("Dosa", 90, 62, 5000), d("Tea", 300, 70, 3000), d("Paneer", 10, 28, 400, true), d("Soup", 12, 40, 500), d("Unsold", 0, 5, 0)];
    const r = pickDishes(rows);
    expect(r.best.map((x) => x.name)).toEqual(["Biryani", "Dosa", "Tea"]);
    expect(r.weakest.map((x) => x.name)).toEqual(["Paneer", "Soup"]);
    expect(pickDishes(rows.slice(0, 2)).weakest).toEqual([]);
  });
});
