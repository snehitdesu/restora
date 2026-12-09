/**
 * Owner Dashboard Slice 1C: daily sales targets (services/salesTargets.ts), the pure progress rule
 * (domain/dashboardHeadlines.ts targetProgress) and the owner view's `target`. Approved engineering proposal, 2026-11-22.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { contextFromMemberships } from "@/server/auth/context";
import { ForbiddenError, ValidationError } from "@/server/db/scope";
import { getSalesTargets, saveSalesTargets, targetForDate } from "@/server/services/salesTargets";
import { ownerDashboardHeadlines } from "@/server/services/ownerDashboard";
import { targetPace, targetProgress, weekdayOf } from "@/domain/dashboardHeadlines";

describe("targetProgress (pure)", () => {
  it("no target, or a non-positive one: NONE, nothing invented", () => {
    expect(targetProgress(500, null)).toEqual({ state: "NONE" });
    expect(targetProgress(500, { amount: 0, source: "WEEKDAY" })).toEqual({ state: "NONE" });
  });
  it("part way, met, and over", () => {
    expect(targetProgress(2500, { amount: 10000, source: "WEEKDAY" })).toEqual({ state: "SET", source: "WEEKDAY", target: 10000, achieved: 2500, pct: 25, displayPct: 25, remaining: 7500, met: false, pace: { state: "FINAL" } });
    expect(targetProgress(10000, { amount: 10000, source: "DATE" })).toMatchObject({ pct: 100, remaining: 0, met: true });
    expect(targetProgress(12345.67, { amount: 10000, source: "DATE" })).toMatchObject({ displayPct: 123.5, remaining: 0, met: true });
  });
  it("net sales below zero (refunds) stay honest", () => {
    expect(targetProgress(-200, { amount: 1000, source: "WEEKDAY" })).toMatchObject({ achieved: -200, pct: -20, remaining: 1200, met: false });
  });
  it("money rounding: 1/3 of the target", () => {
    expect(targetProgress(100, { amount: 300, source: "WEEKDAY" })).toMatchObject({ displayPct: 33.3 });
  });
  it("pace: share of a whole day sold by now on earlier closed same weekdays; planned closures, open and empty days left out", () => {
    const day = (sameTime: number, fullDay: number, closed = true, plannedClosure = false) => ({ sameTime, fullDay, closed, plannedClosure });
    // 200+300+100 by now of 1000+1000+1000 -> share 0.2; target 10000 -> expected 2000; achieved 2500 -> 500 ahead.
    expect(targetPace(10000, 2500, [day(200, 1000), day(300, 1000), day(100, 1000), day(0, 0, false, true)])).toEqual({ state: "OK", expectedByNow: 2000, dayShare: 0.2, sample: 3, ahead: 500 });
    expect(targetPace(10000, 1500, [day(200, 1000), day(300, 1000), day(100, 1000)])).toMatchObject({ ahead: -500 });
    // Not closed, planned closure, no sales: none count; fewer than 3 usable days -> no expected figure.
    expect(targetPace(10000, 0, [day(200, 1000), day(300, 1000, false), day(0, 0), day(0, 0, false, true)])).toEqual({ state: "INSUFFICIENT_DATA", eligible: 1 });
    // A late refund cannot make the share exceed the whole day.
    expect(targetPace(1000, 0, [day(1200, 1000), day(1100, 1000), day(1000, 1000)])).toMatchObject({ dayShare: 1, expectedByNow: 1000 });
    // Day closed: the whole target applies, no pace.
    expect(targetPace(1000, 0, null)).toEqual({ state: "FINAL" });
    expect(targetProgress(2500, { amount: 10000, source: "WEEKDAY" }, [day(200, 1000), day(300, 1000), day(100, 1000)])).toMatchObject({ pace: { state: "OK", expectedByNow: 2000 } });
  });

  it("weekday of a business date does not depend on the server time zone", () => {
    expect(weekdayOf("2026-11-22")).toBe(0); // Sunday
    expect(weekdayOf("2026-11-23")).toBe(1);
  });
});

const RUN = Date.now().toString(36);
let orgId: string, A: string, B: string, otherOrg: string, otherOutlet: string;
const ctxAs = (role: string, outletId: string | null, org = () => orgId, outlets = () => [{ id: A, active: true }, { id: B, active: true }]) =>
  contextFromMemberships({ id: `u-${role}`, organizationId: org(), isSuperAdmin: false }, [{ role, outletId }], outlets());
const owner = () => ctxAs("OWNER", null);

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Tgt ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TA${RUN}`, name: "A", timezone: "Asia/Kolkata" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TB${RUN}`, name: "B", timezone: "Asia/Kolkata" } })).id;
  otherOrg = (await prisma.organization.create({ data: { name: `Tgt other ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  otherOutlet = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `TX${RUN}`, name: "X", timezone: "Asia/Kolkata" } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("saving and reading targets", () => {
  it("weekday targets round-trip, audited once; saving the same values again writes nothing", async () => {
    const week = [null, 10000, 10000, 10000, 12000, 20000, 25000];
    const r = await saveSalesTargets(owner(), { outletId: A, weekdays: week });
    expect(r).toMatchObject({ weekdays: week, overrides: [], changed: 6 });
    expect(await getSalesTargets(prisma, owner(), { outletId: A })).toEqual({ weekdays: week, overrides: [] });
    expect((await saveSalesTargets(owner(), { outletId: A, weekdays: week })).changed).toBe(0);
    const audits = await prisma.auditLog.findMany({ where: { organizationId: orgId, entityType: "OutletSalesTarget" } });
    expect(audits).toHaveLength(1);
    expect(JSON.parse(audits[0].after!)).toMatchObject({ "dow:1": 10000, "dow:6": 25000 });
    expect(JSON.parse(audits[0].after!)).not.toHaveProperty("dow:0");
  });

  it("changing one weekday and removing another audits only those, with before and after", async () => {
    const r = await saveSalesTargets(owner(), { outletId: A, weekdays: [null, 11000, 10000, 10000, null, 20000, 25000] });
    expect(r.changed).toBe(2);
    const last = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityType: "OutletSalesTarget" }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(last.before!)).toEqual({ "dow:1": 10000, "dow:4": 12000 });
    expect(JSON.parse(last.after!)).toEqual({ "dow:1": 11000, "dow:4": null });
  });

  it("a date override wins over its weekday; removing it falls back", async () => {
    await saveSalesTargets(owner(), { outletId: A, overrides: [{ date: "2026-11-23", amount: 40000 }] }); // a Monday
    expect(await targetForDate(prisma, orgId, A, "2026-11-23")).toEqual({ amount: 40000, source: "DATE" });
    expect(await targetForDate(prisma, orgId, A, "2026-11-30")).toEqual({ amount: 11000, source: "WEEKDAY" });
    expect(await targetForDate(prisma, orgId, A, "2026-11-22")).toBeNull(); // Sunday, no target
    await saveSalesTargets(owner(), { outletId: A, overrides: [{ date: "2026-11-23", amount: null }] });
    expect(await targetForDate(prisma, orgId, A, "2026-11-23")).toEqual({ amount: 11000, source: "WEEKDAY" });
  });

  it("validation: positive, 2 decimals, seven weekdays, real dates, no duplicates, no extra fields", async () => {
    const bad = [
      { outletId: A, weekdays: [0, 1, 1, 1, 1, 1, 1] },
      { outletId: A, weekdays: [-5, 1, 1, 1, 1, 1, 1] },
      { outletId: A, weekdays: [1.005, 1, 1, 1, 1, 1, 1] },
      { outletId: A, weekdays: [1, 1, 1] },
      { outletId: A, overrides: [{ date: "2026-02-30", amount: 5 }] },
      { outletId: A, weekdays: [1, 1, 1, 1, 1, 1, 1], extra: true },
    ];
    for (const b of bad) await expect(saveSalesTargets(owner(), b), JSON.stringify(b)).rejects.toBeInstanceOf(ZodError);
    await expect(saveSalesTargets(owner(), { outletId: A, overrides: [{ date: "2026-12-01", amount: 5 }, { date: "2026-12-01", amount: 6 }] })).rejects.toBeInstanceOf(ValidationError);
  });
});

describe("who may see and set targets", () => {
  it("Owner and Admin may; Area manager, Manager and Cashier may not", async () => {
    expect((await getSalesTargets(prisma, ctxAs("ADMIN", null), { outletId: A })).weekdays[1]).toBe(11000);
    expect((await saveSalesTargets(ctxAs("ADMIN", null), { outletId: B, weekdays: [1, 1, 1, 1, 1, 1, 1] })).changed).toBe(7);
    for (const [role, at] of [["AREA_MANAGER", null], ["MANAGER", A], ["CASHIER", A]] as const) {
      await expect(getSalesTargets(prisma, ctxAs(role, at), { outletId: A }), role).rejects.toBeInstanceOf(ForbiddenError);
      await expect(saveSalesTargets(ctxAs(role, at), { outletId: A, weekdays: [1, 1, 1, 1, 1, 1, 1] }), role).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("another organization neither reads nor writes these targets", async () => {
    const foreign = ctxAs("OWNER", null, () => otherOrg, () => [{ id: otherOutlet, active: true }]);
    await expect(getSalesTargets(prisma, foreign, { outletId: A })).rejects.toThrow();
    await expect(saveSalesTargets(foreign, { outletId: A, weekdays: [9, 9, 9, 9, 9, 9, 9] })).rejects.toThrow();
    expect((await getSalesTargets(prisma, owner(), { outletId: A })).weekdays[1]).toBe(11000);
  });
});

describe("the owner view shows today against the target", () => {
  it("SET with progress when a target exists; NONE when none", async () => {
    // Monday 2026-11-30 at A (weekday target 11000): one paid order of 2750 ex-tax -> 25%.
    await prisma.order.create({ data: { organizationId: orgId, outletId: A, status: "PAID", channel: "DINE_IN", source: "POS", subtotal: 2750, total: 2750, createdAt: new Date("2026-11-30T12:00:00+05:30"), items: { create: [{ organizationId: orgId, outletId: A, name: "Dish", lineTotal: 2750, unitPrice: 2750 }] } } });
    const r = await ownerDashboardHeadlines(prisma, owner(), { outletId: A, now: new Date("2026-11-30T09:00:00Z") });
    // Open day, no earlier closed Mondays at A: no expected-by-now figure, and it says why.
    expect(r.target).toEqual({ state: "SET", source: "WEEKDAY", target: 11000, achieved: 2750, pct: 25, displayPct: 25, remaining: 8250, met: false, pace: { state: "INSUFFICIENT_DATA", eligible: 0 } });
    const sunday = await ownerDashboardHeadlines(prisma, owner(), { outletId: A, now: new Date("2026-11-29T09:00:00Z") });
    expect(sunday.target).toEqual({ state: "NONE" });
  });
});

describe("pace from real earlier days, with a planned closure and a date override (business-day aware)", () => {
  const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
  const paid = (outletId: string, at: Date, v: number) => prisma.order.create({ data: { organizationId: orgId, outletId, status: "PAID", channel: "DINE_IN", source: "POS", subtotal: v, total: v, createdAt: at, items: { create: [{ organizationId: orgId, outletId, name: "Dish", lineTotal: v, unitPrice: v }] } } });
  const close = (outletId: string, date: string) => prisma.dayClose.create({ data: { organizationId: orgId, outletId, businessDate: new Date(`${date}T00:00:00.000Z`), revision: 1, status: "CLOSED", snapshot: "{}" } });

  it("expected by now = date target x share sold by this time on usable earlier Wednesdays; closed day -> FINAL", async () => {
    // B, Wednesday 2026-12-16, date target 10000 (wins over B's weekday target of 1).
    await saveSalesTargets(owner(), { outletId: B, overrides: [{ date: "2026-12-16", amount: 10000 }] });
    // Earlier Wednesdays: 12-09 a planned closure (no sales, not closed); 12-02, 11-25, 11-18 closed with 200 by 10:00
    // and 800 at 18:00 -> 20% of the day sold by noon.
    const { addClosures } = await import("@/server/services/operatingCalendar");
    await addClosures(owner(), { outletId: B, from: "2026-12-09", reason: "Staff wedding" });
    for (const d of ["2026-12-02", "2026-11-25", "2026-11-18"]) {
      await paid(B, ist(d, "10:00"), 200);
      await paid(B, ist(d, "18:00"), 800);
      await close(B, d);
    }
    await paid(B, ist("2026-12-16", "11:00"), 2500);
    const noon = await ownerDashboardHeadlines(prisma, owner(), { outletId: B, now: ist("2026-12-16", "12:00") });
    expect(noon.target).toMatchObject({ state: "SET", source: "DATE", target: 10000, achieved: 2500, pace: { state: "OK", expectedByNow: 2000, dayShare: 0.2, sample: 3, ahead: 500 } });
    expect(noon.h1.trailing.excluded).toContainEqual({ date: "2026-12-09", reason: "Planned closure: Staff wedding" });

    await close(B, "2026-12-16");
    const closed = await ownerDashboardHeadlines(prisma, owner(), { outletId: B, now: ist("2026-12-16", "23:00") });
    expect(closed.target).toMatchObject({ state: "SET", achieved: 2500, remaining: 7500, met: false, pace: { state: "FINAL" } });
  });
});
