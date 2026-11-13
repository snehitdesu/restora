/**
 * V6 increment 1: the outlet's business-day calendar in the database (services/businessDay.ts), on SQLite and
 * PostgreSQL (TEST_DATABASE_URL).
 *
 *  - No rules = the pre-V6 behaviour (days at local midnight); existing day closes and reports are unchanged.
 *  - Changes are effective-dated: never in the past, never into a closed day, never a day under 1 h or over 48 h; the
 *    first change pins the past; a pending change is replaced or cancelled, never stacked.
 *  - Only outlet.structure (Owner / Admin) changes the day start or the zone; a Manager cannot.
 *  - Another organization can neither read nor change an outlet's calendar.
 *  - Finance ranges (outletBusinessDay, resolveDateFilters), day close, analytics day buckets and the digest all use
 *    the same calendar; statutory (calendar) mode does not.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { runInTx } from "@/server/services/_workflow";
import {
  outletBusinessDay, outletCalendar, outletDayCalendar, resolveDateFilters, scheduleDayRuleTx,
} from "@/server/services/businessDay";
import { createOutlet, updateOutlet, listOutlets } from "@/server/services/masterData";
import { dailySales } from "@/server/services/analytics";
import { assertDayOpen } from "@/server/services/dayLock";
import { addDays, toBusinessDate } from "@/domain/time";

const RUN = Date.now().toString(36);
let orgId: string, otherOrgId: string, A: string, B: string, C: string;
let sys: AccessContext;
const ist = (date: string, hm: string) => new Date(`${date}T${hm}:00.000+05:30`);
const today = () => toBusinessDate(new Date(), "Asia/Kolkata");

const manager = (outletId: string): AccessContext => ({ userId: `mgr-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: ["MANAGER"], outletRoles: { [outletId]: ["MANAGER"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const owner = (): AccessContext => ({ userId: `own-${RUN}`, organizationId: orgId, outletIds: [A, B, C], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false });
const schedule = (outletId: string, change: { startsAt?: string; timezone?: string }, opts: { effectiveFrom?: string; now?: Date } = {}, ctx: AccessContext = sys) =>
  runInTx(prisma, (tx) => scheduleDayRuleTx(tx, ctx, outletId, change, opts));
const rules = (outletId: string) => prisma.outletDayRule.findMany({ where: { outletId }, orderBy: { effectiveFrom: "asc" }, select: { effectiveFrom: true, startsAt: true, timezone: true } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `BizDay ${RUN}` } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `BizDay other ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `BA${RUN}`, name: "Legacy", timezone: "Asia/Kolkata" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `BB${RUN}`, name: "Scheduling", timezone: "Asia/Kolkata" } })).id;
  sys = systemContext(orgId, [A, B]);
  C = (await createOutlet(systemContext(orgId), { code: `BC${RUN}`, name: "Late night", timezone: "Asia/Kolkata", businessDayStartsAt: "04:00" })).id;
  sys = systemContext(orgId, [A, B, C]);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("no rules: the pre-V6 calendar", () => {
  it("an existing outlet's business day is local midnight to midnight; 01:30 and 03:59 are the same calendar date", async () => {
    const d = await outletBusinessDay(prisma, sys, A, "2026-11-13");
    expect(d.start.toISOString()).toBe(ist("2026-11-13", "00:00").toISOString());
    expect(d.end.toISOString()).toBe(ist("2026-11-14", "00:00").toISOString());
    const cal = await outletDayCalendar(prisma, A);
    for (const hm of ["00:00", "01:30", "03:59", "04:00"]) expect(toBusinessDate(ist("2026-11-13", hm), cal)).toBe("2026-11-13");
    expect(await rules(A)).toEqual([]);
  });

  it("date filters are whole local days, as before", async () => {
    const f = await resolveDateFilters(prisma, sys, { outletId: A, from: "2026-11-13", to: "2026-11-13" });
    expect(f.from).toBe(ist("2026-11-13", "00:00").toISOString());
    expect(f.to).toBe(new Date(ist("2026-11-14", "00:00").getTime() - 1).toISOString());
  });
});

describe("a new outlet created with a 04:00 day", () => {
  it("has one rule from the origin; 01:30 belongs to the day before for finance and for date filters", async () => {
    expect(await rules(C)).toEqual([{ effectiveFrom: "0000-01-01", startsAt: "04:00", timezone: "Asia/Kolkata" }]);
    const d = await outletBusinessDay(prisma, sys, C, ist("2026-11-13", "01:30"));
    expect(d.date).toBe("2026-11-12");
    expect(d.start.toISOString()).toBe(ist("2026-11-12", "04:00").toISOString());
    const f = await resolveDateFilters(prisma, sys, { outletId: C, from: "2026-11-12", to: "2026-11-12" });
    expect(f.from).toBe(ist("2026-11-12", "04:00").toISOString());
    expect(f.to).toBe(new Date(ist("2026-11-13", "04:00").getTime() - 1).toISOString());
  });

  it("statutory (calendar) mode ignores the 04:00 start: a GST period is calendar days", async () => {
    const f = await resolveDateFilters(prisma, sys, { outletId: C, from: "2026-11-01", to: "2026-11-30" }, "calendar");
    expect(f.from).toBe(ist("2026-11-01", "00:00").toISOString());
    expect(f.to).toBe(new Date(ist("2026-12-01", "00:00").getTime() - 1).toISOString());
  });

  it("listOutlets shows the start in force and no scheduled change", async () => {
    const c = (await listOutlets(prisma, sys)).find((o) => o.id === C)!;
    expect(c.businessDayStartsAt).toBe("04:00");
    expect(c.businessDayChange).toBeNull();
  });
});

describe("scheduling a change (effective-dated)", () => {
  const now = ist("2026-11-13", "15:00"); // a fixed "now": business date 13 Nov at a midnight outlet

  it("defaults to tomorrow, pins the past, and leaves every earlier day as it was", async () => {
    const before = await outletBusinessDay(prisma, sys, B, "2026-11-13");
    const got = await schedule(B, { startsAt: "04:00" }, { now });
    expect(got).toEqual({ effectiveFrom: "2026-11-14", startsAt: "04:00", timezone: "Asia/Kolkata" });
    expect(await rules(B)).toEqual([
      { effectiveFrom: "0000-01-01", startsAt: "00:00", timezone: "Asia/Kolkata" },
      { effectiveFrom: "2026-11-14", startsAt: "04:00", timezone: "Asia/Kolkata" },
    ]);
    const after = await outletBusinessDay(prisma, sys, B, "2026-11-13");
    expect(after.start.toISOString()).toBe(before.start.toISOString()); // today started where it did
    expect(after.end.toISOString()).toBe(ist("2026-11-14", "04:00").toISOString()); // and runs to the new boundary
    for (const d of ["2026-01-01", "2026-06-30", "2026-11-12"]) {
      const r = await outletBusinessDay(prisma, sys, B, d);
      expect(r.start.toISOString()).toBe(ist(d, "00:00").toISOString());
      expect(r.end.toISOString()).toBe(ist(addDays(d, 1), "00:00").toISOString());
    }
  });

  it("a second request replaces the pending change (never stacks); a request back to today's start cancels it", async () => {
    await schedule(B, { startsAt: "05:00" }, { now });
    expect((await rules(B)).map((r) => `${r.effectiveFrom} ${r.startsAt}`)).toEqual(["0000-01-01 00:00", "2026-11-14 05:00"]);
    expect(await schedule(B, { startsAt: "00:00" }, { now })).toBeNull();
    expect((await rules(B)).map((r) => `${r.effectiveFrom} ${r.startsAt}`)).toEqual(["0000-01-01 00:00"]);
    expect(await schedule(B, { startsAt: "00:00" }, { now })).toBeNull(); // nothing to do
  });

  it("refuses an effective date today or in the past", async () => {
    await expect(schedule(B, { startsAt: "04:00" }, { now, effectiveFrom: "2026-11-13" })).rejects.toThrow(/future business date/);
    await expect(schedule(B, { startsAt: "04:00" }, { now, effectiveFrom: "2026-10-01" })).rejects.toThrow(/future business date/);
  });

  it("refuses to change a closed day; the default date skips past it", async () => {
    // Today (13 Nov) closed early: a change from 14 Nov would move the end of the closed 13 Nov.
    await prisma.dayClose.create({ data: { organizationId: orgId, outletId: B, businessDate: new Date("2026-11-13T00:00:00.000Z"), revision: 1, status: "CLOSED", snapshot: "{}" } });
    await expect(schedule(B, { startsAt: "04:00" }, { now, effectiveFrom: "2026-11-14" })).rejects.toThrow(/2026-11-13 is closed/);
    const got = await schedule(B, { startsAt: "04:00" }, { now });
    expect(got?.effectiveFrom).toBe("2026-11-15");
    const closed = await outletBusinessDay(prisma, sys, B, "2026-11-13");
    expect(closed.end.toISOString()).toBe(ist("2026-11-14", "00:00").toISOString()); // the closed day is untouched
    await schedule(B, { startsAt: "00:00" }, { now }); // cancel, for the next tests
  });

  it("refuses a change whose new boundary is already past (a zone far to the east)", async () => {
    // At 13 Nov 16:00 IST (10:30 UTC), 14 Nov 00:00 in Kiritimati (UTC+14) is 13 Nov 10:00 UTC: already past. The
    // default search moves to 15 Nov, whose start is in the future. (13 Nov is also closed, from the test above: the
    // past check comes first.)
    const late = ist("2026-11-13", "16:00");
    await expect(schedule(B, { timezone: "Pacific/Kiritimati" }, { now: late, effectiveFrom: "2026-11-14" })).rejects.toThrow(/into the past/);
    const got = await schedule(B, { timezone: "Pacific/Kiritimati" }, { now: late });
    expect(got?.effectiveFrom).toBe("2026-11-15");
    await schedule(B, { timezone: "Asia/Kolkata" }, { now: late }); // cancel
    expect((await rules(B)).map((r) => r.timezone)).toEqual(["Asia/Kolkata"]);
  });

  it("validates its input", async () => {
    await expect(schedule(B, { startsAt: "24:00" }, { now })).rejects.toThrow(/HH:MM/);
    await expect(schedule(B, { timezone: "Mars/Olympus" }, { now })).rejects.toThrow(/timezone/);
  });
});

describe("authorization and tenant isolation", () => {
  it("a Manager cannot change the business-day start or the timezone (outlet.structure); the Owner can", async () => {
    await expect(updateOutlet(manager(A), A, { businessDayStartsAt: "04:00" })).rejects.toThrow(/permission|outlet\.structure|Forbidden/i);
    await expect(updateOutlet(manager(A), A, { timezone: "Asia/Dubai" })).rejects.toThrow(/permission|outlet\.structure|Forbidden/i);
    expect(await rules(A)).toEqual([]);
    const res = await updateOutlet(owner(), A, { businessDayStartsAt: "04:00" });
    expect(res.scheduledDayChange?.startsAt).toBe("04:00");
    expect(res.scheduledDayChange!.effectiveFrom > today()).toBe(true);
    expect(res.businessDayStartsAt).toBe("00:00"); // in force today
    expect(res.businessDayChange?.startsAt).toBe("04:00");
    // The audit trail records it.
    const audit = await prisma.auditLog.findFirst({ where: { organizationId: orgId, entityType: "OutletDayRule", entityId: A }, orderBy: { createdAt: "desc" } });
    expect(audit).not.toBeNull();
    await updateOutlet(owner(), A, { businessDayStartsAt: "00:00" }); // cancel
    expect((await rules(A)).map((r) => r.effectiveFrom)).toEqual(["0000-01-01"]);
  });

  it("a timezone change is shown at once but moves day boundaries only from the effective date", async () => {
    const res = await updateOutlet(owner(), A, { timezone: "Asia/Dubai" });
    expect(res.timezone).toBe("Asia/Dubai");
    const pending = res.scheduledDayChange!;
    expect(pending.timezone).toBe("Asia/Dubai");
    const d = await outletBusinessDay(prisma, sys, A, today());
    expect(d.tz).toBe("Asia/Kolkata"); // today still runs in the zone it started in
    expect(d.start.toISOString()).toBe(ist(today(), "00:00").toISOString());
    const changed = await outletBusinessDay(prisma, sys, A, pending.effectiveFrom);
    expect(changed.tz).toBe("Asia/Dubai");
    await updateOutlet(owner(), A, { timezone: "Asia/Kolkata" }); // back (cancels the pending change)
  });

  it("another organization cannot read or change the calendar (not found, so nothing is revealed)", async () => {
    const other = systemContext(otherOrgId);
    await expect(outletCalendar(prisma, other, C)).rejects.toThrow(/not found/i);
    await expect(outletBusinessDay(prisma, other, C, "2026-11-13")).rejects.toThrow(/not found/i);
    await expect(runInTx(prisma, (tx) => scheduleDayRuleTx(tx, other, C, { startsAt: "06:00" }))).rejects.toThrow(/not found/i);
    expect((await rules(C)).map((r) => r.startsAt)).toEqual(["04:00"]);
  });
});

describe("one day everywhere: day close, analytics", () => {
  it("a day-close lock covers the same 04:00 day: a write at 01:30 is refused as part of the closed day before", async () => {
    await prisma.dayClose.create({ data: { organizationId: orgId, outletId: C, businessDate: new Date("2026-11-10T00:00:00.000Z"), revision: 1, status: "CLOSED", snapshot: "{}" } });
    await expect(assertDayOpen(prisma, sys, C, ist("2026-11-11", "01:30"), "a test write")).rejects.toThrow(/2026-11-10 is closed/);
    await expect(assertDayOpen(prisma, sys, C, ist("2026-11-11", "04:00"), "a test write")).resolves.toBeTruthy();
  });

  it("daily sales put a 01:30 order on the previous business day at a 04:00 outlet, and on its calendar date at a midnight one", async () => {
    const mk = (outletId: string, at: Date) => prisma.order.create({ data: { organizationId: orgId, outletId, status: "PAID", subtotal: 100, total: 100, createdAt: at, paidAt: at } });
    await mk(C, ist("2026-11-08", "01:30"));
    await mk(C, ist("2026-11-08", "04:30"));
    await mk(B, ist("2026-11-08", "01:30"));
    const rows = await dailySales(prisma, sys, { from: ist("2026-11-06", "00:00"), to: ist("2026-11-09", "00:00") } as Parameters<typeof dailySales>[2]);
    const at = (outletId: string, day: string) => rows.find((r) => r.outletId === outletId && r.day === day)?.orders ?? 0;
    expect(at(C, "2026-11-07")).toBe(1);
    expect(at(C, "2026-11-08")).toBe(1);
    expect(at(B, "2026-11-08")).toBe(1);
    expect(at(B, "2026-11-07")).toBe(0);
  });
});
