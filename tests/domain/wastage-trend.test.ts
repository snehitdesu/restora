/**
 * Roadmap G-21: the owner's wastage trend (report WASTAGE_TREND).
 *
 *  - wastage, spoilage and staff meals at cost, bucketed by the outlet's business day, ISO week (Monday) or month;
 *    a movement at 00:15 IST on Monday belongs to the new week even though it is Sunday in UTC;
 *  - each period names the item that cost the most; sales consumption and counts are not wastage;
 *  - costs are shown, so the kitchen (no reports.view) cannot run it; another restaurant's rows never appear;
 *  - the same figures come out as CSV.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError } from "@/server/db/scope";
import { exportReportCSV, getReport } from "@/server/services/reports";
import { wastageTrend } from "@/server/services/wastageTrend";

const RUN = Date.now().toString(36);
let orgId: string, A: string, otherOrg: string;
const M: Record<string, string> = {};
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
const role = (r: string): AccessContext => ({ userId: `${r}-${RUN}`, organizationId: orgId, outletIds: [A], roles: [r], outletRoles: { [A]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const move = (org: string, outletId: string, mat: string, txnType: string, amount: number, at: Date) =>
  prisma.inventoryLedger.create({ data: { organizationId: org, outletId, materialId: M[mat], txnType, qty: -1, rate: Math.abs(amount), amount, createdAt: at } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `WT ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `WT${RUN}`, name: "Waste", timezone: "Asia/Kolkata" } })).id;
  const kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  for (const m of ["Rice", "Dal", "Oil", "Milk"]) M[m] = (await prisma.material.create({ data: { organizationId: orgId, sku: `${m}-${RUN}`, name: `${m} ${RUN}`, baseUnitId: kg } })).id;
  // Week of Mon 1 June: rice wasted twice, dal spoiled, a staff meal late on Sunday.
  await move(orgId, A, "Rice", "WASTAGE", -100, ist("2026-06-01", "10:00"));
  await move(orgId, A, "Rice", "WASTAGE", -30, ist("2026-06-02", "10:00"));
  await move(orgId, A, "Dal", "SPOILAGE", -120, ist("2026-06-03", "18:00"));
  await move(orgId, A, "Milk", "STAFF_MEAL", -20, ist("2026-06-07", "23:30"));
  // Monday 8 June 00:15 IST = Sunday 7 June 18:45 UTC: the new week.
  await move(orgId, A, "Oil", "WASTAGE", -60, ist("2026-06-08", "00:15"));
  // Not wastage.
  await move(orgId, A, "Rice", "SALE_CONSUMPTION", -999, ist("2026-06-02", "13:00"));
  await move(orgId, A, "Rice", "COUNT_ADJUSTMENT", -500, ist("2026-06-04", "22:00"));
  // Another restaurant.
  otherOrg = (await prisma.organization.create({ data: { name: `WT other ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  const B = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `WTX${RUN}`, name: "Elsewhere", timezone: "Asia/Kolkata" } })).id;
  await move(otherOrg, B, "Rice", "WASTAGE", -7777, ist("2026-06-02", "10:00"));
});
afterAll(async () => { await prisma.$disconnect(); });

const june = { from: ist("2026-06-01", "00:00"), to: ist("2026-06-30", "23:59") };

describe("wastage trend", () => {
  it("weeks run Monday to Sunday in the outlet's calendar; each names its costliest item", async () => {
    expect(await wastageTrend(prisma, systemContext(orgId, [A]), { outletId: A, ...june, granularity: "week" })).toEqual([
      { period: "2026-06-01", wastage: 130, spoilage: 120, staffMeals: 20, total: 270, entries: 4, topMaterial: `Rice ${RUN}`, topCost: 130 },
      { period: "2026-06-08", wastage: 60, spoilage: 0, staffMeals: 0, total: 60, entries: 1, topMaterial: `Oil ${RUN}`, topCost: 60 },
    ]);
  });

  it("by day and by month", async () => {
    const days = await wastageTrend(prisma, systemContext(orgId, [A]), { outletId: A, ...june, granularity: "day" });
    expect(days.map((d) => [d.period, d.total])).toEqual([["2026-06-01", 100], ["2026-06-02", 30], ["2026-06-03", 120], ["2026-06-07", 20], ["2026-06-08", 60]]);
    expect((await wastageTrend(prisma, systemContext(orgId, [A]), { outletId: A, ...june, granularity: "month" })).map((m) => [m.period, m.total])).toEqual([["2026-06", 330]]);
  });

  it("through the report registry (weekly by default) and as CSV; the kitchen cannot see costs", async () => {
    const r = await getReport(prisma, role("MANAGER"), "WASTAGE_TREND", { outletId: A, from: "2026-06-01", to: "2026-06-30" });
    expect(r.rows.map((x) => x.period)).toEqual(["2026-06-01", "2026-06-08"]);
    const csv = await exportReportCSV(role("MANAGER"), "WASTAGE_TREND", { outletId: A, from: "2026-06-01", to: "2026-06-30", granularity: "month" });
    expect(csv.csv.split("\r\n").slice(0, 2)).toEqual(["Period,Wastage,Spoilage,Staff meals,Total at cost,Entries,Largest item,Largest item cost", `2026-06,190,120,20,330,5,Rice ${RUN},130`]);
    await expect(getReport(prisma, role("KITCHEN"), "WASTAGE_TREND", { outletId: A })).rejects.toBeInstanceOf(ForbiddenError);
  });
});
