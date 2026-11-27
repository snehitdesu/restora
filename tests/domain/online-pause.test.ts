import { describe, expect, it } from "vitest";
import { orderingStatus } from "@/server/services/guestOrdering";

const outlet = (paused: boolean, openTime: string | null = null, closeTime: string | null = null) => ({
  id: "o1", organizationId: "org1", name: "Main", address: null, phone: null, currency: "INR", timezone: "Asia/Kolkata",
  openTime, closeTime, onlineOrderingPaused: paused,
});

describe("owner pause of online ordering", () => {
  it("takes no online orders while paused, even with no opening hours", () => {
    const s = orderingStatus({ outlet: outlet(true) });
    expect(s.open).toBe(false);
    expect(s.message).toMatch(/paused/i);
  });

  it("wins over opening hours: a paused outlet inside its hours is still closed", () => {
    const noon = new Date("2026-11-27T06:30:00Z"); // 12:00 IST
    expect(orderingStatus({ outlet: outlet(false, "09:00", "23:00") }, noon).open).toBe(true);
    expect(orderingStatus({ outlet: outlet(true, "09:00", "23:00") }, noon).open).toBe(false);
  });

  it("an outlet that is not paused keeps its behaviour unchanged", () => {
    expect(orderingStatus({ outlet: outlet(false) })).toEqual({ open: true, message: null });
  });
});
