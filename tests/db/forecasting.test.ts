/**
 * V6 increment 10 against the real services (SQLite and PostgreSQL): demand forecasting from the inventory ledger.
 * docs/v6/FORECASTING_SPECIFICATION.md §6.
 *  1. fewer than 14 days of usage: no number, INSUFFICIENT_HISTORY;
 *  2. steady usage: level = usage, HIGH confidence, an explanation, shortfall against stock on hand;
 *  4. an override is stored with its reason and audited; the model's number is kept; the plan uses the override;
 *  5. a recorded forecast is PENDING until its horizon has passed, then gets MAPE / WAPE from the ledger;
 *  6. a shortfall becomes a DRAFT indent (source FORECAST), never a purchase order;
 *  7. permissions and tenants.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError, NotFoundError } from "@/server/db/scope";
import { draftIndentFromForecast, forecastAccuracyReport, forecastOutlet, recordForecasts, saveForecastOverride } from "@/server/services/forecasting";

const RUN = Date.now().toString(36);
let orgId: string, outlet: string, ctx: AccessContext, kg: string;
let steady: string, fresh: string;

const member = (role: string, perms: string[] = []): AccessContext => ({ userId: `${role}-${RUN}`, organizationId: orgId, outletIds: [outlet], roles: [role], outletRoles: { [outlet]: [role] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false, ...(perms.length ? {} : {}) });
/** Noon IST on the business date `daysAgo` days before today. */
const at = (daysAgo: number) => {
  const d = new Date(Date.now() - daysAgo * 86_400_000);
  const ist = new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  return new Date(`${ist}T06:30:00Z`);
};
async function use(materialId: string, qty: number, daysAgo: number) {
  await prisma.inventoryLedger.create({ data: { organizationId: orgId, outletId: outlet, materialId, txnType: "SALE_CONSUMPTION", qty: -qty, createdAt: at(daysAgo) } });
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Forecast ${RUN}` } })).id;
  outlet = (await prisma.outlet.create({ data: { organizationId: orgId, code: `FC${RUN}`, name: "FC", timezone: "Asia/Kolkata" } })).id;
  ctx = systemContext(orgId, [outlet]);
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: "kg", name: "Kilogram", kind: "WEIGHT" } })).id;
  steady = (await prisma.material.create({ data: { organizationId: orgId, name: `Rice ${RUN}`, sku: `RICE-${RUN}`, baseUnitId: kg } })).id;
  fresh = (await prisma.material.create({ data: { organizationId: orgId, name: `Paneer ${RUN}`, sku: `PNR-${RUN}`, baseUnitId: kg } })).id;
  await prisma.inventoryLedger.create({ data: { organizationId: orgId, outletId: outlet, materialId: steady, txnType: "OPENING_BALANCE", qty: 10, createdAt: at(40) } });
  for (let d = 1; d <= 28; d++) await use(steady, 4, d);
  for (let d = 1; d <= 5; d++) await use(fresh, 2, d);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("forecasting service (increment 10)", () => {
  it("1–2. steady usage is forecast with an explanation; too little history gets no number", async () => {
    const f = await forecastOutlet(prisma, ctx, { outletId: outlet, horizon: 7 });
    const rice = f.rows.find((r) => r.material.id === steady)!;
    const paneer = f.rows.find((r) => r.material.id === fresh)!;
    expect(rice.forecast.status).toBe("OK");
    if (rice.forecast.status !== "OK") return;
    expect(rice.forecast.level).toBeCloseTo(4, 3);
    expect(rice.forecast.confidence).toBe("HIGH");
    expect(rice.forecast.total).toBeCloseTo(28, 3);
    expect(rice.forecast.explanation).toMatch(/About 4 kg a day/);
    // On hand: 10 opening - 28 x 4 used = -102 -> shortfall is the whole forecast.
    expect(rice.onHand).toBeCloseTo(10 - 112, 3);
    expect(rice.shortfall).toBeCloseTo(28, 3);
    expect(paneer.forecast).toMatchObject({ status: "INSUFFICIENT_HISTORY", daysOfHistory: 5 });
    expect(paneer.plannedTotal).toBeNull();
  });

  it("4. an override is stored with its reason, audited, and used for the plan; the model's number is kept", async () => {
    const o = await saveForecastOverride(ctx, { outletId: outlet, materialId: steady, horizon: 7, total: 50, reason: "Festival week: more biryani" });
    expect(o.modelTotal).toBeCloseTo(28, 3);
    const rice = (await forecastOutlet(prisma, ctx, { outletId: outlet, horizon: 7 })).rows.find((r) => r.material.id === steady)!;
    expect(rice.override).toMatchObject({ total: 50, reason: "Festival week: more biryani" });
    expect(rice.plannedTotal).toBe(50);
    expect(rice.forecast.status === "OK" && rice.forecast.total).toBeCloseTo(28, 3);
    expect(await prisma.auditLog.count({ where: { organizationId: orgId, entityType: "ForecastOverride", entityId: o.id } })).toBe(1);
  });

  it("5. a recorded forecast is pending until its horizon has passed, then gets MAPE and WAPE", async () => {
    expect((await recordForecasts(ctx, { outletId: outlet, horizon: 7 })).recorded).toBe(1); // rice only (paneer has too little history)
    expect((await recordForecasts(ctx, { outletId: outlet, horizon: 7 })).recorded).toBe(0); // once per day
    let report = await forecastAccuracyReport(prisma, ctx, { outletId: outlet });
    expect(report.find((r) => r.materialId === steady)).toMatchObject({ status: "PENDING", mape: null });
    // A forecast made 10 days ago for 3 days (5 kg / day predicted); the ledger shows 4 kg / day.
    const start = new Date(at(10).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const add = (n: number) => new Date(Date.parse(`${start}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
    await prisma.forecastSnapshot.create({ data: { organizationId: orgId, outletId: outlet, materialId: steady, startDate: start, horizon: 3, days: JSON.stringify([0, 1, 2].map((i) => ({ date: add(i), qty: 5, low: 4, high: 6 }))), modelVersion: "test" } });
    report = await forecastAccuracyReport(prisma, ctx, { outletId: outlet });
    const past = report.find((r) => r.startDate === start && r.horizon === 3)!;
    expect(past.status).toBe("EVALUATED");
    expect(past.mape).toBeCloseTo(25, 2); // |4 - 5| / 4
    expect(past.wape).toBeCloseTo(25, 2);
  });

  it("6. a shortfall becomes a DRAFT indent from the forecast, never a purchase order", async () => {
    const pos = await prisma.purchaseOrder.count({ where: { organizationId: orgId } });
    const indent = await draftIndentFromForecast(ctx, { outletId: outlet, horizon: 7, materialIds: [steady, fresh] });
    expect(indent).toMatchObject({ status: "DRAFT", source: "FORECAST" });
    const lines = await prisma.purchaseIndentLine.findMany({ where: { indentId: indent.id } });
    expect(lines).toHaveLength(1); // paneer has no forecast, so no shortfall line
    expect(Number(lines[0].qty)).toBeCloseTo(50, 3); // the override is the plan
    expect(await prisma.purchaseOrder.count({ where: { organizationId: orgId } })).toBe(pos);
  });

  it("7. a cashier cannot read forecasts; a store keeper cannot override; another organization gets not found", async () => {
    await expect(forecastOutlet(prisma, member("CASHIER"), { outletId: outlet })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveForecastOverride(member("KITCHEN"), { outletId: outlet, materialId: steady, horizon: 7, total: 1, reason: "nope" })).rejects.toBeInstanceOf(ForbiddenError);
    const other = systemContext((await prisma.organization.create({ data: { name: `FC other ${RUN}` } })).id);
    await expect(forecastOutlet(prisma, other, { outletId: outlet })).rejects.toBeInstanceOf(NotFoundError);
    await expect(draftIndentFromForecast(other, { outletId: outlet, materialIds: [steady] })).rejects.toBeInstanceOf(NotFoundError);
  });
});
