/**
 * Outlet-aware business days. The single place where order tokens, day close
 * and locks, finance, reconciliation, analytics and reports turn "a day" into
 * UTC instants. Each outlet has ONE business-day calendar (OutletDayRule rows;
 * none = local midnight in Outlet.timezone). See src/domain/time.ts and
 * docs/v6/BUSINESS_DAY_SPECIFICATION.md.
 *
 * Calendar changes (a 04:00 start, a new time zone) are effective-dated and
 * only ever move boundaries that are still in the future and not in a closed
 * day (scheduleDayRuleTx), so no recorded order, payment, token, day close or
 * report changes its business date.
 *
 * Statutory dates are not business days: a tax invoice is dated by the local
 * calendar (resolveDateFilters mode "calendar").
 */
import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { type AccessContext, ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import {
  addDays, businessDayRange, businessDayStart, businessDateKey, CALENDAR_ORIGIN, DAY_START_RE, DEFAULT_DAY_START, isValidTimeZone, midnightCalendar,
  ruleOn, toBusinessDate, utcOffsetMinutes, zoneOn, type DayCalendar, type DayRule, type DayZone,
} from "@/domain/time";
import { writeAudit } from "@/server/audit/log";

type Db = PrismaClient | Prisma.TransactionClient;

// ============================================================
// Calendars
// ============================================================

function calendarFrom(timezone: string, rows: Array<{ effectiveFrom: string; startsAt: string; timezone: string }>): DayCalendar {
  if (!rows.length) return midnightCalendar(timezone);
  const rules: DayRule[] = [...rows].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).map((r) => ({ from: r.effectiveFrom, startsAt: r.startsAt, timeZone: r.timezone }));
  return { rules };
}

/** Calendars of several outlets in two queries (no tenant check: callers pass outlets they already scoped). */
export async function loadDayCalendars(db: Db, outletIds: string[]): Promise<Map<string, DayCalendar>> {
  const ids = [...new Set(outletIds)];
  if (!ids.length) return new Map();
  const [outlets, rows] = await Promise.all([
    db.outlet.findMany({ where: { id: { in: ids } }, select: { id: true, timezone: true } }),
    db.outletDayRule.findMany({ where: { outletId: { in: ids } }, select: { outletId: true, effectiveFrom: true, startsAt: true, timezone: true } }),
  ]);
  return new Map(outlets.map((o) => [o.id, calendarFrom(o.timezone, rows.filter((r) => r.outletId === o.id))]));
}

/** One outlet's calendar, internal (inside a workflow that already owns the outlet, e.g. token issue). */
export async function outletDayCalendar(db: Db, outletId: string): Promise<DayCalendar> {
  const cal = (await loadDayCalendars(db, [outletId])).get(outletId);
  if (!cal) throw new NotFoundError("Outlet not found");
  return cal;
}

/** One outlet's calendar for a caller (tenant-checked). */
export async function outletCalendar(db: Db, ctx: AccessContext, outletId: string): Promise<DayCalendar> {
  const outlet = await db.outlet.findUnique({ where: { id: outletId }, select: { organizationId: true } });
  if (!outlet || outlet.organizationId !== ctx.organizationId) throw new NotFoundError("Outlet not found");
  return outletDayCalendar(db, outletId);
}

/**
 * The day calendar for an organization-wide query: the outlet's calendar when the organization has exactly one active
 * outlet (the usual restaurant, so its org-wide and outlet figures agree), otherwise days at midnight in
 * Organization.timezone (outlets may disagree on when a day starts; documented).
 */
export async function orgDayZone(db: Db, ctx: AccessContext): Promise<DayZone> {
  const outlets = await db.outlet.findMany({ where: { organizationId: ctx.organizationId, active: true }, select: { id: true }, take: 2 });
  if (outlets.length === 1) return outletDayCalendar(db, outlets[0].id);
  return orgTimeZone(db, ctx);
}

/** "YYYY-MM-DD" that is a real calendar date ("2026-02-30" is a 422, not a 500). */
export const businessDateString = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Business date must be YYYY-MM-DD")
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s, "Not a calendar date");
/** Accepts "YYYY-MM-DD" (a calendar date) or an instant (mapped to its local date). */
export const businessDateInput = z.union([
  businessDateString,
  z.date(),
  // An instant as a string; a date-only string that failed the calendar check above must not roll over ("02-30" -> "03-02").
  z.string().refine((s) => !/^\d{4}-\d{2}-\d{2}$/.test(s), "Not a calendar date").pipe(z.coerce.date()),
]);
export type BusinessDateInput = z.infer<typeof businessDateInput>;

