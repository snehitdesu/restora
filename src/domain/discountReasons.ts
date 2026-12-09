/**
 * Why a discount was given. Owner decision 2026-11-28: every discount carries a reason; a staff meal and an item "on
 * the house" are their own kinds, reported apart from ordinary discounts (they are not a price cut a guest earned).
 * The reason code, its kind and an optional note go on the audit row of the change; the discount report reads them.
 */
export const DISCOUNT_REASONS = [
  { code: "CUSTOMER_COMPLAINT", label: "Customer complaint", kind: "DISCOUNT" },
  { code: "DELAY_OR_MISTAKE", label: "Delay or our mistake", kind: "DISCOUNT" },
  { code: "REGULAR_GUEST", label: "Regular guest", kind: "DISCOUNT" },
  { code: "PROMOTION", label: "Promotion or offer", kind: "DISCOUNT" },
  { code: "STAFF_DISCOUNT", label: "Staff discount", kind: "DISCOUNT" },
  { code: "STAFF_MEAL", label: "Staff meal", kind: "STAFF_MEAL" },
  { code: "COMPLIMENTARY", label: "Complimentary (on the house)", kind: "COMPLIMENTARY" },
  { code: "OTHER", label: "Other (write the reason)", kind: "DISCOUNT" },
] as const;

export type DiscountReasonCode = (typeof DISCOUNT_REASONS)[number]["code"];
export type DiscountKind = (typeof DISCOUNT_REASONS)[number]["kind"];

export const DISCOUNT_REASON_CODES = DISCOUNT_REASONS.map((r) => r.code) as [DiscountReasonCode, ...DiscountReasonCode[]];

export function discountKind(code: string | null | undefined): DiscountKind {
  return DISCOUNT_REASONS.find((r) => r.code === code)?.kind ?? "DISCOUNT";
}

export function discountReasonLabel(code: string | null | undefined): string {
  return DISCOUNT_REASONS.find((r) => r.code === code)?.label ?? "No reason recorded";
}

/** "Other" needs words. Returns the problem to show, or null when the reason is complete. */
export function discountReasonProblem(code: string | null | undefined, note: string | null | undefined, amount: number): string | null {
  if (!(amount > 0)) return null; // taking a discount off needs no reason
  if (!code) return "Say why the discount is given";
  if (code === "OTHER" && (note ?? "").trim().length < 3) return "Write the reason (at least 3 letters)";
  return null;
}

/**
 * A percentage of the bill as a rupee amount, rounded to the paisa (half up). The server still applies its own role
 * limits to whatever amount results; this only saves the cashier from working it out.
 */
export function percentToAmount(subtotal: number, pct: number): number {
  if (!(subtotal > 0) || !(pct > 0)) return 0;
  const paise = Math.round(subtotal * 100);
  return Math.round((paise * Math.min(pct, 100)) / 100) / 100;
}
