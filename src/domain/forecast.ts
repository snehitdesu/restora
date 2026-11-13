/**
 * Stock demand forecasting (V6 increment 10; docs/v6/FORECASTING_SPECIFICATION.md). Pure: no I/O, no clock.
 *
 * Model (deliberately simple and explainable; a restaurant manager must be able to check it by hand):
 *  - Input: daily usage of one material for the last up-to-56 days, oldest first, starting at the first day the
 *    material was used (days before that are not history). A day with no usage is a real zero.
 *  - Unusual days are capped (winsorised) at median + 3 x MAD (a festival or a wasted batch does not move the level).
 *  - Level: mean of the last 28 days (or all history if shorter), after removing the weekday pattern.
 *  - Weekday pattern: each weekday's mean / overall mean, shrunk towards 1 by its number of observations (n / (n + 2)),
 *    so two Saturdays do not invent a pattern.
 *  - Forecast for each day of the horizon = level x that weekday's factor.
 *  - Spread: the standard deviation of the in-sample residuals; an 80% band is +/- 1.28 sd (never below zero).
 *  - Confidence: HIGH / MEDIUM / LOW from the residual coefficient of variation (< 0.25 / < 0.5 / otherwise).
 *  - Fewer than MIN_HISTORY_DAYS days of history: no number at all, status INSUFFICIENT_HISTORY.
 * A forecast is an estimate, never a promise of demand; it never creates a purchase order (draft indents need approval).
 */

export const MIN_HISTORY_DAYS = 14;
export const MAX_HISTORY_DAYS = 56;
export const LEVEL_WINDOW_DAYS = 28;
export const MAX_HORIZON_DAYS = 14;

export type Confidence = "HIGH" | "MEDIUM" | "LOW";

export type ForecastDay = { date: string; qty: number; low: number; high: number };

export type Forecast =
  | { status: "INSUFFICIENT_HISTORY"; daysOfHistory: number; needed: number; explanation: string }
  | {
      status: "OK";
      daysOfHistory: number;
      level: number;
      weekdayFactors: number[]; // index 0 = Sunday (UTC weekday of the ISO date)
      days: ForecastDay[];
      total: number;
      confidence: Confidence;
      cappedDays: number;
      explanation: string;
    };

