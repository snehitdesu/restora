/** Chart data helpers (plain module: usable from server components and client charts alike). */

export type HourRow = { hour: number; orders: number; revenue: number };

/** Fill the hours between the first and last trading hour with zeros, so quiet hours show as gaps, not as missing bars. */
export function fillHours(rows: HourRow[]): HourRow[] {
  if (!rows.length) return [];
  const by = new Map(rows.map((r) => [r.hour, r]));
  const lo = Math.min(...rows.map((r) => r.hour));
  const hi = Math.max(...rows.map((r) => r.hour));
  const out: HourRow[] = [];
  for (let h = lo; h <= hi; h++) out.push(by.get(h) ?? { hour: h, orders: 0, revenue: 0 });
  return out;
}

/** Keep the largest `n` rows and fold the rest into "Other", so a breakdown chart stays readable. */
export function topWithOther<T extends { label: string; value: number }>(rows: T[], n: number): Array<{ label: string; value: number }> {
  const sorted = [...rows].filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  if (sorted.length <= n) return sorted.map(({ label, value }) => ({ label, value }));
  const head = sorted.slice(0, n - 1).map(({ label, value }) => ({ label, value }));
  const rest = sorted.slice(n - 1).reduce((a, r) => a + r.value, 0);
  return [...head, { label: "Other", value: Math.round(rest * 100) / 100 }];
}
