import { describe, expect, it } from "vitest";
import { ticketAgeState, ticketAgeMinutes } from "@/domain/kitchenTicketAge";
import { orderToBillMinutes, summariseWait, guestWaitEstimate } from "@/domain/orderWaitTime";
import { reconcilePayments } from "@/domain/paymentReconciliation";
import { outletSetupSteps, outletReadyToOpen, type SetupFacts } from "@/domain/outletSetupReadiness";

const t0 = new Date("2026-11-27T10:00:00Z");
const at = (min: number) => new Date(t0.getTime() + min * 60_000);

describe("kitchen ticket age", () => {
  it("colours a ticket ok, warn and late at the default thresholds", () => {
    expect(ticketAgeState(t0, at(9))).toBe("ok");
    expect(ticketAgeState(t0, at(10))).toBe("warn");
    expect(ticketAgeState(t0, at(20))).toBe("late");
  });
  it("uses per-station thresholds and rejects a late threshold below the warn one", () => {
    expect(ticketAgeState(t0, at(6), { warnMinutes: 5, lateMinutes: 8 })).toBe("warn");
    expect(() => ticketAgeState(t0, at(6), { warnMinutes: 10, lateMinutes: 10 })).toThrow();
  });
  it("never reports a negative age", () => {
    expect(ticketAgeMinutes(at(5), t0)).toBe(0);
  });
});

describe("order wait time", () => {
  it("measures settled orders only", () => {
    expect(orderToBillMinutes({ placedAt: t0, billedAt: at(14) })).toBe(14);
    expect(orderToBillMinutes({ placedAt: t0, billedAt: null })).toBeNull();
  });
  it("summarises average and 90th percentile", () => {
    const orders = [10, 12, 14, 16, 18, 20, 22, 24, 26, 60].map((m) => ({ placedAt: t0, billedAt: at(m) }));
    const s = summariseWait(orders);
    expect(s.count).toBe(10);
    expect(s.averageMinutes).toBe(22); // (222 / 10 = 22.2, rounded
    expect(s.p90Minutes).toBe(26);
  });
  it("gives a guest estimate only with enough data, rounded up to 5 minutes", () => {
    const few = [{ placedAt: t0, billedAt: at(12) }];
    expect(guestWaitEstimate(few)).toBeNull();
    const many = Array.from({ length: 5 }, () => ({ placedAt: t0, billedAt: at(12) }));
    expect(guestWaitEstimate(many)).toBe(15);
  });
});

describe("payment reconciliation", () => {
  it("matches, and reports missing, unknown and mismatched references", () => {
    const r = reconcilePayments(
      [
        { ref: "pay_1", amountPaise: 50000, status: "PAID" },
        { ref: "pay_2", amountPaise: 12000, status: "PAID" },
        { ref: "pay_3", amountPaise: 9900, status: "PAID" },
        { ref: "pay_4", amountPaise: 700, status: "PENDING" },
      ],
      [
        { ref: "pay_1", amountPaise: 50000 },
        { ref: "pay_3", amountPaise: 9000 },
        { ref: "pay_9", amountPaise: 1500 },
      ],
    );
    expect(r.matched).toEqual(["pay_1"]);
    expect(r.missingFromGateway).toEqual(["pay_2"]);
    expect(r.amountMismatch).toEqual([{ ref: "pay_3", restaurantPaise: 9900, gatewayPaise: 9000 }]);
    expect(r.unknownToRestaurant).toEqual(["pay_9"]);
    expect(r.restaurantTotalPaise).toBe(71900);
    expect(r.gatewayTotalPaise).toBe(60500);
  });
  it("ignores pending and refunded rows as income", () => {
    const r = reconcilePayments([{ ref: "p", amountPaise: 100, status: "REFUNDED" }], []);
    expect(r.restaurantTotalPaise).toBe(0);
    expect(r.matched).toEqual([]);
  });
});

describe("outlet setup readiness", () => {
  const ready: SetupFacts = { menuItemsActive: 10, tablesOrQr: 4, staffWithRole: 2, printersConfigured: 1, openingHoursSet: true, onlinePaymentConnected: false };
  it("is ready when every required step is done, even without optional ones", () => {
    expect(outletReadyToOpen(ready)).toBe(true);
  });
  it("is not ready with an empty menu, and says where to fix it", () => {
    const f = { ...ready, menuItemsActive: 0 };
    expect(outletReadyToOpen(f)).toBe(false);
    const step = outletSetupSteps(f).find((s) => s.id === "menuItemsActive")!;
    expect(step.done).toBe(false);
    expect(step.where).toBe("Menu");
  });
  it("optional steps never block opening", () => {
    expect(outletReadyToOpen({ ...ready, printersConfigured: 0, openingHoursSet: false, onlinePaymentConnected: false })).toBe(true);
  });
});
