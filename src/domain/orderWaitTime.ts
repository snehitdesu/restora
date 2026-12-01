/**
 * Order-to-bill time, for the wait-time report (backlog #75) and the guest's estimated wait (backlog #36).
 * Pure: takes the timestamps the orders already carry. Times are whole minutes.
 */
export type TimedOrder = { placedAt: Date; billedAt: Date | null };

export function orderToBillMinutes(o: TimedOrder): number | null {
  if (!o.billedAt) return null;
  return Math.max(0, Math.round((o.billedAt.getTime() - o.placedAt.getTime()) / 60_000));
}

export type WaitSummary = { count: number; averageMinutes: number | null; p90Minutes: number | null };

/** Average and 90th percentile (nearest rank) of settled orders only; open orders are left out. */
export function summariseWait(orders: TimedOrder[]): WaitSummary {
  const times = orders.map(orderToBillMinutes).filter((m): m is number => m !== null).sort((a, b) => a - b);
  if (times.length === 0) return { count: 0, averageMinutes: null, p90Minutes: null };
  const average = Math.round(times.reduce((s, m) => s + m, 0) / times.length);
  const rank = Math.ceil(0.9 * times.length) - 1;
  return { count: times.length, averageMinutes: average, p90Minutes: times[rank] };
}

/** A guest-facing estimate: the average of recent settled orders, rounded up to 5 minutes, or null with too little data. */
export function guestWaitEstimate(recent: TimedOrder[], minSample = 5): number | null {
  const s = summariseWait(recent);
  if (s.count < minSample || s.averageMinutes === null) return null;
  return Math.ceil(s.averageMinutes / 5) * 5;
}