const WEEKDAYS = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"];
const round = (n: number, dp = 3) => Math.round(n * 10 ** dp) / 10 ** dp;
const weekday = (isoDate: string) => new Date(`${isoDate}T00:00:00Z`).getUTCDay();
const addDays = (isoDate: string, n: number) => new Date(Date.parse(`${isoDate}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * @param history daily usage, oldest first: { date, qty } with consecutive ISO dates ending yesterday
 * @param horizon days to forecast, starting the day after the last history day (1..MAX_HORIZON_DAYS)
 * @param unit    for the explanation ("kg", "pcs", ...)
 */
export function forecastDemand(history: Array<{ date: string; qty: number }>, horizon: number, unit = ""): Forecast {
  const h = Math.max(1, Math.min(MAX_HORIZON_DAYS, Math.floor(horizon)));
  const series = history.slice(-MAX_HISTORY_DAYS).map((d) => ({ date: d.date, qty: Math.max(0, Number(d.qty) || 0) }));
  if (series.length < MIN_HISTORY_DAYS) {
    return {
      status: "INSUFFICIENT_HISTORY", daysOfHistory: series.length, needed: MIN_HISTORY_DAYS,
      explanation: `Only ${series.length} day${series.length === 1 ? "" : "s"} of usage recorded; a forecast needs at least ${MIN_HISTORY_DAYS}. Use the reorder point until then.`,
    };
  }

  // 1. Cap unusual days (robust: median + 3 x MAD, MAD scaled to a standard deviation).
  const qtys = series.map((d) => d.qty);
  const med = median(qtys);
  const deviations = qtys.map((q) => Math.abs(q - med));
  // MAD is 0 when most days are identical; then the mean absolute deviation (x 1.25 ~ one sd) still scales the cap.
  const spread = median(deviations) * 1.4826 || (deviations.reduce((a, x) => a + x, 0) / deviations.length) * 1.25;
  const cap = spread > 0 ? med + 3 * spread : Infinity;
  let cappedDays = 0;
  const clean = series.map((d) => {
    if (d.qty > cap) {
      cappedDays++;
      return { ...d, qty: cap };
    }
    return d;
  });

  // 2. Weekday factors, shrunk towards 1.
  const overall = clean.reduce((a, d) => a + d.qty, 0) / clean.length;
  const sums = new Array(7).fill(0);
  const counts = new Array(7).fill(0);
  for (const d of clean) {
    const w = weekday(d.date);
    sums[w] += d.qty;
    counts[w]++;
  }
  const factors = sums.map((s, w) => {
    if (!counts[w] || overall <= 0) return 1;
    const raw = s / counts[w] / overall;
    const weight = counts[w] / (counts[w] + 2);
    return weight * raw + (1 - weight) * 1;
  });

  // 3. Level: recent window, weekday pattern removed.
  const recent = clean.slice(-LEVEL_WINDOW_DAYS);
  const level = recent.reduce((a, d) => a + d.qty / (factors[weekday(d.date)] || 1), 0) / recent.length;

  // 4. Residual spread and confidence.
  const residuals = clean.map((d) => d.qty - level * factors[weekday(d.date)]);
  const sd = Math.sqrt(residuals.reduce((a, r) => a + r * r, 0) / Math.max(1, residuals.length - 1));
  const cv = level > 0 ? sd / level : Infinity;
  const confidence: Confidence = cv < 0.25 ? "HIGH" : cv < 0.5 ? "MEDIUM" : "LOW";

  // 5. The horizon.
  const last = series[series.length - 1].date;
  const days: ForecastDay[] = [];
  for (let i = 1; i <= h; i++) {
    const date = addDays(last, i);
    const qty = level * factors[weekday(date)];
    days.push({ date, qty: round(qty), low: round(Math.max(0, qty - 1.28 * sd)), high: round(qty + 1.28 * sd) });
  }
  const total = round(days.reduce((a, d) => a + d.qty, 0));

  // 6. Explanation a person can check.
  const u = unit ? ` ${unit}` : "";
  const parts = [`About ${round(level, 2)}${u} a day (average of the last ${recent.length} days, weekday pattern removed).`];
  const strongest = factors.map((f, w) => ({ f, w })).filter((x) => counts[x.w] >= 2 && Math.abs(x.f - 1) >= 0.15).sort((a, b) => Math.abs(b.f - 1) - Math.abs(a.f - 1)).slice(0, 2);
  for (const s of strongest) parts.push(`${WEEKDAYS[s.w]} run ${Math.round(Math.abs(s.f - 1) * 100)}% ${s.f > 1 ? "higher" : "lower"}.`);
  if (cappedDays) parts.push(`${cappedDays} unusual day${cappedDays === 1 ? " was" : "s were"} capped.`);
  parts.push(`${confidence === "HIGH" ? "Usage is steady" : confidence === "MEDIUM" ? "Usage varies" : "Usage varies a lot"}: expect ${round(Math.max(0, total - 1.28 * sd * Math.sqrt(h)), 2)}–${round(total + 1.28 * sd * Math.sqrt(h), 2)}${u} over ${h} days.`);

  return { status: "OK", daysOfHistory: series.length, level: round(level), weekdayFactors: factors.map((f) => round(f)), days, total, confidence, cappedDays, explanation: parts.join(" ") };
}

/**
 * Mean absolute percentage error of a past forecast against what was actually used, in percent. Days with zero actual
 * usage are left out (a percentage of zero is undefined); null when no day is left. Also returns WAPE (total absolute
 * error / total actual), which stays defined for slow movers.
 */
export function forecastAccuracy(pairs: Array<{ forecast: number; actual: number }>): { mape: number | null; wape: number | null; days: number } {
  const usable = pairs.filter((p) => p.actual > 0);
  const mape = usable.length ? round((usable.reduce((a, p) => a + Math.abs(p.actual - p.forecast) / p.actual, 0) / usable.length) * 100, 2) : null;
  const actual = pairs.reduce((a, p) => a + p.actual, 0);
  const wape = actual > 0 ? round((pairs.reduce((a, p) => a + Math.abs(p.actual - p.forecast), 0) / actual) * 100, 2) : null;
  return { mape, wape, days: pairs.length };
}

/** Fill a sparse list of usage days into a consecutive series from `from` to `to` (inclusive), zeros where nothing was used. */
export function dailySeries(rows: Array<{ date: string; qty: number }>, from: string, to: string): Array<{ date: string; qty: number }> {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.date, (by.get(r.date) ?? 0) + Math.max(0, Number(r.qty) || 0));
  const out: Array<{ date: string; qty: number }> = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push({ date: d, qty: round(by.get(d) ?? 0, 6) });
  return out;
}
