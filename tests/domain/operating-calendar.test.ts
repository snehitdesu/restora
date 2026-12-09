/**
 * Owner Dashboard Slice 1B: operating calendar (services/operatingCalendar.ts) and its use by the owner view
 * (services/ownerDashboard.ts). Approved engineering proposal, 2026-11-22.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { contextFromMemberships } from "@/server/auth/context";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { addClosures, listClosures, removeClosure, MAX_CLOSURE_RANGE_DAYS } from "@/server/services/operatingCalendar";
import { ownerDashboardHeadlines } from "@/server/services/ownerDashboard";

const RUN = Date.now().toString(36);
let orgId: string, A: string, B: string, otherOrg: string, otherOutlet: string;
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

const ctxAs = (role: string, outletId: string | null, org = () => orgId, outlets = () => [{ id: A, active: true }, { id: B, active: true }]) =>
  contextFromMemberships({ id: `u-${role}`, organizationId: org(), isSuperAdmin: false }, [{ role, outletId }], outlets());
const owner = () => ctxAs("OWNER", null);

async function paidOrder(outletId: string, at: Date, subtotal: number) {
  await prisma.order.create({ data: { organizationId: orgId, outletId, status: "PAID", channel: "DINE_IN", source: "POS", subtotal, total: subtotal, createdAt: at, items: { create: [{ organizationId: orgId, outletId, name: "Dish", lineTotal: subtotal, unitPrice: subtotal }] } } });
}
const close = (outletId: string, date: string) => prisma.dayClose.create({ data: { organizationId: orgId, outletId, businessDate: new Date(`${date}T00:00:00.000Z`), revision: 1, status: "CLOSED", snapshot: "{}" } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Cal ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `CA${RUN}`, name: "A", timezone: "Asia/Kolkata" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `CB${RUN}`, name: "B", timezone: "Asia/Kolkata" } })).id;
  otherOrg = (await prisma.organization.create({ data: { name: `Cal other ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  otherOutlet = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `CX${RUN}`, name: "X", timezone: "Asia/Kolkata" } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("planned closures: adding, listing, removing", () => {
  it("adds a range with its reason, audited; adding it again changes nothing (safe to retry)", async () => {
    const r = await addClosures(owner(), { outletId: A, from: "2026-12-24", to: "2026-12-26", reason: "Christmas" });
    expect(r.added.map((x) => x.date)).toEqual(["2026-12-24", "2026-12-25", "2026-12-26"]);
    expect(r.alreadyClosed).toEqual([]);
    const again = await addClosures(owner(), { outletId: A, from: "2026-12-25", to: "2026-12-27", reason: "Christmas" });
    expect(again.added.map((x) => x.date)).toEqual(["2026-12-27"]);
    expect(again.alreadyClosed).toEqual(["2026-12-25", "2026-12-26"]);
    expect(await prisma.outletClosure.count({ where: { outletId: A } })).toBe(4);
    const audits = await prisma.auditLog.findMany({ where: { organizationId: orgId, entityType: "OutletClosure", action: "CREATE" }, orderBy: { createdAt: "asc" } });
    expect(JSON.parse(audits[0].after!)).toEqual({ dates: ["2026-12-24", "2026-12-25", "2026-12-26"], reason: "Christmas" });
    expect(JSON.parse(audits[1].after!)).toEqual({ dates: ["2026-12-27"], reason: "Christmas" });
  });

  it("lists by date range, for the outlet only", async () => {
    const all = await listClosures(prisma, owner(), { outletId: A });
    expect(all.map((x) => [x.date, x.reason])).toContainEqual(["2026-12-25", "Christmas"]);
    expect((await listClosures(prisma, owner(), { outletId: A, from: "2026-12-26", to: "2026-12-26" })).map((x) => x.date)).toEqual(["2026-12-26"]);
    expect(await listClosures(prisma, owner(), { outletId: B })).toEqual([]);
  });

  it("refuses a day the outlet traded, naming it, and adds nothing", async () => {
    await paidOrder(B, ist("2026-11-10", "13:00"), 100);
    await expect(addClosures(owner(), { outletId: B, from: "2026-11-09", to: "2026-11-11", reason: "Renovation" })).rejects.toThrow(/sold on 2026-11-10/);
    await expect(addClosures(owner(), { outletId: B, from: "2026-11-10", reason: "Renovation" })).rejects.toBeInstanceOf(ConflictError);
    expect(await prisma.outletClosure.count({ where: { outletId: B } })).toBe(0);
  });

  it("validates dates, order, range length and the reason", async () => {
    await expect(addClosures(owner(), { outletId: A, from: "2026-02-30", reason: "Bad" })).rejects.toBeInstanceOf(ZodError);
    await expect(addClosures(owner(), { outletId: A, from: "25/12/2026", reason: "Bad" })).rejects.toBeInstanceOf(ZodError);
    await expect(addClosures(owner(), { outletId: A, from: "2027-01-10", to: "2027-01-05", reason: "Back to front" })).rejects.toBeInstanceOf(ValidationError);
    await expect(addClosures(owner(), { outletId: A, from: "2027-01-01", to: "2027-04-01", reason: "Too long" })).rejects.toThrow(new RegExp(`at most ${MAX_CLOSURE_RANGE_DAYS} days`));
    await expect(addClosures(owner(), { outletId: A, from: "2027-01-01", reason: " " })).rejects.toBeInstanceOf(ZodError);
    await expect(addClosures(owner(), { outletId: A, from: "2027-01-01", reason: "x", extra: 1 } as never)).rejects.toBeInstanceOf(ZodError);
  });

  it("removes one closure, audited with what was removed", async () => {
    const [row] = await listClosures(prisma, owner(), { outletId: A, from: "2026-12-27", to: "2026-12-27" });
    expect(await removeClosure(owner(), row.id)).toEqual({ removed: "2026-12-27" });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityType: "OutletClosure", action: "VOID" } });
    expect(JSON.parse(audit.before!)).toEqual({ date: "2026-12-27", reason: "Christmas" });
    await expect(removeClosure(owner(), row.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("planned closures: who may do what", () => {
  it("the outlet's Manager adds and removes at their outlet only; a cashier may not; Admin may", async () => {
    const manager = ctxAs("MANAGER", A);
    const r = await addClosures(manager, { outletId: A, from: "2027-02-01", reason: "Staff training" });
    expect(r.added).toHaveLength(1);
    await expect(addClosures(manager, { outletId: B, from: "2027-02-01", reason: "Not mine" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(addClosures(ctxAs("CASHIER", A), { outletId: A, from: "2027-02-02", reason: "No" })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listClosures(prisma, ctxAs("CASHIER", A), { outletId: A })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(removeClosure(ctxAs("CASHIER", A), r.added[0].id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await addClosures(ctxAs("ADMIN", null), { outletId: B, from: "2027-02-03", reason: "Inspection" })).added).toHaveLength(1);
  });

  it("another organization neither sees nor touches these closures", async () => {
    const foreign = ctxAs("OWNER", null, () => otherOrg, () => [{ id: otherOutlet, active: true }]);
    await expect(listClosures(prisma, foreign, { outletId: A })).rejects.toThrow();
    await expect(addClosures(foreign, { outletId: A, from: "2027-03-01", reason: "Not theirs" })).rejects.toThrow();
    const [row] = await listClosures(prisma, owner(), { outletId: A, from: "2026-12-24", to: "2026-12-24" });
    await expect(removeClosure(foreign, row.id)).rejects.toBeInstanceOf(NotFoundError);
    expect(await prisma.outletClosure.count({ where: { id: row.id } })).toBe(1);
  });
});

describe("the owner view uses the calendar", () => {
  it("last week's planned closure: the comparison names it, and it leaves the 4-week average with its reason", async () => {
    // Today (Wednesday 2026-04-15) at B: 300. Same weekday: 04-08 planned closure (Diwali), 04-01 / 03-25 / 03-18 closed
    // with 200, 300, 400 -> average 300 over 3 days.
    const NOW = new Date("2026-04-15T08:00:00Z");
    await paidOrder(B, ist("2026-04-15", "10:00"), 300);
    for (const [d, v] of [["2026-04-01", 200], ["2026-03-25", 300], ["2026-03-18", 400]] as const) {
      await paidOrder(B, ist(d, "10:00"), v);
      await close(B, d);
    }
    await addClosures(owner(), { outletId: B, from: "2026-04-08", reason: "Diwali" });
    const r = await ownerDashboardHeadlines(prisma, owner(), { outletId: B, now: NOW });
    expect(r.h1.comparison).toEqual({ state: "PLANNED_CLOSURE", reason: "Diwali", date: "2026-04-08" });
    expect(r.h1.trailing).toMatchObject({ state: "OK", average: 300, sample: 3, excluded: [{ date: "2026-04-08", reason: "Planned closure: Diwali" }] });
    expect(r.h1.todayClosure).toBeNull();
  });

  it("today as a planned closure is stated", async () => {
    await addClosures(owner(), { outletId: A, from: "2026-05-01", reason: "May Day" });
    const r = await ownerDashboardHeadlines(prisma, owner(), { outletId: A, now: new Date("2026-05-01T06:00:00Z") });
    expect(r.h1.todayClosure).toBe("May Day");
  });
});
