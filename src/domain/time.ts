/**
 * Business-day / timezone utilities (pure; uses the platform's IANA tz data via
 * Intl — no dependency). Every outlet has an IANA `timezone` (Outlet.timezone)
 * and a business-day calendar (OutletDayRule rows, services/businessDay.ts):
 * effective-dated rules saying when a day starts. With no rules a business date
 * is the local calendar date (days start at midnight), as before V6.
 *
 * Conventions:
 *  - Timestamps are always stored as UTC instants and are never rewritten.
 *  - A business date is represented as "YYYY-MM-DD".
 *  - `businessDayRange(date, zone)` = [start, end) UTC instants of that business
 *    day (correct across DST: start/end are resolved independently). `zone` is a
 *    plain IANA zone (midnight days) or a DayCalendar.
 *  - Statutory dates (a tax invoice's date) are calendar dates: `localDate`.
 *  - `businessDateKey(date)` = UTC midnight of the calendar date: the canonical
 *    DateTime stored in date-keyed rows (e.g. Reconciliation.businessDate).
 */

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const fmtCache = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    fmtCache.set(tz, f);
  }
  return f;
}

/** Throws RangeError for an unknown IANA zone. */
export function assertTimeZone(tz: string): string {
  formatter(tz);
  return tz;
}

export function isValidTimeZone(tz: string): boolean {
  try {
    assertTimeZone(tz);
    return true;
  } catch {
    return false;
  }
}

function parts(instant: Date, tz: string) {
  const p = Object.fromEntries(formatter(tz).formatToParts(instant).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute, s: +p.second };
}

/** Offset of `tz` from UTC at `instant`, in minutes (e.g. Asia/Kolkata = +330). */
export function utcOffsetMinutes(instant: Date, tz: string): number {
  const p = parts(instant, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - Math.floor(instant.getTime() / 1000) * 1000) / 60000);
}

/** Hour of the day (0-23) at `instant` in `tz`. */
export function localHour(instant: Date, tz: string): number {
  return parts(instant, tz).h % 24;
}

/** Calendar date ("YYYY-MM-DD") of `instant` in `tz`. */
export function localDate(instant: Date, tz: string): string {
  const p = parts(instant, tz);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

/** UTC instant of the local wall-clock time `minutes` after midnight of `date` in `tz`. */
function localWallTime(date: string, minutes: number, tz: string): Date {
  const m = DATE_RE.exec(date);
  if (!m) throw new RangeError(`Invalid business date "${date}" (expected YYYY-MM-DD)`);
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3]) + minutes * 60000;
  // Two passes handle DST transitions around the wall time. A wall time that does not exist (spring forward) or exists
  // twice (fall back) resolves to one fixed instant; every caller uses this same function, so day membership and day
  // ranges always agree.
  let t = guess - utcOffsetMinutes(new Date(guess), tz) * 60000;
  t = guess - utcOffsetMinutes(new Date(t), tz) * 60000;
  return new Date(t);
}

export function addDays(date: string, n: number): string {
  const m = DATE_RE.exec(date);
  if (!m) throw new RangeError(`Invalid business date "${date}" (expected YYYY-MM-DD)`);
  return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] + n)).toISOString().slice(0, 10);
}

// ============================================================
// Business-day calendars (V6, docs/v6/BUSINESS_DAY_SPECIFICATION.md)
// ============================================================

/** "HH:MM", 00:00–23:59: when a business day starts, in outlet time. */
export const DAY_START_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const DEFAULT_DAY_START = "00:00";
/** The first rule of a calendar applies to every earlier date too. */
export const CALENDAR_ORIGIN = "0000-01-01";

/** From business date `from` on (until the next rule), a day starts at `startsAt` in `timeZone`. */
export type DayRule = { from: string; startsAt: string; timeZone: string };
/** An outlet's business-day calendar: rules in ascending `from` order, at least one. */
export type DayCalendar = { rules: readonly DayRule[] };
/** A plain IANA zone means the classic calendar: days run local midnight to midnight. */
export type DayZone = string | DayCalendar;

