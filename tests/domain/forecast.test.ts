/**
 * V6 increment 10: the demand forecast model (domain/forecast.ts), pure. docs/v6/FORECASTING_SPECIFICATION.md.
 */
import { describe, it, expect } from "vitest";
import { forecastDemand, forecastAccuracy, dailySeries, MIN_HISTORY_DAYS } from "@/domain/forecast";

const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** `n` days ending 2026-11-13 (a Friday), usage from `f(date, weekday)`. */
function series(n: number, f: (date: string, wd: number) => number) {
  const start = addDays("2026-11-13", -(n - 1));
  return Array.from({ length: n }, (_, i) => {
    const date = addDays(start, i);
    return { date, qty: f(date, new Date(`${date}T00:00:00Z`).getUTCDay()) };
  });
}

describe("forecastDemand", () => {
  it("below the minimum history there is no number, only the reason", () => {
    const f = forecastDemand(series(MIN_HISTORY_DAYS - 1, () => 5), 7, "kg");
    expect(f).toMatchObject({ status: "INSUFFICIENT_HISTORY", daysOfHistory: 13, needed: 14 });
    expect(f.explanation).toMatch(/at least 14/);
    expect("days" in f).toBe(false);
  });

  it("steady usage: the level is the usage, high confidence, a tight band, the explanation says so", () => {
    const f = forecastDemand(series(28, () => 4), 7, "kg");
    expect(f.status).toBe("OK");
    if (f.status !== "OK") return;
    expect(f.level).toBeCloseTo(4, 6);
    expect(f.days).toHaveLength(7);
    expect(f.days[0].date).toBe("2026-11-14");
    for (const d of f.days) expect(d).toMatchObject({ qty: 4, low: 4, high: 4 });
    expect(f.total).toBe(28);
    expect(f.confidence).toBe("HIGH");
    expect(f.explanation).toMatch(/About 4 kg a day/);
  });

  it("a weekend pattern is learnt and named; weekdays stay lower", () => {
    const f = forecastDemand(series(56, (_, wd) => (wd === 6 || wd === 0 ? 10 : 5)), 7, "kg");
    if (f.status !== "OK") throw new Error("expected a forecast");
    const sat = f.days.find((d) => new Date(`${d.date}T00:00:00Z`).getUTCDay() === 6)!;
    const tue = f.days.find((d) => new Date(`${d.date}T00:00:00Z`).getUTCDay() === 2)!;
    expect(sat.qty).toBeGreaterThan(tue.qty * 1.6);
    expect(f.explanation).toMatch(/Saturdays run \d+% higher|Sundays run \d+% higher/);
  });

  it("one festival day is capped and does not move the level", () => {
    const plain = forecastDemand(series(28, () => 5), 7);
    const spike = forecastDemand(series(28, (date) => (date === "2026-11-08" ? 80 : 5)), 7);
    if (plain.status !== "OK" || spike.status !== "OK") throw new Error("expected forecasts");
    // A constant base (MAD = 0) still caps the spike, through the mean absolute deviation.
    expect(spike.cappedDays).toBe(1);
    expect(spike.level).toBeLessThan(plain.level * 1.5);
    const noisy = forecastDemand(series(28, (date, wd) => (date === "2026-11-08" ? 90 : 5 + (wd % 3))), 7);
    if (noisy.status !== "OK") throw new Error("expected a forecast");
    expect(noisy.cappedDays).toBe(1);
    expect(noisy.level).toBeLessThan(8);
    expect(noisy.explanation).toMatch(/1 unusual day was capped/);
  });

  it("zero days count as zero usage; negative or junk inputs are treated as zero; the band never goes below zero", () => {
    const f = forecastDemand(series(21, (_, wd) => (wd === 1 ? 0 : wd === 3 ? -4 : 3)), 7);
    if (f.status !== "OK") throw new Error("expected a forecast");
    for (const d of f.days) {
      expect(d.qty).toBeGreaterThanOrEqual(0);
      expect(d.low).toBeGreaterThanOrEqual(0);
      expect(d.high).toBeGreaterThanOrEqual(d.qty);
    }
    expect(["MEDIUM", "LOW"]).toContain(f.confidence);
  });

  it("the horizon is clamped to 1..14 days", () => {
    const s = series(30, () => 2);
    const long = forecastDemand(s, 60);
    const zero = forecastDemand(s, 0);
    if (long.status !== "OK" || zero.status !== "OK") throw new Error("expected forecasts");
    expect(long.days).toHaveLength(14);
    expect(zero.days).toHaveLength(1);
  });
});

describe("forecastAccuracy", () => {
  it("MAPE over days with usage, WAPE over all days", () => {
    const a = forecastAccuracy([{ forecast: 10, actual: 8 }, { forecast: 5, actual: 5 }, { forecast: 2, actual: 0 }]);
    expect(a.mape).toBeCloseTo(12.5, 6); // (25% + 0%) / 2
    expect(a.wape).toBeCloseTo((2 + 0 + 2) / 13 * 100, 2);
    expect(a.days).toBe(3);
    expect(forecastAccuracy([{ forecast: 1, actual: 0 }])).toEqual({ mape: null, wape: null, days: 1 });
  });
});

describe("dailySeries", () => {
  it("fills missing days with zero and sums several rows of one day", () => {
    expect(dailySeries([{ date: "2026-11-02", qty: 1 }, { date: "2026-11-02", qty: 2 }, { date: "2026-11-04", qty: 5 }], "2026-11-01", "2026-11-04")).toEqual([
      { date: "2026-11-01", qty: 0 }, { date: "2026-11-02", qty: 3 }, { date: "2026-11-03", qty: 0 }, { date: "2026-11-04", qty: 5 },
    ]);
  });
});
