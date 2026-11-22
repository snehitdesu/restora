/**
 * Owner Dashboard Slices 1B / 1C at the business-day boundary: an outlet whose business day starts at 04:00 (IST)
 * files a 01:30 sale under the previous date. Closures, "today", targets and their date overrides must follow the
 * business date, not the calendar date.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { contextFromMemberships } from "@/server/auth/context";
import { ConflictError } from "@/server/db/scope";
import { addClosures } from "@/server/services/operatingCalendar";
import { saveSalesTargets } from "@/server/services/salesTargets";
import { ownerDashboardHeadlines } from "@/server/services/ownerDashboard";

const RUN = Date.now().toString(36);
let orgId: string, N: string;
const ist = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);
const owner = () => contextFromMemberships({ id: "u-owner", organizationId: orgId, isSuperAdmin: false }, [{ role: "OWNER", outletId: null }], [{ id: N, active: true }]);

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Night ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  N = (await prisma.outlet.create({ data: { organizationId: orgId, code: `NB${RUN}`, name: "Night bar", timezone: "Asia/Kolkata" } })).id;
  await prisma.outletDayRule.create({ data: { organizationId: orgId, outletId: N, effectiveFrom: "0000-01-01", startsAt: "04:00", timezone: "Asia/Kolkata" } });
  // 01:30 on 6 January is still the business day of 5 January.
  await prisma.order.create({ data: { organizationId: orgId, outletId: N, status: "PAID", channel: "DINE_IN", source: "POS", subtotal: 900, total: 900, createdAt: ist("2027-01-06", "01:30"), items: { create: [{ organizationId: orgId, outletId: N, name: "Late plate", lineTotal: 900, unitPrice: 900 }] } } });
});
afterAll(async () => { await prisma.$disconnect(); });

describe("business-day boundary (day starts 04:00)", () => {
  it("a 01:30 sale belongs to the previous date: that date cannot be a planned closure, the calendar date can", async () => {
    await expect(addClosures(owner(), { outletId: N, from: "2027-01-05", reason: "Pongal" })).rejects.toThrow(/sold on 2027-01-05/);
    await expect(addClosures(owner(), { outletId: N, from: "2027-01-05", reason: "Pongal" })).rejects.toBeInstanceOf(ConflictError);
    const r = await addClosures(owner(), { outletId: N, from: "2027-01-06", reason: "Pongal" });
    expect(r.added.map((x) => x.date)).toEqual(["2027-01-06"]);
  });

  it("at 02:00 on the 7th it is still the business day of the 6th: today's planned closure is the 6th's", async () => {
    const r = await ownerDashboardHeadlines(prisma, owner(), { outletId: N, now: ist("2027-01-07", "02:00") });
    expect(r.businessDate).toBe("2027-01-06");
    expect(r.h1.todayClosure).toBe("Pongal");
    const after = await ownerDashboardHeadlines(prisma, owner(), { outletId: N, now: ist("2027-01-07", "05:00") });
    expect(after.businessDate).toBe("2027-01-07");
    expect(after.h1.todayClosure).toBeNull();
  });

  it("targets follow the business date: at 02:00 on the 13th the 12th's override applies, at 05:00 the 13th's", async () => {
    // Weekday targets for every day are 1000; date overrides: 12th (Tuesday) 5000, 13th (Wednesday) 7000.
    await saveSalesTargets(owner(), { outletId: N, weekdays: [1000, 1000, 1000, 1000, 1000, 1000, 1000], overrides: [{ date: "2027-01-12", amount: 5000 }, { date: "2027-01-13", amount: 7000 }] });
    const late = await ownerDashboardHeadlines(prisma, owner(), { outletId: N, now: ist("2027-01-13", "02:00") });
    expect(late.businessDate).toBe("2027-01-12");
    expect(late.target).toMatchObject({ state: "SET", source: "DATE", target: 5000 });
    const morning = await ownerDashboardHeadlines(prisma, owner(), { outletId: N, now: ist("2027-01-13", "05:00") });
    expect(morning.target).toMatchObject({ state: "SET", source: "DATE", target: 7000 });
    // The 14th (Thursday) has no override: the weekday default applies.
    const thursday = await ownerDashboardHeadlines(prisma, owner(), { outletId: N, now: ist("2027-01-14", "12:00") });
    expect(thursday.target).toMatchObject({ state: "SET", source: "WEEKDAY", target: 1000 });
  });
});
