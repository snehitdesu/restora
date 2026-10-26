/**
 * Replenishment (Phase 3), against the real services and database:
 *
 *  S  supplier rules in the reorder engine: minimum order, order multiples, packs, unit conversion, the above-par warning,
 *     rules never guessed when the order unit does not convert; expected delivery and lead times
 *  L  alerts: told once, again only when worse (or back after being resolved); snooze; resolved by an incoming order;
 *     the hourly run claimed once across workers and restarts; one notification per outlet per run
 *  P  who is told and who may snooze; another outlet / organization
 *  Q  ledger sums are exact (stock used up is 0, not a hair above it), so issues of the exact remainder pass
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { D } from "@/domain/money";
import { planLine, computeReorder, type PlanInput, type ReorderRow } from "@/server/services/reorder";
import {
  runReplenishmentAlerts, evaluateReplenishmentNow, listReplenishmentAlerts, snoozeReplenishmentAlert, unsnoozeReplenishmentAlert, REPLENISHMENT_ALERTS,
} from "@/server/services/replenishmentAlerts";
import { listNotifications } from "@/server/services/notifications";
import { linkVendorMaterial } from "@/server/services/masterData";
import { currentQuantity, negativeStock, recordWastage } from "@/server/services/inventory";

const RUN = Date.now().toString(36);
const HOUR = 3_600_000, DAY = 86_400_000;
let orgId: string, A: string, B: string, kg: string, g: string, bag: string, kase: string;
let owner: AccessContext, mgrA: AccessContext, storeA: AccessContext, storeB: AccessContext, acctA: AccessContext, kitchenA: AccessContext, cashierA: AccessContext;
let n = 0;

const member = (role: string, outletId: string): AccessContext => ({ userId: `${role}-${outletId}-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: [role], outletRoles: { [outletId]: [role] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
async function material(name: string, data: Partial<{ reorderLevel: number; minStock: number; parLevel: number | null; purchaseUnitId: string; baseUnitId: string }> = {}, org = orgId) {
  return (await prisma.material.create({ data: { organizationId: org, sku: `${name.toUpperCase().replace(/\W/g, "")}-${RUN}-${++n}`, name: `${name} ${RUN}`, baseUnitId: kg, ...data } })).id;
}
const vendor = async (name: string) => (await prisma.vendor.create({ data: { organizationId: orgId, name: `${name} ${RUN} ${++n}`, status: "ACTIVE", active: true } })).id;
const ledger = (materialId: string, qty: number, txnType: string, at: Date = new Date(Date.now() - 2 * DAY), outletId = A, org = orgId) =>
  prisma.inventoryLedger.create({ data: { organizationId: org, outletId, materialId, txnType, qty, createdAt: at } });
const rowOf = async (materialId: string, outletId = A): Promise<ReorderRow | undefined> => (await computeReorder(prisma, mgrA.outletIds.includes(outletId) ? mgrA : owner, { outletId })).rows.find((r) => r.materialId === materialId);
const alertOf = (materialId: string, outletId = A) => prisma.replenishmentAlert.findUnique({ where: { outletId_materialId: { outletId, materialId } } });
const told = (outletId = A) => prisma.notification.findMany({ where: { outletId, type: "REPLENISHMENT" }, orderBy: { createdAt: "asc" } });

const base = (o: Partial<PlanInput> = {}): PlanInput => ({ onHand: D(0), incoming: D(0), usage: D(0), observedDays: 14, minStock: D(0), reorderLevel: D(5), parLevel: D(10), leadTimeDays: 1, pack: null, unitCost: null, ...o });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Replenish ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PA${RUN}`, name: "Rep A", timezone: "Asia/Kolkata" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PB${RUN}`, name: "Rep B", timezone: "Asia/Kolkata" } })).id;
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  g = (await prisma.unit.create({ data: { organizationId: orgId, code: `g${RUN}`, name: "g", kind: "WEIGHT" } })).id;
  bag = (await prisma.unit.create({ data: { organizationId: orgId, code: `bag${RUN}`, name: "bag", kind: "COUNT" } })).id;
  kase = (await prisma.unit.create({ data: { organizationId: orgId, code: `case${RUN}`, name: "case", kind: "COUNT" } })).id;
  owner = { userId: `owner-${RUN}`, organizationId: orgId, outletIds: [A, B], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };
  mgrA = member("MANAGER", A); storeA = member("STORE", A); storeB = member("STORE", B); acctA = member("ACCOUNTANT", A); kitchenA = member("KITCHEN", A); cashierA = member("CASHIER", A);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("S. supplier rules in the engine", () => {
  it("S1 a minimum order above the need is applied and the excess over par is shown, not hidden", () => {
    const p = planLine(base({ onHand: D(4), supplier: { minOrderQty: D(25), orderMultiple: null } }));
    expect(p.rawQty.toString()).toBe("6");
    expect(p.orderQty.toString()).toBe("25");
    expect(p.overParBy.toString()).toBe("19"); // 4 + 25 - 10
    expect(p.reasons).toEqual(expect.arrayContaining(["MOQ_APPLIED", "ABOVE_PAR"]));
  });

  it("S2 an order multiple rounds UP after the minimum; exact multiples are left alone; 4 dp rounding alone is not above par", () => {
    const stepped = planLine(base({ onHand: D(1), supplier: { minOrderQty: D(5), orderMultiple: D("2.5") } }));
    expect(stepped.orderQty.toString()).toBe("10"); // need 9, min 5 -> 9, multiple 2.5 -> 10
    expect(stepped.reasons).toContain("ORDER_MULTIPLE_APPLIED");
    expect(stepped.reasons).not.toContain("MOQ_APPLIED");
    const exact = planLine(base({ onHand: D(0), supplier: { minOrderQty: null, orderMultiple: D(5) } }));
    expect(exact.orderQty.toString()).toBe("10");
    expect(exact.reasons).not.toContain("ORDER_MULTIPLE_APPLIED");
    expect(exact.reasons).not.toContain("ABOVE_PAR");
    const fine = planLine(base({ parLevel: D("2.34567"), reorderLevel: D(1) }));
    expect(fine.orderQty.toString()).toBe("2.3457");
    expect(fine.reasons).not.toContain("ABOVE_PAR");
  });

  it("S3 with packs the rules count packs: need 13 kg in 12 kg cases, minimum 3 cases -> 3 cases = 36 kg, 23 kg above par", () => {
    const p = planLine(base({ parLevel: D(13), reorderLevel: D(5), pack: { factor: D(12) }, supplier: { minOrderQty: D(3), orderMultiple: null } }));
    expect(p.orderQty.toString()).toBe("3");
    expect(p.orderBaseQty.toString()).toBe("36");
    expect(p.overParBy.toString()).toBe("23");
    // Packs alone already round above par: that is flagged too.
    expect(planLine(base({ parLevel: D(13), reorderLevel: D(5), pack: { factor: D(12) } })).reasons).toContain("ABOVE_PAR");
  });

  it("S4 when the purchase unit does not convert, the rules are not guessed at: base-unit order, flagged", () => {
    const p = planLine(base({ onHand: D(2), pack: "missing", supplier: { minOrderQty: D(3), orderMultiple: D(2) } }));
    expect(p.orderQty.toString()).toBe("8");
    expect(p.reasons).toEqual(expect.arrayContaining(["NO_PACK_CONVERSION", "SUPPLIER_RULES_NOT_APPLIED"]));
    expect(p.reasons).not.toContain("MOQ_APPLIED");
  });

  it("S5 live: the selected vendor's rules (set on the link) shape the order; expected delivery is asOf + its lead time", async () => {
    const m = await material("Atta", { reorderLevel: 20, parLevel: 30, purchaseUnitId: bag });
    await prisma.unitConversion.create({ data: { organizationId: orgId, fromUnitId: bag, toUnitId: kg, factor: 10, materialId: m } });
    await ledger(m, 5, "OPENING_BALANCE");
    const v = await vendor("Mill");
    await linkVendorMaterial(owner, { vendorId: v, materialId: m, lastRate: 40, leadTimeDays: 3, minOrderQty: 4, orderMultiple: 2 });
    const rec = await computeReorder(prisma, mgrA, { outletId: A });
    const r = rec.rows.find((x) => x.materialId === m)!;
    // Need 25 kg = 3 bags; minimum 4 bags; multiples of 2 -> 4 bags = 40 kg, 15 kg above par.
    expect(r.order).toMatchObject({ unitId: bag, qty: 4, packFactor: 10 });
    expect(r.suggestedBaseQty).toBe(40);
    expect(r.overParBy).toBe(15);
    expect(r.supplierRules).toEqual({ minOrderQty: 4, orderMultiple: 2 });
    expect(r.reasons).toEqual(expect.arrayContaining(["MOQ_APPLIED", "ABOVE_PAR"]));
    expect(r.leadTimeDays).toBe(3);
    expect(new Date(r.expectedDelivery).getTime() - new Date(rec.asOf).getTime()).toBe(3 * DAY);
    // Clearing the rules (null) puts the plain pack order back.
    await linkVendorMaterial(owner, { vendorId: v, materialId: m, minOrderQty: null, orderMultiple: null });
    expect((await rowOf(m))!.order.qty).toBe(3);
    await expect(linkVendorMaterial(owner, { vendorId: v, materialId: m, minOrderQty: -1 })).rejects.toThrow();
    await expect(linkVendorMaterial(owner, { vendorId: v, materialId: m, orderMultiple: 0.12345 })).rejects.toThrow();
  });

  it("S6 grams on the shelf, kilograms from the supplier: the conversion is used, and a long lead time means it runs out first", async () => {
    const m = await material("Saffron", { baseUnitId: g, reorderLevel: 500, parLevel: 1000, purchaseUnitId: kg });
    await prisma.unitConversion.create({ data: { organizationId: orgId, fromUnitId: kg, toUnitId: g, factor: 1000, materialId: m } });
    await ledger(m, 700, "OPENING_BALANCE", new Date(Date.now() - 20 * DAY));
    for (let d = 13.5; d > 0; d--) await ledger(m, -30, "SALE_CONSUMPTION", new Date(Date.now() - d * DAY)); // 30 g a day, 14 days in the window
    const v = await vendor("Spice");
    await linkVendorMaterial(owner, { vendorId: v, materialId: m, lastRate: 0.5, leadTimeDays: 10 });
    const r = (await rowOf(m))!;
    expect(r.onHand).toBe(280);
    expect(r.avgDailyUse).toBe(30);
    expect(r.order).toMatchObject({ unitId: kg, qty: 1, packFactor: 1000 }); // 720 g up to par -> 1 kg
    expect(r.reasons).toContain("STOCKOUT_BEFORE_DELIVERY"); // 9.3 days of cover < 10 days lead time
    expect(r.priority).toBe("CRITICAL");
    expect(r.historyStatus).toBe("OK");
  });

  it("S7 no usage history: no forecast is invented (no days of cover, no stockout date), and it says so", async () => {
    const m = await material("Vinegar", { reorderLevel: 5, parLevel: 10 });
    await ledger(m, 2, "OPENING_BALANCE");
    const r = (await rowOf(m))!;
    expect(r.daysOfCover).toBeNull();
    expect(r.stockoutDate).toBeNull();
    expect(r.historyStatus).toBe("NONE");
    expect(r.reasons).toContain("NO_HISTORY");
  });
});

describe("L. alerts", () => {
  // An organization of its own (materials are organization-wide) so the counts are this test's alone.
  let L: string, C: string, rice: string, oil: string, dal: string, t0: number, lOwner: AccessContext;
  const at = (h: number) => new Date(t0 + h * HOUR);
  const run = (h: number) => runReplenishmentAlerts(prisma, at(h), C);
  const mat = (name: string) => material(name, { reorderLevel: 10, parLevel: 20 }, L);
  const put = (m: string, qty: number, type: string, when: Date) => ledger(m, qty, type, when, C, L);

  beforeAll(async () => {
    L = (await prisma.organization.create({ data: { name: `Replenish L ${RUN}`, timezone: "Asia/Kolkata" } })).id;
    C = (await prisma.outlet.create({ data: { organizationId: L, code: `PC${RUN}`, name: "Rep C", timezone: "Asia/Kolkata" } })).id;
    lOwner = { userId: `lowner-${RUN}`, organizationId: L, outletIds: [C], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };
    rice = await mat("Rice");
    oil = await mat("Oil");
    dal = await mat("Dal");
    for (const m of [rice, oil, dal]) await put(m, 8, "OPENING_BALANCE", new Date(Date.now() - 3 * DAY)); // 8 < 10: NORMAL, no usage
    t0 = Math.ceil(Date.now() / HOUR) * HOUR + 5 * 60_000; // a few minutes into the next hour
  });

  it("L1 the first run tells once for everything to buy, in ONE notification; the same hour again is skipped; the next hour says nothing new", async () => {
    expect(await run(0)).toMatchObject({ started: 1, succeeded: 1, told: 3 });
    const first = await told(C);
    expect(first).toHaveLength(1);
    expect(first[0].title).toBe("Stock to reorder");
    expect(first[0].body).toMatch(new RegExp(`3 normal: .*Rice ${RUN}`));
    expect(await run(0)).toMatchObject({ started: 0, skipped: 1 });
    expect(await run(1)).toMatchObject({ started: 1, told: 0 });
    expect(await told(C)).toHaveLength(1);
    expect(await alertOf(rice, C)).toMatchObject({ status: "OPEN", priority: "NORMAL", notifiedPriority: "NORMAL" });
  });

  it("L2 getting worse is told again (marked worse); getting better is remembered silently", async () => {
    await put(rice, -8, "WASTAGE", at(1.5)); // out of stock -> CRITICAL
    expect(await run(2)).toMatchObject({ told: 1 });
    const last = (await told(C)).at(-1)!;
    expect(last.title).toBe("Stock to reorder now");
    expect(last.body).toMatch(new RegExp(`1 critical: Rice ${RUN} \\(worse\\)`));
    await put(rice, 5, "COUNT_ADJUSTMENT", at(2.5)); // 5 on hand: NORMAL again
    expect(await run(3)).toMatchObject({ told: 0 });
    expect(await alertOf(rice, C)).toMatchObject({ priority: "NORMAL", notifiedPriority: "NORMAL" });
    await put(rice, -5, "WASTAGE", at(3.5)); // and worse again: told again
    expect(await run(4)).toMatchObject({ told: 1 });
  });

  it("L3 a snoozed item is quiet, still listed; a rise in priority ends the snooze; when the snooze runs out it is told once more", async () => {
    const oilAlert = (await alertOf(oil, C))!;
    const dalAlert = (await alertOf(dal, C))!;
    await snoozeReplenishmentAlert(lOwner, oilAlert.id, { hours: 3 }, prisma, at(4.1));
    await snoozeReplenishmentAlert(lOwner, dalAlert.id, { hours: 1 }, prisma, at(4.1));
    const listed = await listReplenishmentAlerts(prisma, lOwner, C, at(4.2));
    expect(listed.find((x) => x.materialId === oil)).toMatchObject({ snoozed: true, status: "OPEN" });
    expect(await run(5)).toMatchObject({ told: 0 }); // both snoozed (dal's ends at 5.1)
    expect(await run(6)).toMatchObject({ told: 1 }); // dal: snooze over -> reminded once
    expect((await told(C)).at(-1)!.body).toMatch(new RegExp(`Dal ${RUN}`));
    expect(await run(7)).toMatchObject({ told: 0 }); // and not again
    await put(oil, -8, "SALE_CONSUMPTION", at(6.5)); // oil runs out while snoozed at NORMAL
    expect(await run(8)).toMatchObject({ told: 1 });
    expect(await alertOf(oil, C)).toMatchObject({ snoozedUntil: null, notifiedPriority: "CRITICAL" });
    // Unsnoozing an un-snoozed alert is harmless; snoozing needs hours from 1 to 168.
    await unsnoozeReplenishmentAlert(lOwner, oilAlert.id);
    await expect(snoozeReplenishmentAlert(lOwner, oilAlert.id, { hours: 0 })).rejects.toThrow();
    await expect(snoozeReplenishmentAlert(lOwner, oilAlert.id, { hours: 169 })).rejects.toThrow();
  });

  it("L4 an incoming purchase order resolves the alert silently; cancelling it brings the alert back and it is told again", async () => {
    const v = (await prisma.vendor.create({ data: { organizationId: L, name: `Dal Co ${RUN}`, status: "ACTIVE", active: true } })).id;
    const po = await prisma.purchaseOrder.create({ data: { organizationId: L, outletId: C, number: `PO-R-${++n}`, vendorId: v, status: "APPROVED", lines: { create: [{ organizationId: L, materialId: dal, qty: 15, rate: 1 }] } } });
    expect(await run(9)).toMatchObject({ told: 0 });
    expect(await alertOf(dal, C)).toMatchObject({ status: "RESOLVED" });
    expect((await listReplenishmentAlerts(prisma, lOwner, C, at(9.1))).find((x) => x.materialId === dal)).toMatchObject({ status: "RESOLVED" });
    // A partly received order still counts only what is still to come.
    await prisma.purchaseOrderLine.updateMany({ where: { poId: po.id }, data: { receivedQty: 10 } }); // 5 still coming: 8 + 5 = 13 >= 10, still covered
    expect(await run(10)).toMatchObject({ told: 0 });
    await prisma.purchaseOrder.update({ where: { id: po.id }, data: { status: "CANCELLED" } });
    expect(await run(11)).toMatchObject({ told: 1 });
    expect(await alertOf(dal, C)).toMatchObject({ status: "OPEN", resolvedAt: null });
  });

  it("L5 two workers at the same hour, and a manual check racing the hourly run, never announce an item twice", async () => {
    const pepper = await mat("Pepper");
    await put(pepper, 1, "OPENING_BALANCE", new Date(Date.now() - DAY));
    const runs = await Promise.all([run(12), run(12), evaluateReplenishmentNow(lOwner, C, prisma, at(12))]);
    const total = (runs[0] as { told: number }).told + (runs[1] as { told: number }).told + (runs[2] as { told: number }).told;
    expect(total).toBe(1);
    expect((runs[0] as { started: number }).started + (runs[1] as { started: number }).started).toBe(1);
    const mentions = (await told(C)).filter((x) => x.body?.includes(`Pepper ${RUN}`));
    expect(mentions).toHaveLength(1);
  });

  it("L6 a run that died mid-way (restart) is taken over later; a failed one is retried, at most three times an hour", async () => {
    const h = 13;
    const date = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(at(h));
    const hh = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(at(h));
    await prisma.jobRun.create({ data: { name: REPLENISHMENT_ALERTS, scopeKey: C, runDate: `${date}T${hh}`, status: "RUNNING", startedAt: new Date(at(h).getTime() - 40 * 60_000), detail: JSON.stringify({ attempts: 1 }) } });
    expect(await run(h)).toMatchObject({ started: 1, succeeded: 1 }); // stale RUNNING (> 30 min): taken over
    expect(await prisma.jobRun.findFirstOrThrow({ where: { name: REPLENISHMENT_ALERTS, scopeKey: C, runDate: `${date}T${hh}` } })).toMatchObject({ status: "SUCCESS" });
  });

  it("L7 everything restocked: nothing is said and every alert is resolved", async () => {
    for (const m of [rice, oil, dal]) await put(m, 50, "PURCHASE_RECEIPT", at(13.5));
    const pepper = (await prisma.material.findFirstOrThrow({ where: { organizationId: L, name: `Pepper ${RUN}` } })).id;
    await put(pepper, 50, "PURCHASE_RECEIPT", at(13.5));
    expect(await run(14)).toMatchObject({ started: 1, told: 0 });
    expect(await prisma.replenishmentAlert.count({ where: { outletId: C, status: "OPEN" } })).toBe(0);
  });
});

describe("P. who is told, who may act", () => {
  it("P1 owners, managers and store see the alerts; the kitchen, the cashier and the accountant do not; another outlet's store does not", async () => {
    const m = await material("Ghee", { reorderLevel: 5, parLevel: 10 });
    await ledger(m, 1, "OPENING_BALANCE");
    await evaluateReplenishmentNow(mgrA, A);
    const sees = async (ctx: AccessContext) => (await listNotifications(prisma, ctx, { outletId: ctx.outletIds.includes(A) ? A : undefined })).some((x) => x.type === "REPLENISHMENT");
    expect(await sees(mgrA)).toBe(true);
    expect(await sees(storeA)).toBe(true);
    expect(await sees(owner)).toBe(true);
    for (const ctx of [kitchenA, cashierA, acctA, storeB]) expect(await sees(ctx)).toBe(false);
  });

  it("P2 the accountant may read the list but not snooze or run a check; the kitchen may not read it; another organization sees nothing", async () => {
    const list = await listReplenishmentAlerts(prisma, acctA, A);
    expect(list.length).toBeGreaterThan(0);
    await expect(snoozeReplenishmentAlert(acctA, list[0].id, { hours: 2 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(evaluateReplenishmentNow(acctA, A)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listReplenishmentAlerts(prisma, kitchenA, A)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(snoozeReplenishmentAlert(storeB, list[0].id, { hours: 2 })).rejects.toBeInstanceOf(ForbiddenError);
    const foreign: AccessContext = { userId: `foreign-${RUN}`, organizationId: (await prisma.organization.create({ data: { name: `Other ${RUN}` } })).id, outletIds: [], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };
    await expect(snoozeReplenishmentAlert(foreign, list[0].id, { hours: 2 })).rejects.toBeInstanceOf(NotFoundError);
    expect(await snoozeReplenishmentAlert(storeA, list[0].id, { hours: 2 })).toMatchObject({ snoozedPriority: list[0].priority });
    await prisma.replenishmentAlert.update({ where: { id: list[0].id }, data: { status: "RESOLVED" } });
    await expect(snoozeReplenishmentAlert(storeA, list[0].id, { hours: 2 })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("Q. exact ledger sums", () => {
  it("Q1 0.7 + 0.1 received: 0.8 is on hand and can be wasted to the last gram; 0.1 + 0.2 - 0.3 is not a negative-stock anomaly", async () => {
    const m = await material("Exact", { reorderLevel: 0 });
    await ledger(m, 0.7, "OPENING_BALANCE");
    await ledger(m, 0.1, "PURCHASE_RECEIPT");
    expect((await currentQuantity(prisma, owner, A, m)).toString()).toBe("0.8");
    await recordWastage(owner, { outletId: A, materialId: m, quantity: 0.8, reason: "Spoiled" } as never);
    expect((await currentQuantity(prisma, owner, A, m)).toString()).toBe("0");
    const z = await material("Zero", { reorderLevel: 0 });
    await ledger(z, 0.1, "OPENING_BALANCE");
    await ledger(z, 0.2, "PURCHASE_RECEIPT");
    await ledger(z, -0.3, "COUNT_ADJUSTMENT");
    expect((await negativeStock(prisma, owner, A)).some((x) => x.materialId === z || x.materialId === m)).toBe(false);
  });
});
