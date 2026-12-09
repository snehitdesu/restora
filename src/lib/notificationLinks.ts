/**
 * Where a notification should take the person who reads it. A notification stores a type and plain text, not a
 * record id, so the link goes to the right screen (not the exact record). Types with no clear screen return null.
 */
const LINKS: Record<string, string> = {
  LOW_STOCK: "/procurement/reorder",
  PURCHASE_APPROVAL: "/procurement/purchase-orders",
  VENDOR_DUE: "/procurement/payments",
  RESERVATION: "/reservations",
  ANOMALY: "/anomalies",
  DAY_CLOSE: "/finance/money-desk",
  PRINT_FAILED: "/settings/printers",
  KITCHEN_LATE: "/kitchen",
  WEEKLY_SUMMARY: "/reports",
  COST_RISE: "/analytics/menu-engineering",
  SUPPORT_ACCESS: "/audit",
  LATE_CREDIT_NOTE: "/finance",
  BUYER_DETAILS_MISSING: "/finance",
};

export function notificationLink(type: string | null | undefined): string | null {
  return type ? (LINKS[type] ?? null) : null;
}
