/** KDS ticket header colour by elapsed wait (Owner spec): green < 5 min, amber 5–10 min, red > 10 min. */
import { describe, expect, it } from "vitest";
import { WAIT_BAND_LABEL, waitBand } from "@/features/kitchen/kds";

const sent = new Date("2026-11-19T12:00:00Z");
const at = (minutes: number) => sent.getTime() + minutes * 60_000;

describe("waitBand", () => {
  it("is green (On time) under 5 minutes", () => {
    expect(waitBand(sent, at(0))).toBe("fresh");
    expect(waitBand(sent, at(4.99))).toBe("fresh");
  });
  it("is amber (Waiting) from 5 up to 10 minutes", () => {
    expect(waitBand(sent, at(5))).toBe("waiting");
    expect(waitBand(sent, at(9.99))).toBe("waiting");
  });
  it("is red (Overdue) from 10 minutes", () => {
    expect(waitBand(sent, at(10))).toBe("overdue");
    expect(waitBand(sent, at(45))).toBe("overdue");
  });
  it("treats a ticket stamped in the future (clock skew) as on time, never as overdue", () => {
    expect(waitBand(sent, at(-3))).toBe("fresh");
  });
  it("accepts the ISO string the API returns", () => {
    expect(waitBand(sent.toISOString(), at(7))).toBe("waiting");
  });
  it("names every band in words, so the colour is never the only signal", () => {
    expect(WAIT_BAND_LABEL).toEqual({ fresh: "On time", waiting: "Waiting", overdue: "Overdue" });
  });
});