export async function outletTimeZone(db: Db, ctx: AccessContext, outletId: string): Promise<string> {
  const outlet = await db.outlet.findUnique({ where: { id: outletId }, select: { organizationId: true, timezone: true } });
  if (!outlet || outlet.organizationId !== ctx.organizationId) throw new NotFoundError("Outlet not found");
  return outlet.timezone;
}

export async function orgTimeZone(db: Db, ctx: AccessContext): Promise<string> {
  const org = await db.organization.findUnique({ where: { id: ctx.organizationId }, select: { timezone: true } });
  return org?.timezone ?? "Asia/Kolkata";
}

/** A business day at an outlet: its date, [start, end) instants, canonical key, the zone governing it and the calendar. */
export async function outletBusinessDay(db: Db, ctx: AccessContext, outletId: string, input: BusinessDateInput) {
  const zone = await outletCalendar(db, ctx, outletId);
  const range = businessDayRange(input, zone);
  return { ...range, key: businessDateKey(range.date, zone), tz: zoneOn(zone, range.date), zone };
}

/** UTC offset (minutes) per outlet at `at`: wall-clock offset, for SQL hour-of-day bucketing (not business days). */
export async function outletOffsets(db: Db, ctx: AccessContext, outletIds: string[], at: Date = new Date()): Promise<Map<string, number>> {
  const outlets = await db.outlet.findMany({ where: { organizationId: ctx.organizationId, id: { in: outletIds } }, select: { id: true, timezone: true } });
  return new Map(outlets.map((o) => [o.id, utcOffsetMinutes(at, o.timezone)]));
}

/**
 * For SQL day bucketing: per outlet, the pieces of [from, to] with one shift each. An instant t of piece p belongs to
 * business date = UTC date of (t + shiftMinutes). shift = zone offset - day start; the offset is taken at the piece's
 * end, so a zone changing offset (DST) inside a piece is bucketed with one offset: the documented approximation SQL
 * bucketing always had. Rule changes (day start, zone) are exact: each starts a new piece.
 */
export type DayShiftPiece = { from: Date; shiftMinutes: number };
export async function outletDayShifts(db: Db, ctx: AccessContext, outletIds: string[], from: Date | undefined, to: Date | undefined): Promise<Map<string, DayShiftPiece[]>> {
  const owned = (await db.outlet.findMany({ where: { organizationId: ctx.organizationId, id: { in: outletIds } }, select: { id: true } })).map((o) => o.id);
  const cals = await loadDayCalendars(db, owned);
  const end = to ?? new Date();
  const out = new Map<string, DayShiftPiece[]>();
  for (const [id, cal] of cals) {
    const pieces: DayShiftPiece[] = [];
    for (let i = 0; i < cal.rules.length; i++) {
      const r = cal.rules[i];
      const pieceFrom = i === 0 ? new Date(0) : businessDayStart(r.from, cal);
      const next = cal.rules[i + 1];
      const pieceEnd = next ? businessDayStart(next.from, cal) : end;
      if (next && pieceEnd.getTime() <= (from?.getTime() ?? 0)) continue; // ends before the range
      if (pieceFrom.getTime() > end.getTime()) break;
      const at = new Date(Math.min(pieceEnd.getTime(), end.getTime()) - 1);
      const [h, m] = r.startsAt.split(":").map(Number);
      pieces.push({ from: pieceFrom, shiftMinutes: utcOffsetMinutes(at, r.timeZone) - (h * 60 + m) });
    }
    out.set(id, pieces);
  }
  return out;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Normalize report/finance filters: date-only `from`/`to` strings mean whole days, from = start of that day, to = end
 * of that day (inclusive). Full timestamps pass through unchanged.
 *  - mode "business" (default): business days of the outlet's calendar (or orgDayZone when no outlet is given);
 *  - mode "calendar": local calendar days in the outlet's (or organization's) time zone. For statutory periods: a tax
 *    invoice is dated by the calendar, so a GST period never follows the operational 04:00 day.
 */
