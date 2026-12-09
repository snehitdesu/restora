/**
 * Roadmap G-09: direct tests of the three services the profit cockpit (G-20) is built on, so their contract is pinned
 * before anything is composed from them.
 *
 *  - menuEngineering: the median split and the four verdicts at their boundaries (pure functions);
 *  - variance: expected vs actual usage per material from the ledger, in quantity, rupees and %, with count surpluses,
 *    pure losses, the date window, the ranking, and who may see it;
 *  - insights: rule thresholds at their exact boundaries, the window that excludes today, and the permission gate.
 *
 * Ledger rows are written directly (the ledger is append-only; posting services are tested elsewhere), so each figure
 * here is known in advance.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError, ValidationError } from "@/server/db/scope";
import { classify, median } from "@/server/services/menuEngineering";
import { consumptionVariance } from "@/server/services/variance";
import { INSIGHT_RULES, businessInsights } from "@/server/services/insights";

const RUN = Date.now().toString(36);
let orgId: string, kg: string;
const outlets: Record<string, string> = {};
const mats: Record<string, string> = {};
const role = (r: string, outletId: string): AccessContext => ({ userId: `${r}-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: [r], outletRoles: { [outletId]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const sys = () => systemContext(orgId, Object.values(outlets));

/** One ledger movement: signed quantity and amount (negative = stock out), at a given moment. */
const move = (outlet: string, mat: string, txnType: string, qty: number, amount: number, at: string) =>
  prisma.inventoryLedger.create({ data: { organizationId: orgId, outletId: outlets[outlet], materialId: mats[mat], txnType, qty, rate: qty ? Math.abs(amount / qty) : 0, amount, createdAt: new Date(at) } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Profit Org ${RUN}` } })).id;
  for (const o of ["V", "W1", "W2", "D"]) outlets[o] = (await prisma.outlet.create({ data: { organizationId: orgId, code: `P${o}${RUN}`, name: `Profit ${o}` } })).id;
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  for (const m of ["rice", "dal", "oil", "salt"]) mats[m] = (await prisma.material.create({ data: { organizationId: orgId, sku: `${m}-${RUN}`, name: `${m[0].toUpperCase()}${m.slice(1)} ${RUN}`, baseUnitId: kg } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("menu engineering: the median split", () => {
  it("median of an empty, odd and even list; the input is not reordered", () => {
    expect(median([])).toBe(0);
    const v = [9, 1, 5];
    expect(median(v)).toBe(5);
    expect(v).toEqual([9, 1, 5]);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("the four verdicts; a dish exactly at a median counts as high", () => {
    expect(classify(10, 70, 10, 70)).toBe("STAR");
    expect(classify(10, 69.9, 10, 70)).toBe("PLOWHORSE");
    expect(classify(9, 70, 10, 70)).toBe("PUZZLE");
    expect(classify(9, 69.9, 10, 70)).toBe("DOG");
  });
});

describe("consumption variance", () => {
  const IN = "2026-06-10T08:00:00Z";
  const range = { from: new Date("2026-06-01T00:00:00Z"), to: new Date("2026-06-30T23:59:59Z") };
  beforeAll(async () => {
    // Rice: 10 kg should have been used for the dishes sold; 1.5 kg was wasted and a count found 2 kg missing.
    await move("V", "rice", "SALE_CONSUMPTION", -10, -500, IN);
    await move("V", "rice", "WASTAGE", -1, -50, IN);
    await move("V", "rice", "SPOILAGE", -0.5, -25, IN);
    await move("V", "rice", "COUNT_ADJUSTMENT", -2, -100, IN);
    // Dal: a count found 1 kg MORE than the books (a surplus is a negative loss).
    await move("V", "dal", "SALE_CONSUMPTION", -4, -200, IN);
    await move("V", "dal", "COUNT_ADJUSTMENT", 1, 50, IN);
    // Oil: wasted, never expected (a pure loss has no %).
    await move("V", "oil", "STAFF_MEAL", -1, -30, IN);
    // Not usage: receipts and production; outside the window: an earlier sale.
    await move("V", "salt", "PURCHASE_RECEIPT", 20, 200, IN);
    await move("V", "salt", "PRODUCTION_CONSUMPTION", -3, -30, IN);
    await move("V", "rice", "SALE_CONSUMPTION", -99, -4950, "2026-05-20T08:00:00Z");
  });

  it("expected, wastage, count loss, actual and variance per material, ranked by rupees", async () => {
    const r = await consumptionVariance(prisma, sys(), { outletId: outlets.V, ...range });
    expect(r.rows.map((x) => x.materialId)).toEqual([mats.rice, mats.oil, mats.dal]);
    const [rice, oil, dal] = r.rows;
    expect(rice).toMatchObject({ expectedQty: 10, expectedCost: 500, wastageQty: 1.5, wastageCost: 75, countLossQty: 2, countLossCost: 100, actualQty: 13.5, actualCost: 675, varianceQty: 3.5, varianceCost: 175, variancePct: 35 });
    expect(oil).toMatchObject({ expectedQty: 0, expectedCost: 0, wastageCost: 30, varianceCost: 30, variancePct: null });
    expect(dal).toMatchObject({ expectedCost: 200, countLossQty: -1, countLossCost: -50, actualCost: 150, varianceQty: -1, varianceCost: -50, variancePct: -25 });
    expect(r.totals).toEqual({ expectedCost: 700, wastageCost: 105, countLossCost: 50, actualCost: 855, varianceCost: 155, variancePct: 22.14 });
  });

  it("without dates every movement counts; 'from' after 'to' is refused", async () => {
    const all = await consumptionVariance(prisma, sys(), { outletId: outlets.V });
    expect(all.rows.find((x) => x.materialId === mats.rice)!.expectedQty).toBe(109);
    await expect(consumptionVariance(prisma, sys(), { outletId: outlets.V, from: range.to, to: range.from })).rejects.toBeInstanceOf(ValidationError);
  });

  it("needs reports access at that outlet: the kitchen and other outlets' managers are refused", async () => {
    await expect(consumptionVariance(prisma, role("KITCHEN", outlets.V), { outletId: outlets.V, ...range })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(consumptionVariance(prisma, role("MANAGER", outlets.D), { outletId: outlets.V, ...range })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await consumptionVariance(prisma, role("MANAGER", outlets.V), { outletId: outlets.V, ...range })).rows).toHaveLength(3);
  });
});

describe("insights: rule boundaries and the window", () => {
  // asOf 15 June (IST): the recent window is 8-14 June; anything on the 15th is "today" and never counted.
  const asOf = new Date("2026-06-15T06:30:00Z");
  const RECENT = "2026-06-12T06:30:00Z";
  const TODAY = "2026-06-15T05:00:00Z";
  const codes = async (outlet: string, ctx: AccessContext = sys()) => (await businessInsights(prisma, ctx, { outletId: outlets[outlet], asOf })).insights.map((i) => i.code);

  beforeAll(async () => {
    expect(INSIGHT_RULES.wastagePct).toBe(10);
    expect(INSIGHT_RULES.wastageAmount).toBeGreaterThan(150); // the ratio, not the amount, decides below
    // W1: ₹100 wasted against ₹900 used = exactly 10%: fires.
    await move("W1", "rice", "SALE_CONSUMPTION", -18, -900, RECENT);
    await move("W1", "rice", "WASTAGE", -2, -100, RECENT);
    // W2: ₹99 against ₹901 = 9.9%: does not fire, even with ₹50 more wasted today (today is not in the window).
    await move("W2", "rice", "SALE_CONSUMPTION", -18, -901, RECENT);
    await move("W2", "rice", "WASTAGE", -2, -99, RECENT);
    await move("W2", "rice", "WASTAGE", -1, -50, TODAY);
    // D: drawer closes off by exactly ₹100 (counted) and by ₹99.99 (not); a sold code with no recipe mapping.
    const closed = (variance: number) => prisma.cashDrawerSession.create({ data: { organizationId: orgId, outletId: outlets.D, status: "CLOSED", openingFloat: 0, closingCount: 0, expectedCash: 0, variance, openedAt: new Date("2026-06-11T03:00:00Z"), closedAt: new Date("2026-06-11T16:00:00Z") } });
    await closed(-100);
    await closed(99.99);
    await prisma.unmappedSale.create({ data: { organizationId: orgId, outletId: outlets.D, posCode: `P-${RUN}`, posName: "Mystery dish", qty: 3 } });
  });

  it("wastage at exactly the 10% line fires with its measured figures; just under it does not", async () => {
    const w1 = (await businessInsights(prisma, sys(), { outletId: outlets.W1, asOf })).insights.find((i) => i.code === "HIGH_WASTAGE");
    expect(w1).toMatchObject({ severity: "WARNING", category: "inventory", evidence: { wastage: 100, consumed: 900, wastagePct: 10 }, link: "/inventory/wastage" });
    expect(w1!.detail).toContain("2026-06-08 – 2026-06-14");
    expect(await codes("W2")).not.toContain("HIGH_WASTAGE");
  });

  it("a drawer close counts from ₹100 off; an unmapped sold code is reported with its quantity", async () => {
    const r = await businessInsights(prisma, sys(), { outletId: outlets.D, asOf });
    expect(r.window).toEqual({ from: "2026-06-08", to: "2026-06-14" });
    expect(r.insights.find((i) => i.code === "DRAWER_VARIANCE")).toMatchObject({ evidence: { sessions: 1, netVariance: -100 } });
    expect(r.insights.find((i) => i.code === "UNMAPPED_SALES")).toMatchObject({ severity: "WARNING", evidence: { codes: 1, qty: 3 } });
    // Most severe first, then by code.
    const order = r.insights.map((i) => ({ CRITICAL: 0, WARNING: 1, INFO: 2 })[i.severity]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("each rule needs its permission: the kitchen gets stock rules only, a cashier none", async () => {
    const kitchen = await businessInsights(prisma, role("KITCHEN", outlets.D), { outletId: outlets.D, asOf });
    expect(kitchen.insights.map((i) => i.code)).toContain("UNMAPPED_SALES");
    expect(kitchen.insights.every((i) => i.category === "inventory")).toBe(true);
    await expect(businessInsights(prisma, role("CASHIER", outlets.D), { outletId: outlets.D, asOf })).rejects.toBeInstanceOf(ForbiddenError);
  });
});
