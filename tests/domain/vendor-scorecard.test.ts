/**
 * Roadmap G-22: the vendor scorecard, with figures worked out by hand (outlet in IST).
 *
 *  Fresh Farms: two receipts in June. One against a PO expected 10 June, received 10 June 23:00 IST (on time); one
 *    against a PO expected 12 June, received 13 June 00:30 IST (late: the next business day, though still 12 June in
 *    UTC). Tomatoes ₹30/kg (first ever: nothing to compare) then ₹38/kg (+26.7%: over the 25% line, a rise); 2 of 40 kg
 *    damaged. Value 10 × 30 + 30 × 38 = ₹1,440; share 1440 / 2040 = 70.6%.
 *  Daily Dairy: one receipt without a PO (on time not measured): milk ₹50/l after a May receipt at ₹48 (+4.2%: under
 *    the line, compared but not a rise). Value 12 × 50 = ₹600 (29.4%). The May receipt is outside the period.
 *  A draft (unposted) receipt and another restaurant's receipt never count.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError, ValidationError } from "@/server/db/scope";
import { vendorScorecard } from "@/server/services/vendorScorecard";
import { INSIGHT_RULES } from "@/server/services/insights";
import { getReport } from "@/server/services/reports";

const RUN = Date.now().toString(36);
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
let orgId: string, A: string;
const V: Record<string, string> = {};
const M: Record<string, string> = {};
let n = 0;
const role = (r: string): AccessContext => ({ userId: `${r}-${RUN}`, organizationId: orgId, outletIds: [A], roles: [r], outletRoles: { [A]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

/** A goods receipt (posted unless said otherwise) with its ledger rows, optionally against a PO with an expected date. */
async function receipt(vendor: string, at: Date, lines: Array<{ mat: string; qty: number; rate: number; damaged?: number }>, o: { expected?: Date; status?: string; org?: string; outlet?: string } = {}) {
  const org = o.org ?? orgId;
  const outletId = o.outlet ?? A;
  const po = o.expected ? await prisma.purchaseOrder.create({ data: { organizationId: org, outletId, number: `PO-${RUN}-${++n}`, vendorId: V[vendor], status: "RECEIVED", expectedDate: o.expected } }) : null;
  const grn = await prisma.goodsReceipt.create({
    data: {
      organizationId: org, outletId, number: `GRN-${RUN}-${++n}`, vendorId: V[vendor], poId: po?.id ?? null, status: o.status ?? "POSTED", receivedAt: at,
      lines: { create: lines.map((l) => ({ organizationId: org, materialId: M[l.mat], qty: l.qty, rate: l.rate, damagedQty: l.damaged ?? 0 })) },
    },
  });
  if ((o.status ?? "POSTED") === "POSTED") {
    for (const l of lines) await prisma.inventoryLedger.create({ data: { organizationId: org, outletId, materialId: M[l.mat], txnType: "PURCHASE_RECEIPT", qty: l.qty, rate: l.rate, amount: l.qty * l.rate, sourceType: "GRN", sourceId: grn.id, createdAt: at } });
  }
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `VS ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `VS${RUN}`, name: "Scorecard", timezone: "Asia/Kolkata" } })).id;
  const kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  for (const m of ["Tomato", "Milk"]) M[m] = (await prisma.material.create({ data: { organizationId: orgId, sku: `${m}-${RUN}`, name: `${m} ${RUN}`, baseUnitId: kg } })).id;
  for (const v of ["Fresh Farms", "Daily Dairy"]) V[v] = (await prisma.vendor.create({ data: { organizationId: orgId, name: `${v} ${RUN}` } })).id;

  await receipt("Daily Dairy", ist("2026-05-20", "09:00"), [{ mat: "Milk", qty: 10, rate: 48 }]); // before the period
  await receipt("Fresh Farms", ist("2026-06-10", "23:00"), [{ mat: "Tomato", qty: 10, rate: 30 }], { expected: ist("2026-06-10", "00:00") });
  await receipt("Fresh Farms", ist("2026-06-13", "00:30"), [{ mat: "Tomato", qty: 30, rate: 38, damaged: 2 }], { expected: ist("2026-06-12", "00:00") });
  await receipt("Daily Dairy", ist("2026-06-11", "08:00"), [{ mat: "Milk", qty: 12, rate: 50 }]);
  await receipt("Daily Dairy", ist("2026-06-14", "08:00"), [{ mat: "Milk", qty: 99, rate: 99 }], { status: "DRAFT" });
});
afterAll(async () => { await prisma.$disconnect(); });

const june = { from: ist("2026-06-01", "00:00"), to: ist("2026-06-30", "23:59") };

describe("vendor scorecard", () => {
  it("value and share, on time by business day, damaged share, and price rises against the last price paid", async () => {
    expect(INSIGHT_RULES.priceChangePct).toBe(25);
    const rows = await vendorScorecard(prisma, systemContext(orgId, [A]), { outletId: A, ...june });
    expect(rows).toEqual([
      { vendorId: V["Fresh Farms"], vendor: `Fresh Farms ${RUN}`, receipts: 2, value: 1440, sharePct: 70.6, onTimePct: 50, onTimeOf: 2, damagedPct: 5, priceRises: 1, comparedOf: 1 },
      { vendorId: V["Daily Dairy"], vendor: `Daily Dairy ${RUN}`, receipts: 1, value: 600, sharePct: 29.4, onTimePct: null, onTimeOf: 0, damagedPct: 0, priceRises: 0, comparedOf: 1 },
    ]);
  });

  it("through the report registry for the people who buy; the kitchen and the cashier cannot; bad ranges are refused", async () => {
    const r = await getReport(prisma, role("MANAGER"), "VENDOR_SCORECARD", { outletId: A, from: "2026-06-01", to: "2026-06-30" });
    expect(r.rows.map((x) => [x.vendor, x.onTimePct])).toEqual([[`Fresh Farms ${RUN}`, 50], [`Daily Dairy ${RUN}`, ""]]);
    await expect(getReport(prisma, role("KITCHEN"), "VENDOR_SCORECARD", { outletId: A })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getReport(prisma, role("CASHIER"), "VENDOR_SCORECARD", { outletId: A })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(vendorScorecard(prisma, systemContext(orgId, [A]), { outletId: A, from: june.to, to: june.from })).rejects.toBeInstanceOf(ValidationError);
  });

  it("a period without posted receipts is empty", async () => {
    expect(await vendorScorecard(prisma, systemContext(orgId, [A]), { outletId: A, from: ist("2026-07-01", "00:00"), to: ist("2026-07-31", "23:59") })).toEqual([]);
  });
});
