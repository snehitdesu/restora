import { describe, expect, it } from "vitest";
import { notificationLink } from "@/lib/notificationLinks";

describe("notificationLink", () => {
  it("sends each known type to its screen", () => {
    expect(notificationLink("RESERVATION")).toBe("/reservations");
    expect(notificationLink("LOW_STOCK")).toBe("/procurement/reorder");
    expect(notificationLink("PURCHASE_APPROVAL")).toBe("/procurement/purchase-orders");
    expect(notificationLink("VENDOR_DUE")).toBe("/procurement/payments");
    expect(notificationLink("ANOMALY")).toBe("/anomalies");
    expect(notificationLink("DAY_CLOSE")).toBe("/finance/money-desk");
  });
  it("gives no link for an unknown or missing type", () => {
    expect(notificationLink("SOMETHING_NEW")).toBeNull();
    expect(notificationLink(null)).toBeNull();
    expect(notificationLink(undefined)).toBeNull();
  });
});