export function startMinutes(startsAt: string): number {
  const m = DAY_START_RE.exec(startsAt);
  if (!m) throw new RangeError(`Invalid business-day start "${startsAt}" (expected HH:MM)`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** The classic calendar: one rule, midnight, in `tz`. */
export function midnightCalendar(tz: string): DayCalendar {
  return { rules: [{ from: CALENDAR_ORIGIN, startsAt: DEFAULT_DAY_START, timeZone: tz }] };
}

export function asCalendar(zone: DayZone): DayCalendar {
  if (typeof zone === "string") return midnightCalendar(zone);
  if (!zone.rules.length) throw new RangeError("A business-day calendar needs at least one rule");
  return zone;
}

/** The rule that governs business date `date`. */
export function ruleOn(zone: DayZone, date: string): DayRule {
  const { rules } = asCalendar(zone);
  let r = rules[0];
  for (const x of rules) if (x.from <= date) r = x;
  return r;
}

/** UTC instant at which business date `date` starts. */
export function businessDayStart(date: string, zone: DayZone): Date {
  const r = ruleOn(zone, date);
  return localWallTime(date, startMinutes(r.startsAt), r.timeZone);
}

/**
 * The business date an instant belongs to: the latest date whose start is at or before it. Every start lies within
 * [date 00:00 UTC-12, date 23:59 UTC+14], so for an instant on UTC date u the answer is one of u+1 … u-2.
 */
function instantBusinessDate(at: Date, zone: DayZone): string {
  const u = at.toISOString().slice(0, 10);
  for (let k = 1; k >= -2; k--) {
    const d = addDays(u, k);
    if (businessDayStart(d, zone).getTime() <= at.getTime()) return d;
  }
  throw new RangeError(`No business day contains ${at.toISOString()}`);
}

/**
 * Resolve a business-date input to "YYYY-MM-DD":
 *  - "YYYY-MM-DD" strings are taken literally (the business date the user meant);
 *  - Date instants (e.g. `new Date()` = "now") map to the business day that contains them. With a plain zone (or the
 *    default 00:00 calendar) that is simply the local calendar date.
 */
export function toBusinessDate(input: Date | string, zone: DayZone): string {
  if (typeof input === "string") {
    if (DATE_RE.test(input)) {
      // Reject impossible calendar dates ("2026-02-30", "2026-13-45") instead of rolling them over.
      if (new Date(`${input}T00:00:00Z`).toISOString().slice(0, 10) !== input) throw new RangeError(`Invalid business date "${input}"`);
      return input;
    }
    const d = new Date(input);
    if (Number.isNaN(d.getTime())) throw new RangeError(`Invalid business date "${input}"`);
    return instantBusinessDate(d, zone);
  }
  return instantBusinessDate(input, zone);
}

/** [start, end) UTC instants of a business day. Contiguous by construction: a day ends where the next one starts. */
export function businessDayRange(input: Date | string, zone: DayZone): { date: string; start: Date; end: Date } {
  const date = toBusinessDate(input, zone);
  const start = businessDayStart(date, zone);
  const end = businessDayStart(addDays(date, 1), zone);
  if (end.getTime() <= start.getTime()) throw new RangeError(`Business day ${date} has no length: check the outlet's business-day rules`);
  return { date, start, end };
}

/** Canonical DateTime key for a business date (UTC midnight of that calendar date). */
export function businessDateKey(input: Date | string, zone: DayZone): Date {
  const date = toBusinessDate(input, zone);
  return new Date(`${date}T00:00:00.000Z`);
}

/** The IANA zone that governs business date `date` (for labels and SQL offsets). */
export function zoneOn(zone: DayZone, date: string): string {
  return ruleOn(zone, date).timeZone;
}
