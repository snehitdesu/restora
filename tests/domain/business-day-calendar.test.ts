/**
 * V6 increment 1: one business-day calendar per outlet (src/domain/time.ts; docs/v6/BUSINESS_DAY_SPECIFICATION.md).
 *
 *  - Backward compatibility: a plain zone, or the default 00:00 calendar, gives exactly the pre-V6 answers (local
 *    calendar date; days from local midnight to local midnight).
 *  - A 04:00 day: 00:00, 01:30 and 03:59 belong to the day before; 04:00 starts the new day.
 *  - Days are contiguous and every instant belongs to exactly the day whose range contains it, across DST, for
 *    day starts that do not exist (spring forward) or exist twice (fall back).
 *  - Effective-dated rules (a new day start, a new zone) only change the days from their effective date on and the
 *    end of the day before: every earlier instant keeps its business date.
 */
import { describe, it, expect } from "vitest";
import {
  addDays, businessDayRange, businessDayStart, CALENDAR_ORIGIN, localDate, midnightCalendar, toBusinessDate, type DayCalendar,
} from "@/domain/time";

const HOUR = 3_600_000;
const cal = (...rules: Array<[string, string, string]>): DayCalendar => ({ rules: rules.map(([from, startsAt, timeZone]) => ({ from, startsAt, timeZone })) });
const KOLKATA_4AM = cal([CALENDAR_ORIGIN, "04:00", "Asia/Kolkata"]);
/** Kolkata wall time → instant (IST is UTC+05:30, no DST). */
const ist = (date: string, hm: string) => new Date(`${date}T${hm}:00.000+05:30`);

describe("backward compatibility: midnight days are the local calendar date", () => {
  const zones = ["Asia/Kolkata", "America/New_York", "Europe/London", "Australia/Lord_Howe", "Pacific/Kiritimati", "Pacific/Pago_Pago", "America/Santiago"];
  it.each(zones)("%s: toBusinessDate(instant) = localDate(instant), plain zone and 00:00 calendar alike", (tz) => {
    // Every 7 h 13 min across a year: hits every hour of the day and both DST transitions.
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 7 * HOUR + 13 * 60_000) {
      const at = new Date(t);
      const expected = localDate(at, tz);
      expect(toBusinessDate(at, tz)).toBe(expected);
      expect(toBusinessDate(at, midnightCalendar(tz))).toBe(expected);
    }
  });

  it.each(zones)("%s: a day starts at local midnight (the instant the local date changes)", (tz) => {
    for (let d = "2026-01-01"; d < "2027-01-01"; d = addDays(d, 9)) {
      const { start, end } = businessDayRange(d, tz);
      expect(localDate(start, tz)).toBe(d);
      expect(localDate(new Date(start.getTime() - 1), tz)).not.toBe(d);
      expect(end.getTime()).toBe(businessDayRange(addDays(d, 1), tz).start.getTime());
    }
  });
});

describe("a 04:00 business day (Asia/Kolkata)", () => {
  it.each([
    ["00:00", "2026-11-12"],
    ["01:30", "2026-11-12"],
    ["03:59", "2026-11-12"],
    ["04:00", "2026-11-13"],
    ["23:59", "2026-11-13"],
  ])("13 Nov %s belongs to %s", (hm, expected) => {
    expect(toBusinessDate(ist("2026-11-13", hm), KOLKATA_4AM)).toBe(expected);
  });

  it("03:59:59.999 is the previous day, 04:00:00.000 the new one (no gap, no overlap)", () => {
    const four = ist("2026-11-13", "04:00");
    expect(toBusinessDate(new Date(four.getTime() - 1), KOLKATA_4AM)).toBe("2026-11-12");
    expect(toBusinessDate(four, KOLKATA_4AM)).toBe("2026-11-13");
  });

  it("the range of 13 Nov is [13 Nov 04:00, 14 Nov 04:00) IST", () => {
    const r = businessDayRange("2026-11-13", KOLKATA_4AM);
    expect(r.start.toISOString()).toBe("2026-11-12T22:30:00.000Z");
    expect(r.end.toISOString()).toBe("2026-11-13T22:30:00.000Z");
  });

  it("the default 00:00 calendar puts 00:00, 01:30 and 03:59 on the same calendar date", () => {
    for (const hm of ["00:00", "01:30", "03:59", "04:00"]) expect(toBusinessDate(ist("2026-11-13", hm), "Asia/Kolkata")).toBe("2026-11-13");
  });
});

