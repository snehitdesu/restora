import { describe, expect, it } from "vitest";
import { isPaidNotStarted, paidWaitMinutes, paidWaitIsOverdue, PAID_WAIT_ESCALATE_MIN, type KdsTicket } from "@/features/kitchen/kds";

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

describe("paid and waiting: flagged strongly after 3 minutes", () => {
  const T0 = new Date("2026-11-28T10:00:00Z").getTime();
  const tk = (status: string, createdAt: string, paidAt: string | null) =>
    ({ status: status as KdsTicket["status"], createdAt, order: { id: "o", channel: "TAKEAWAY", source: "POS", covers: 0, notes: null, createdAt, paidAt, table: null } }) as Pick<KdsTicket, "status" | "createdAt" | "order">;

  it("the threshold is 3 minutes", () => {
    expect(PAID_WAIT_ESCALATE_MIN).toBe(3);
    expect(paidWaitIsOverdue(2)).toBe(false);
    expect(paidWaitIsOverdue(3)).toBe(true);
    expect(paidWaitIsOverdue(null)).toBe(false);
  });

  it("counts from when the ticket was sent, when that is later than the payment", () => {
    expect(paidWaitMinutes(tk("NEW", "2026-11-28T10:00:00Z", "2026-11-28T09:59:00Z"), T0 + 4 * 60_000)).toBe(4);
  });

  it("counts from the payment when the guest paid after ordering", () => {
    expect(paidWaitMinutes(tk("NEW", "2026-11-28T10:00:00Z", "2026-11-28T10:05:00Z"), T0 + 7 * 60_000)).toBe(2);
    expect(paidWaitIsOverdue(paidWaitMinutes(tk("NEW", "2026-11-28T10:00:00Z", "2026-11-28T10:05:00Z"), T0 + 8 * 60_000))).toBe(true);
  });

  it("is null once cooking starts or when unpaid, and never negative", () => {
    expect(paidWaitMinutes(tk("PREPARING", "2026-11-28T10:00:00Z", "2026-11-28T10:00:00Z"), T0 + 9 * 60_000)).toBeNull();
    expect(paidWaitMinutes(tk("NEW", "2026-11-28T10:00:00Z", null), T0 + 9 * 60_000)).toBeNull();
    expect(paidWaitMinutes(tk("NEW", "2026-11-28T10:00:00Z", "2026-11-28T10:00:00Z"), T0 - 60_000)).toBe(0);
  });
});
