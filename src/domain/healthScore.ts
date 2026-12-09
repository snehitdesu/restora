/**
 * A restaurant's health score (must-do: customer success). Pure. From the last 14 days of one restaurant: a score
 * 0–100, a label and plain reasons, so the operator calls the restaurants that are drifting away before they leave.
 *   open days   40 points: days with at least one paid order, out of 14
 *   sign-ins    20 points: days someone signed in, out of 14
 *   recency     20 points: full when the last paid order was within a day, none after 7 days
 *   voids       20 points: full at ≤ 2 % of orders cancelled, none at ≥ 15 %
 */
export type HealthInput = { openDays: number; signInDays: number; paidOrders: number; cancelledOrders: number; daysSinceLastOrder: number | null };
export type Health = { score: number; label: "Healthy" | "Watch" | "At risk"; reasons: string[] };

export const HEALTH_WINDOW_DAYS = 14;
const clamp = (x: number) => Math.max(0, Math.min(1, x));

export function healthScore(h: HealthInput): Health {
  const reasons: string[] = [];
  const open = clamp(h.openDays / HEALTH_WINDOW_DAYS);
  const signIn = clamp(h.signInDays / HEALTH_WINDOW_DAYS);
  const recency = h.daysSinceLastOrder == null ? 0 : clamp(1 - (h.daysSinceLastOrder - 1) / 6);
  const total = h.paidOrders + h.cancelledOrders;
  const voidRate = total ? h.cancelledOrders / total : 0;
  const voids = total ? clamp(1 - (voidRate - 0.02) / 0.13) : 0;
  const score = Math.round(40 * open + 20 * signIn + 20 * recency + 20 * voids);
  if (h.daysSinceLastOrder == null) reasons.push("No paid order yet");
  else if (h.daysSinceLastOrder > 2) reasons.push(`No paid order for ${h.daysSinceLastOrder} days`);
  if (h.openDays < 7) reasons.push(`Billed on only ${h.openDays} of the last ${HEALTH_WINDOW_DAYS} days`);
  if (h.signInDays < 7) reasons.push(`Signed in on only ${h.signInDays} of the last ${HEALTH_WINDOW_DAYS} days`);
  if (total && voidRate > 0.05) reasons.push(`${Math.round(voidRate * 100)} % of orders cancelled`);
  return { score, label: score >= 70 ? "Healthy" : score >= 40 ? "Watch" : "At risk", reasons };
}
