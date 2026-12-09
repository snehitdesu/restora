/**
 * Closing the day (owner decision 2026-11-28): the reminder after closing time, and the automatic close of the previous
 * business day only when nothing blocks it (no unsettled order, no open drawer, the money counted per method entered,
 * the revenue per channel declared). Never closes a day with an open order or with no count; says why once a day.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { runDayCloseJobs, inReminderWindow } from "@/server/services/dayCloseJobs";
import { declareSales } from "@/server/services/moneyDesk";
import { saveDailyReconciliation } from "@/server/services/finance";
import { addDays, businessDayRange } from "@/domain/time";

const RUN = Date.now().toString(36);
const TZ = "Asia/Kolkata";
let orgId: string, outletId: string, otherOutletId: string;
let sys: ReturnType<typeof systemContext>;

const NOW = new Date();
const today = () => businessDayRange(NOW, TZ).date;
const yesterday = () => addDays(today(), -1);
const yesterdayNoon = () => new Date(businessDayRange(yesterday(), TZ).start.getTime() + 12 * 3_600_000);

async function dayOrder(outlet: string, status: string, at: Date) {
  await prisma.order.create({ data: { organizationId: orgId, outletId: outlet, channel: "DINE_IN", status, createdAt: at } });
}
async function countAndDeclare(outlet: string, date: string) {
  const ctx = systemContext(orgId, [outlet]);
  await saveDailyReconciliation(ctx, { outletId: outlet, businessDate: date, actuals: [{ method: "CASH", actual: 0 }] });
  await declareSales(ctx, { outletId: outlet, businessDate: date, declared: [{ channel: "DINE_IN", amount: 0 }] });
}
const closeStatus = async (outlet: string, date: string) => (await prisma.dayClose.findFirst({ where: { organizationId: orgId, outletId: outlet }, orderBy: { revision: "desc" } }))?.status ?? null;
const notes = (title: string) => prisma.notification.count({ where: { organizationId: orgId, type: "DAY_CLOSE", title: { contains: title } } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `DayClose Org ${RUN}`, timezone: TZ } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DC${RUN}`.slice(0, 12), name: "Close A", timezone: TZ } })).id;
  otherOutletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DD${RUN}`.slice(0, 12), name: "Close B", timezone: TZ } })).id;
  sys = systemContext(orgId, [outletId, otherOutletId]);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("reminder window", () => {
  it("opens 15 minutes after a same-day closing time and lasts three hours", () => {
    expect(inReminderWindow("10:00", "22:00", 22 * 60 + 14)).toBe(false);
    expect(inReminderWindow("10:00", "22:00", 22 * 60 + 15)).toBe(true);
    expect(inReminderWindow("10:00", "22:00", 23 * 60 + 30)).toBe(true);
    // three hours long: closing at 12:00 means 12:15 to 15:15
    expect(inReminderWindow("09:00", "12:00", 15 * 60 + 14)).toBe(true);
    expect(inReminderWindow("09:00", "12:00", 15 * 60 + 15)).toBe(false);
  });
  it("no timed reminder for overnight, 24-hour or no hours", () => {
    expect(inReminderWindow("18:00", "02:00", 3 * 60)).toBe(false);
    expect(inReminderWindow("00:00", "00:00", 12 * 60)).toBe(false);
    expect(inReminderWindow(null, null, 12 * 60)).toBe(false);
  });
});

describe("automatic close of the previous day", () => {
  it("closes yesterday when it had orders, all settled, the money counted and the revenue declared", async () => {
    await dayOrder(outletId, "PAID", yesterdayNoon());
    await countAndDeclare(outletId, yesterday());
    const r = await runDayCloseJobs(prisma, NOW);
    expect(r.autoClosed).toBeGreaterThanOrEqual(1);
    expect(await closeStatus(outletId, yesterday())).toBe("CLOSED");
    const close = await prisma.dayClose.findFirstOrThrow({ where: { organizationId: orgId, outletId } });
    expect(close.notes).toMatch(/Closed automatically/);
  });

  it("never closes a day that still has an open order or no money count, and says why once", async () => {
    await dayOrder(otherOutletId, "OPEN", yesterdayNoon()); // an unsettled order, and nothing counted
    const first = await runDayCloseJobs(prisma, NOW);
    expect(first.reminded).toBeGreaterThanOrEqual(1);
    const closed = await prisma.dayClose.findFirst({ where: { organizationId: orgId, outletId: otherOutletId } });
    expect(closed).toBeNull();
    const n = await notes(`Business day ${yesterday()} is not closed`);
    expect(n).toBeGreaterThanOrEqual(1);
    await runDayCloseJobs(prisma, NOW); // the same message is not repeated within the day
    expect(await notes(`Business day ${yesterday()} is not closed`)).toBe(n);
  });

  it("leaves a day with no orders alone, and running it again changes nothing", async () => {
    const empty = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DE${RUN}`.slice(0, 12), name: "Close Empty", timezone: TZ } })).id;
    await runDayCloseJobs(prisma, NOW);
    expect(await prisma.dayClose.count({ where: { organizationId: orgId, outletId: empty } })).toBe(0);
    const before = await prisma.dayClose.count({ where: { organizationId: orgId } });
    await runDayCloseJobs(prisma, NOW);
    expect(await prisma.dayClose.count({ where: { organizationId: orgId } })).toBe(before);
  });
});