export async function resolveDateFilters<T extends { outletId?: unknown; from?: unknown; to?: unknown }>(db: Db, ctx: AccessContext, input: T, mode: "business" | "calendar" = "business"): Promise<T> {
  const needs = (v: unknown) => typeof v === "string" && DATE_ONLY.test(v);
  if (!needs(input.from) && !needs(input.to)) return input;
  const outletId = typeof input.outletId === "string" && input.outletId ? input.outletId : null;
  const zone: DayZone = mode === "calendar"
    ? (outletId ? await outletTimeZone(db, ctx, outletId) : await orgTimeZone(db, ctx))
    : (outletId ? await outletCalendar(db, ctx, outletId) : await orgDayZone(db, ctx));
  const out: Record<string, unknown> = { ...input };
  if (needs(input.from)) out.from = businessDayRange(input.from as string, zone).start.toISOString();
  if (needs(input.to)) out.to = new Date(businessDayRange(input.to as string, zone).end.getTime() - 1).toISOString();
  return out as T;
}

// ============================================================
// Changing the calendar (effective-dated; never rewrites the past)
// ============================================================

export type DayRuleChange = { startsAt?: string; timezone?: string };
export type ScheduledDayRule = { effectiveFrom: string; startsAt: string; timezone: string };

const HOUR = 3_600_000;
/** How many days ahead the default effective date may be searched (a run of closed future days is unusual). */
const SEARCH_DAYS = 14;

/** Why `effectiveFrom` cannot take the change (calendar `next` = with the change), or null when it can. */
async function whyNot(db: Db, ctx: AccessContext, outletId: string, next: DayCalendar, effectiveFrom: string, now: Date): Promise<string | null> {
  const start = businessDayStart(effectiveFrom, next);
  // The new boundary must be in the future: everything already recorded keeps its business date.
  if (start.getTime() <= now.getTime()) return `the change would move the start of ${effectiveFrom} into the past`;
  // Every affected day keeps a sane length (no empty or overlapping days): the day before, the first new day, and the
  // day before the next existing rule (where the old rule takes over again).
  const later = next.rules.find((r) => r.from > effectiveFrom);
  for (const d of [addDays(effectiveFrom, -1), effectiveFrom, ...(later ? [addDays(later.from, -1)] : [])]) {
    const len = businessDayStart(addDays(d, 1), next).getTime() - businessDayStart(d, next).getTime();
    if (len < HOUR || len > 48 * HOUR) return `business day ${d} would last ${Math.round(len / HOUR)} hours`;
  }
  // A closed day is never changed: the day before effectiveFrom ends at the new boundary.
  const closed = await db.dayClose.findMany({
    where: { organizationId: ctx.organizationId, outletId, businessDate: { gte: new Date(`${addDays(effectiveFrom, -1)}T00:00:00.000Z`) } },
    orderBy: [{ businessDate: "asc" }, { revision: "desc" }],
    select: { businessDate: true, status: true },
  });
  const latest = new Map<string, string>();
  for (const c of closed) { const k = c.businessDate.toISOString().slice(0, 10); if (!latest.has(k)) latest.set(k, c.status); }
  const closedDay = [...latest].find(([, s]) => s === "CLOSED");
  if (closedDay) return `business day ${closedDay[0]} is closed`;
  return null;
}

/**
 * Change the outlet's business-day calendar (callers authorize: outlet.structure). `change` gives the new day start
 * and / or zone; what it leaves out stays as currently set (including a change already scheduled). The change takes
 * effect from `effectiveFrom` (default: the earliest valid business date, normally tomorrow). Refused when it would
 * move a boundary that is already past, touch a closed day, or make a day shorter than 1 h or longer than 48 h.
 *
 * At most one change is pending: a new request replaces a scheduled, not yet effective one, and a request back to
 * what is in force today cancels it. A pending rule has never governed any instant, so replacing it changes nothing
 * recorded. The first change of an outlet pins its past: a rule from the origin with the calendar it had until then
 * (midnight in its current zone), so later zone changes never reinterpret history.
 *
 * Returns the scheduled rule, or null when nothing is scheduled (no change, or a pending change was cancelled).
 */
