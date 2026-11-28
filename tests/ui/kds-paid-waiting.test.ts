import { describe, expect, it } from "vitest";
import { isPaidNotStarted, type KdsTicket } from "@/features/kitchen/kds";

const t = (status: string, paidAt: string | null | undefined): Pick<KdsTicket, "status" | "order"> =>
  ({ status: status as KdsTicket["status"], order: { id: "o", channel: "TAKEAWAY", source: "POS", covers: 0, notes: null, createdAt: "2026-11-28T10:00:00Z", paidAt, table: null } });

describe("isPaidNotStarted", () => {
  it("is true for a paid order whose ticket the kitchen has not started", () => {
    expect(isPaidNotStarted(t("NEW", "2026-11-28T10:01:00Z"))).toBe(true);
    expect(isPaidNotStarted(t("ACCEPTED", "2026-11-28T10:01:00Z"))).toBe(true);
  });
  it("is false once cooking starts, or when the order is not paid", () => {
    expect(isPaidNotStarted(t("PREPARING", "2026-11-28T10:01:00Z"))).toBe(false);
    expect(isPaidNotStarted(t("READY", "2026-11-28T10:01:00Z"))).toBe(false);
    expect(isPaidNotStarted(t("NEW", null))).toBe(false);
    expect(isPaidNotStarted(t("NEW", undefined))).toBe(false);
  });
  it("is false for a ticket with no order", () => {
    expect(isPaidNotStarted({ status: "NEW", order: null })).toBe(false);
  });
});
