/**
 * Closing the day (owner decision 2026-11-28, decision 4): manual close, with a reminder; an automatic close the next
 * morning ONLY when nothing blocks it.
 *
 *  1. Reminder: 15 minutes after the outlet's closing time (same-day hours only), if today's business day has orders and
 *     is not closed, staff with the outlet's notifications get "Time to close the day". Once a day.
 *  2. Automatic close: once a new business day has started, the PREVIOUS day is closed by the system if it had orders,
 *     is not closed, and the normal close accepts it. The normal close (moneyDesk.closeDay) refuses while any order is
 *     unsettled, a cash drawer is open, the money counted per method has not been entered, or the revenue per channel has
 *     not been declared, so this never closes a day with open orders or no cash count. If it is refused, staff get one
 *     notification a day saying why, and nothing is changed.
 *
 * Runs on every worker tick; safe to run twice (the close is compare-and-set on its revision, the notifications dedupe).
 */
import type { PrismaClient } from "@prisma/client";
import { systemContext } from "@/server/auth/context";
import { ConflictError, ValidationError, type AccessContext } from "@/server/db/scope";
import { latestDayClose } from "@/server/services/dayLock";
import { outletDayCalendar } from "@/server/services/businessDay";
import { closeDay } from "@/server/services/moneyDesk";
import { createNotificationTx } from "@/server/services/notifications";
import { runInTx } from "@/server/services/_workflow";
import { addDays, businessDayRange } from "@/domain/time";
import { localMinutes, minutesOf } from "@/domain/openingHours";
import { log } from "@/server/observability/log";

const DAY_MIN = 24 * 60;
export const REMINDER_AFTER_CLOSING_MIN = 15;
export const REMINDER_WINDOW_MIN = 180;
const OUTLET_LIMIT = 1000;

export type DayCloseJobResult = { checked: number; autoClosed: number; reminded: number };

/** True when `localMin` (minutes since local midnight) is inside the reminder window after a same-day closing time. */
export function inReminderWindow(openTime: string | null, closeTime: string | null, localMin: number): boolean {
  const open = minutesOf(openTime), close = minutesOf(closeTime);
  if (open === null || close === null || close <= open) return false; // overnight or 24-hour outlets: no timed reminder
  return localMin >= close + REMINDER_AFTER_CLOSING_MIN && localMin < Math.min(DAY_MIN, close + REMINDER_AFTER_CLOSING_MIN + REMINDER_WINDOW_MIN);
}

async function notify(db: PrismaClient, ctx: AccessContext, outletId: string, title: string, body: string) {
  await runInTx(db, (tx) => createNotificationTx(tx, ctx, { outletId, type: "DAY_CLOSE", title, body, dedupeWindowMinutes: 12 * 60 }));
}

export async function runDayCloseJobs(db: PrismaClient, now: Date = new Date()): Promise<DayCloseJobResult> {
  const result: DayCloseJobResult = { checked: 0, autoClosed: 0, reminded: 0 };
  // tenant-scope: a system job that works across organizations by design; every step below uses that outlet's own organization
  const outlets = await db.outlet.findMany({ where: { active: true }, select: { id: true, organizationId: true, timezone: true, openTime: true, closeTime: true }, take: OUTLET_LIMIT });
  for (const o of outlets) {
    try {
      result.checked++;
      const ctx = systemContext(o.organizationId, [o.id]);
      const today = businessDayRange(now, await outletDayCalendar(db, o.id));
      const hadOrders = (from: Date, to: Date) => db.order.count({ where: { organizationId: o.organizationId, outletId: o.id, createdAt: { gte: from, lt: to } } });

      // 2. the previous business day
      const prevDate = addDays(today.date, -1);
      const prev = await latestDayClose(db, ctx, o.id, prevDate);
      if (prev.close?.status !== "CLOSED" && (await hadOrders(prev.day.start, prev.day.end)) > 0) {
        try {
          await closeDay(ctx, { outletId: o.id, businessDate: prevDate, notes: "Closed automatically: nothing was blocking it" }, db);
          result.autoClosed++;
        } catch (e) {
          if (e instanceof ConflictError) continue; // closed by someone at the same moment
          if (!(e instanceof ValidationError)) throw e;
          await notify(db, ctx, o.id, `Business day ${prevDate} is not closed`, e.message);
          result.reminded++;
        }
      }

      // 1. today's reminder, after closing time
      if (inReminderWindow(o.openTime, o.closeTime, localMinutes(now, o.timezone))) {
        const cur = await latestDayClose(db, ctx, o.id, today.date);
        if (cur.close?.status !== "CLOSED" && (await hadOrders(today.start, today.end)) > 0) {
          await notify(db, ctx, o.id, "Time to close the day", "The outlet is past its closing time. Count the cash and close the day from the Money desk.");
          result.reminded++;
        }
      }
    } catch (e) {
      // One outlet's problem must not stop the others; the caller logs the job as a whole.
      log.error("day close job failed for an outlet", { event: "day_close_job_failed", outletId: o.id, error: e });
    }
  }
  return result;
}
