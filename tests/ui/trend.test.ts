/** Dashboard KPI trend badges: today so far vs the same time on the previous business day. */
import { describe, expect, it } from "vitest";
import { compareTrend } from "@/lib/trend";

const vs = "this time yesterday";

describe("compareTrend", () => {
  it("sales up is good news, with the change rounded and read out in words", () => {
    expect(compareTrend(11200, 10000, { higherIsGood: true, vs })).toEqual({ label: "+12%", direction: "up", good: true, srLabel: "12% more than this time yesterday" });
  });
  it("sales down is bad news", () => {
    expect(compareTrend(7500, 10000, { higherIsGood: true, vs })).toMatchObject({ label: "−25%", direction: "down", good: false });
  });
  it("for a cost-type KPI (lower is better) a fall is good news", () => {
    expect(compareTrend(80, 100, { higherIsGood: false, vs })).toMatchObject({ direction: "down", good: true });
  });
  it("under 1% is shown as flat", () => {
    expect(compareTrend(10050, 10000, { higherIsGood: true, vs })).toMatchObject({ label: "0%", direction: "flat" });
  });
  it("no badge when there is nothing honest to compare with (no sales yesterday, bad numbers)", () => {
    expect(compareTrend(500, 0, { higherIsGood: true, vs })).toBeUndefined();
    expect(compareTrend(Number.NaN, 100, { higherIsGood: true, vs })).toBeUndefined();
  });
});