describe("contiguity and membership", () => {
  const cases: Array<[string, DayCalendar]> = [
    ["Kolkata 04:00", KOLKATA_4AM],
    ["New York 02:30 (missing on spring-forward day)", cal([CALENDAR_ORIGIN, "02:30", "America/New_York"])],
    ["New York 01:30 (twice on fall-back day)", cal([CALENDAR_ORIGIN, "01:30", "America/New_York"])],
    ["London 01:00 (missing / doubled hour)", cal([CALENDAR_ORIGIN, "01:00", "Europe/London"])],
    ["Lord Howe 02:00 (30-minute DST)", cal([CALENDAR_ORIGIN, "02:00", "Australia/Lord_Howe"])],
    ["Kiritimati 23:59 (UTC+14)", cal([CALENDAR_ORIGIN, "23:59", "Pacific/Kiritimati"])],
    ["Pago Pago 00:00 (UTC-11)", cal([CALENDAR_ORIGIN, "00:00", "Pacific/Pago_Pago"])],
  ];
  it.each(cases)("%s: every day ends where the next starts; every instant maps to the day containing it", (_name, c) => {
    for (let d = "2026-01-01"; d < "2027-01-01"; d = addDays(d, 1)) {
      const r = businessDayRange(d, c);
      expect(r.end.getTime()).toBe(businessDayStart(addDays(d, 1), c).getTime());
      const len = r.end.getTime() - r.start.getTime();
      expect(len).toBeGreaterThanOrEqual(22 * HOUR);
      expect(len).toBeLessThanOrEqual(26 * HOUR);
      expect(toBusinessDate(r.start, c)).toBe(d);
      expect(toBusinessDate(new Date(r.end.getTime() - 1), c)).toBe(d);
    }
  });

  it("DST days around the New York 01:30 start: every 15 minutes maps into the day whose range contains it", () => {
    const c = cases[2][1];
    for (const around of ["2026-03-08", "2026-11-01"]) {
      for (let t = Date.parse(`${addDays(around, -1)}T00:00:00Z`); t < Date.parse(`${addDays(around, 2)}T00:00:00Z`); t += 15 * 60_000) {
        const at = new Date(t);
        const r = businessDayRange(toBusinessDate(at, c), c);
        expect(r.start.getTime()).toBeLessThanOrEqual(t);
        expect(r.end.getTime()).toBeGreaterThan(t);
      }
    }
  });
});

describe("effective-dated rules never move the past", () => {
  const every = (from: string, to: string, step = 17 * 60_000) => {
    const out: Date[] = [];
    for (let t = Date.parse(from); t < Date.parse(to); t += step) out.push(new Date(t));
    return out;
  };

  it("00:00 → 04:00 from 1 Dec: 30 Nov runs until 1 Dec 04:00; 1 Dec 01:30 is still 30 Nov; earlier instants unchanged", () => {
    const c = cal([CALENDAR_ORIGIN, "00:00", "Asia/Kolkata"], ["2026-12-01", "04:00", "Asia/Kolkata"]);
    const nov30 = businessDayRange("2026-11-30", c);
    expect(nov30.start.toISOString()).toBe(ist("2026-11-30", "00:00").toISOString());
    expect(nov30.end.toISOString()).toBe(ist("2026-12-01", "04:00").toISOString()); // a 28-hour transition day
    expect(toBusinessDate(ist("2026-12-01", "01:30"), c)).toBe("2026-11-30");
    expect(toBusinessDate(ist("2026-12-02", "01:30"), c)).toBe("2026-12-01");
    // Before the new boundary (1 Dec 00:00 IST), the calendar answers exactly as the old one did.
    for (const at of every("2026-10-01T00:00:00Z", "2026-11-30T18:30:00Z")) expect(toBusinessDate(at, c)).toBe(toBusinessDate(at, "Asia/Kolkata"));
  });

  it("04:00 → 00:00 from 1 Dec: 30 Nov ends at 1 Dec 00:00 (a 20-hour day), nothing earlier moves", () => {
    const c = cal([CALENDAR_ORIGIN, "04:00", "Asia/Kolkata"], ["2026-12-01", "00:00", "Asia/Kolkata"]);
    const nov30 = businessDayRange("2026-11-30", c);
    expect(nov30.end.getTime() - nov30.start.getTime()).toBe(20 * HOUR);
    for (const at of every("2026-10-01T00:00:00Z", "2026-11-30T18:30:00Z")) expect(toBusinessDate(at, c)).toBe(toBusinessDate(at, KOLKATA_4AM));
  });

  it("timezone change Kolkata → Dubai from 1 Dec: 30 Nov ends at 1 Dec 00:00 Dubai; earlier instants keep their Kolkata dates", () => {
    const c = cal([CALENDAR_ORIGIN, "00:00", "Asia/Kolkata"], ["2026-12-01", "00:00", "Asia/Dubai"]);
    const nov30 = businessDayRange("2026-11-30", c);
    expect(nov30.end.toISOString()).toBe("2026-11-30T20:00:00.000Z");
    expect(nov30.end.getTime() - nov30.start.getTime()).toBe(25.5 * HOUR);
    for (const at of every("2026-10-01T00:00:00Z", "2026-11-30T18:30:00Z")) expect(toBusinessDate(at, c)).toBe(localDate(at, "Asia/Kolkata"));
    for (const at of every("2026-12-01T00:00:00Z", "2026-12-20T00:00:00Z")) expect(toBusinessDate(at, c)).toBe(localDate(at, "Asia/Dubai"));
  });

  it("a calendar whose rules would make a day empty is refused rather than silently misdated", () => {
    // Midnight in Pago Pago (UTC-11) then midnight in Kiritimati (UTC+14): 1 Dec would start 1 h before 30 Nov does.
    // The service refuses to schedule such a rule (businessDay.scheduleDayRuleTx); the domain refuses to compute it.
    const bad = cal([CALENDAR_ORIGIN, "00:00", "Pacific/Pago_Pago"], ["2026-12-01", "00:00", "Pacific/Kiritimati"]);
    expect(() => businessDayRange("2026-11-30", bad)).toThrow(/no length/);
  });
});

describe("inputs", () => {
  it("a YYYY-MM-DD string is the business date meant, with any calendar", () => {
    expect(toBusinessDate("2026-11-13", KOLKATA_4AM)).toBe("2026-11-13");
    expect(() => toBusinessDate("2026-02-30", KOLKATA_4AM)).toThrow(RangeError);
  });
  it("an ISO instant string is resolved through the calendar", () => {
    expect(toBusinessDate("2026-11-13T01:30:00+05:30", KOLKATA_4AM)).toBe("2026-11-12");
  });
  it("an empty calendar is a programming error", () => {
    expect(() => toBusinessDate(new Date(), { rules: [] })).toThrow(RangeError);
  });
});
