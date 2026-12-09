import { describe, expect, it } from "vitest";
import { isOnlineRequest } from "@/features/backoffice/reservations";

describe("isOnlineRequest", () => {
  it("is true only for an unconfirmed guest request", () => {
    expect(isOnlineRequest({ source: "ONLINE", status: "BOOKED" })).toBe(true);
    expect(isOnlineRequest({ source: "ONLINE", status: "CONFIRMED" })).toBe(false);
    expect(isOnlineRequest({ source: "PHONE", status: "BOOKED" })).toBe(false);
    expect(isOnlineRequest({ source: null, status: "BOOKED" })).toBe(false);
  });
});
