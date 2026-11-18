/**
 * KPI trend badge data (dashboard): today so far vs the same window of the previous business day.
 * Comparing a half-finished day with a whole one would always look like a fall, so callers pass the
 * "same time yesterday" figure, and say so in `vs`.
 */
export type Trend = {
  /** Short change text, e.g. "+12%". */
  label: string;
  direction: "up" | "down" | "flat";
  /** Is this direction good news? (Sales up = good, voids up = bad.) */
  good: boolean;
  /** Read out to screen readers, e.g. "12% more than this time yesterday". */
  srLabel: string;
};

/** Changes under 1 % are shown as flat: noise, not news. */
export const FLAT_BELOW_PCT = 1;

/**
 * Returns undefined when there is nothing honest to compare against (no previous figure, or a non-finite value):
 * no badge is better than "+∞ %".
 */
export function compareTrend(current: number, previous: number, opts: { higherIsGood: boolean; vs: string }): Trend | undefined {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return undefined;
  const pct = ((current - previous) / previous) * 100;
  const rounded = Math.round(Math.abs(pct));
  if (Math.abs(pct) < FLAT_BELOW_PCT) return { label: "0%", direction: "flat", good: true, srLabel: `about the same as ${opts.vs}` };
  const up = pct > 0;
  return {
    label: `${up ? "+" : "−"}${rounded}%`,
    direction: up ? "up" : "down",
    good: up === opts.higherIsGood,
    srLabel: `${rounded}% ${up ? "more" : "less"} than ${opts.vs}`,
  };
}