export async function scheduleDayRuleTx(tx: Prisma.TransactionClient, ctx: AccessContext, outletId: string, change: DayRuleChange, opts: { effectiveFrom?: string; reason?: string; now?: Date } = {}): Promise<ScheduledDayRule | null> {
  if (change.startsAt !== undefined && !DAY_START_RE.test(change.startsAt)) throw new ValidationError("Business day start must be HH:MM (00:00–23:59)");
  if (change.timezone !== undefined && !isValidTimeZone(change.timezone)) throw new ValidationError("Unknown IANA timezone");
  if (opts.effectiveFrom !== undefined && !DATE_ONLY.test(opts.effectiveFrom)) throw new ValidationError("Effective date must be YYYY-MM-DD");
  const outlet = await tx.outlet.findUnique({ where: { id: outletId }, select: { organizationId: true, timezone: true } });
  if (!outlet || outlet.organizationId !== ctx.organizationId) throw new NotFoundError("Outlet not found");
  const rows = await tx.outletDayRule.findMany({ where: { outletId }, select: { effectiveFrom: true, startsAt: true, timezone: true } });
  const now = opts.now ?? new Date();
  const today = toBusinessDate(now, calendarFrom(outlet.timezone, rows));
  // In force = rules up to today. Pending = scheduled after today (never yet used for any instant).
  const pending = rows.filter((r) => r.effectiveFrom > today).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  const base = calendarFrom(outlet.timezone, rows.filter((r) => r.effectiveFrom <= today));
  const current = ruleOn(base, today);
  const latest = pending.length ? { startsAt: pending[pending.length - 1].startsAt, timeZone: pending[pending.length - 1].timezone } : current;
  const want = { startsAt: change.startsAt ?? latest.startsAt, timeZone: change.timezone ?? latest.timeZone };
  const before = { startsAt: current.startsAt, timezone: current.timeZone, pending: pending.map((p) => ({ effectiveFrom: p.effectiveFrom, startsAt: p.startsAt, timezone: p.timezone })) };

  const dropPending = async () => {
    if (pending.length) await tx.outletDayRule.deleteMany({ where: { outletId, effectiveFrom: { gt: today } } });
  };
  if (want.startsAt === current.startsAt && want.timeZone === current.timeZone) {
    if (pending.length) {
      await dropPending();
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "OutletDayRule", entityId: outletId, outletId, before, after: { startsAt: current.startsAt, timezone: current.timeZone, cancelledPending: true } });
    }
    return null;
  }

  const candidate = (from: string): DayCalendar => ({ rules: [...base.rules, { from, ...want }] });
  let effectiveFrom: string;
  if (opts.effectiveFrom !== undefined) {
    if (opts.effectiveFrom <= today) throw new ValidationError(`A business-day change takes effect from a future business date (after ${today})`);
    const why = await whyNot(tx, ctx, outletId, candidate(opts.effectiveFrom), opts.effectiveFrom, now);
    if (why) throw new ConflictError(`The business-day change cannot start on ${opts.effectiveFrom}: ${why}`);
    effectiveFrom = opts.effectiveFrom;
  } else {
    let found: string | null = null;
    let last = "";
    for (let d = addDays(today, 1), i = 0; i < SEARCH_DAYS; d = addDays(d, 1), i++) {
      const why = await whyNot(tx, ctx, outletId, candidate(d), d, now);
      if (!why) { found = d; break; }
      last = why;
    }
    if (!found) throw new ConflictError(`No business date in the next ${SEARCH_DAYS} days can take the change (${last}). Reopen closed days or choose a date.`);
    effectiveFrom = found;
  }

  await dropPending();
  if (!rows.length) {
    // Pin the past (midnight in the zone the outlet has had until now) before the first change.
    await tx.outletDayRule.create({ data: { organizationId: outlet.organizationId, outletId, effectiveFrom: CALENDAR_ORIGIN, startsAt: DEFAULT_DAY_START, timezone: outlet.timezone, reason: "Calendar before the first change", createdById: ctx.userId } });
  }
  await tx.outletDayRule.create({ data: { organizationId: outlet.organizationId, outletId, effectiveFrom, startsAt: want.startsAt, timezone: want.timeZone, reason: opts.reason ?? null, createdById: ctx.userId } });
  const after = { effectiveFrom, startsAt: want.startsAt, timezone: want.timeZone };
  await writeAudit(tx, ctx, { action: "UPDATE", entityType: "OutletDayRule", entityId: outletId, outletId, before, after: { ...after, reason: opts.reason ?? null } });
  return after;
}

/** What a settings screen shows: the start in force today and a scheduled change, if any. */
export function calendarSummary(cal: DayCalendar, now: Date = new Date()): { businessDayStartsAt: string; businessDayChange: ScheduledDayRule | null } {
  const today = toBusinessDate(now, cal);
  const pending = cal.rules.find((r) => r.from > today);
  return { businessDayStartsAt: ruleOn(cal, today).startsAt, businessDayChange: pending ? { effectiveFrom: pending.from, startsAt: pending.startsAt, timezone: pending.timeZone } : null };
}
