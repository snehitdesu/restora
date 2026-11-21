/**
 * Pure calculation tests for the Owner Dashboard headlines (Slice 1A).
 * Every expected value below is computed by hand from the approved examples,
 * never by calling the code under test.
 */
import { describe, expect, it } from "vitest";
import {
  averageOrderValue,
  classifyCoverage,
  collectedAgainstBilled,
  coverageRatio,
  displayPct,
  sameWeekdayChange,
  trailingWeekdayAverage,
  type H3Order,
  type PastDay,
} from "@/domain/dashboardHeadlines";

describe("AOV (SD-4 as amended by SD-15, Phase 1 section 7)", () => {
  it("AC-S-1: (10,000 − 500) ÷ 3 = 3,166.67; a refund does not enter", () => {
    const r = averageOrderValue([
      { subtotal: 4000, discount: 200 },
      { subtotal: 3500, discount: 150 },
      { subtotal: 2500, discount: 150 },
    ]);
    expect(r.aov).toBe(3166.67);
    expect(r.payingOrders).toBe(3);
    expect(r.zeroValueOrders).toBe(0);
  });

  it("AC-S-3: zero-value order stays in the count and leaves the denominator: 9,500 ÷ 2 = 4,750", () => {
    const r = averageOrderValue([
      { subtotal: 5000, discount: 0 },
      { subtotal: 4500, discount: 0 },
      { subtotal: 0, discount: 0 },
    ]);
    expect(r.aov).toBe(4750);
    expect(r.orders).toBe(3);
    expect(r.zeroValueOrders).toBe(1);
    expect(r.payingOrders).toBe(2);
  });

  it("AC-S-5: a 90% discount is not zero-value and stays in the denominator", () => {
    const r = averageOrderValue([
      { subtotal: 1000, discount: 900 },
      { subtotal: 2000, discount: 0 },
    ]);
    expect(r.payingOrders).toBe(2);
    expect(r.zeroValueOrders).toBe(0);
    expect(r.aov).toBe(1050);
  });

  it("AC-S-6: every order zero-value gives null, never zero or an error", () => {
    const r = averageOrderValue([
      { subtotal: 0, discount: 0 },
      { subtotal: 300, discount: 300 },
    ]);
    expect(r.aov).toBeNull();
    expect(r.orders).toBe(2);
    expect(r.payingOrders).toBe(0);
  });

  it("no orders at all gives null", () => {
    expect(averageOrderValue([])).toMatchObject({ aov: null, orders: 0, payingOrders: 0 });
  });

  it("rounds the average to 2 dp", () => {
    expect(averageOrderValue([{ subtotal: 1000, discount: 0 }, { subtotal: 0, discount: 0 }, { subtotal: 0, discount: 0 }]).aov).toBe(1000);
    expect(averageOrderValue([{ subtotal: 333.34, discount: 0 }, { subtotal: 333.33, discount: 0 }]).aov).toBe(333.34);
  });

  it("treats a negative net (discount above subtotal) as not zero, so it is not hidden", () => {
    const r = averageOrderValue([{ subtotal: 100, discount: 150 }, { subtotal: 1000, discount: 0 }]);
    expect(r.zeroValueOrders).toBe(0);
    expect(r.payingOrders).toBe(2);
    expect(r.aov).toBe(475);
  });
});

describe("coverage classification (SD-3, SD-58)", () => {
  it("AC-H2-2 (rewritten for SD-58): 8,350 covered of 9,300 is 89.78%, Incomplete", () => {
    const pct = coverageRatio(8350, 9300)!;
    expect(displayPct(pct)).toBe(89.8);
    expect(classifyCoverage(pct)).toBe("INCOMPLETE");
  });

  it("AC-H2-3 (rewritten for SD-58): 8,825 covered of 9,300 is 94.89%, Partial", () => {
    const pct = coverageRatio(8825, 9300)!;
    expect(displayPct(pct)).toBe(94.9);
    expect(classifyCoverage(pct)).toBe("PARTIAL");
  });

  it("AC-H2-4 boundaries on the unrounded value", () => {
    expect(classifyCoverage(98.0)).toBe("COMPLETE");
    expect(classifyCoverage(97.9)).toBe("PARTIAL");
    expect(classifyCoverage(90.0)).toBe("PARTIAL");
    expect(classifyCoverage(89.9)).toBe("INCOMPLETE");
  });

  it("AC-H2-15 rounding: 97.96% shows as 98.0% but reads Partial; 89.96% shows 90.0% but reads Incomplete", () => {
    const high = coverageRatio(9796, 10000)!;
    expect(displayPct(high)).toBe(98.0);
    expect(classifyCoverage(high)).toBe("PARTIAL");
    const low = coverageRatio(8996, 10000)!;
    expect(displayPct(low)).toBe(90.0);
    expect(classifyCoverage(low)).toBe("INCOMPLETE");
  });

  it("AC-H2-8: zero net sales is NO_SALES, never a division error", () => {
    expect(coverageRatio(0, 0)).toBeNull();
    expect(classifyCoverage(coverageRatio(0, 0))).toBe("NO_SALES");
  });

  it("negative net sales is also NO_SALES (coverage not calculated, CF-2)", () => {
    expect(classifyCoverage(coverageRatio(100, -50))).toBe("NO_SALES");
  });

  it("zero covered value on positive sales is 0% and Incomplete, not missing", () => {
    expect(classifyCoverage(coverageRatio(0, 1000))).toBe("INCOMPLETE");
  });
});

describe("same-weekday comparison (H1)", () => {
  it("computes the change against a closed, non-zero comparison day", () => {
    expect(sameWeekdayChange(12000, { netSales: 10000, closed: true })).toEqual({ state: "OK", changePct: 20, comparison: 10000 });
  });

  it("a comparison day that is not closed reads NOT_CLOSED", () => {
    expect(sameWeekdayChange(12000, { netSales: 10000, closed: false })).toEqual({ state: "NOT_CLOSED" });
  });

  it("no comparison day at all reads NOT_CLOSED", () => {
    expect(sameWeekdayChange(12000, null)).toEqual({ state: "NOT_CLOSED" });
  });

  it("AC-H1-4: a zero comparison day is NO_COMPARABLE_DAY, never a 100% change", () => {
    expect(sameWeekdayChange(12000, { netSales: 0, closed: true })).toEqual({ state: "NO_COMPARABLE_DAY" });
  });

  it("a fall is a negative percentage", () => {
    expect(sameWeekdayChange(8000, { netSales: 10000, closed: true })).toMatchObject({ state: "OK", changePct: -20 });
  });
});

describe("trailing four-week weekday average (SD-2, SD-10 stage one)", () => {
  const closed = (date: string, netSales: number, extra: Partial<PastDay> = {}): PastDay => ({ date, netSales, closed: true, ...extra });

  it("AC-Z-1: 40,000, 44,000, zero and 36,000 gives 40,000 from 3 of 4, zero excluded with a reason", () => {
    const r = trailingWeekdayAverage([
      closed("d7", 40000),
      closed("d14", 44000),
      closed("d21", 0, { zeroSales: true }),
      closed("d28", 36000),
    ]);
    expect(r.state).toBe("OK");
    if (r.state !== "OK") return;
    expect(r.average).toBe(40000);
    expect(r.sample).toBe(3);
    expect(r.excluded).toEqual([{ date: "d21", reason: "No sales, not counted" }]);
  });

  it("AC-Z-3: two of four zero-sales leaves 2 eligible, reads Insufficient data", () => {
    const r = trailingWeekdayAverage([
      closed("d7", 40000),
      closed("d14", 0, { zeroSales: true }),
      closed("d21", 0, { zeroSales: true }),
      closed("d28", 36000),
    ]);
    expect(r).toMatchObject({ state: "INSUFFICIENT_DATA", eligible: 2 });
  });

  it("a day that is not closed is excluded with the reason Not closed", () => {
    const r = trailingWeekdayAverage([closed("d7", 30000), closed("d14", 30000), { date: "d21", netSales: 50000, closed: false }, closed("d28", 30000)]);
    expect(r).toMatchObject({ state: "OK", average: 30000, sample: 3 });
    if (r.state === "OK") expect(r.excluded).toEqual([{ date: "d21", reason: "Not closed" }]);
  });

  it("missing or incomplete data is never treated as zero: it is excluded", () => {
    const r = trailingWeekdayAverage([closed("d7", 30000), closed("d14", 0, { incompleteData: true }), closed("d21", 30000), closed("d28", 30000)]);
    expect(r).toMatchObject({ state: "OK", average: 30000, sample: 3 });
  });

  it("a planned closure is excluded, not counted as zero", () => {
    const r = trailingWeekdayAverage([closed("d7", 30000), closed("d14", 0, { plannedClosure: true }), closed("d21", 30000), closed("d28", 30000)]);
    expect(r).toMatchObject({ state: "OK", sample: 3, average: 30000 });
  });

  it("exactly three eligible days is enough; two is not", () => {
    expect(trailingWeekdayAverage([closed("a", 1), closed("b", 2), closed("c", 3)])).toMatchObject({ state: "OK", average: 2 });
    expect(trailingWeekdayAverage([closed("a", 1), closed("b", 2)])).toMatchObject({ state: "INSUFFICIENT_DATA" });
  });

  it("rounds the average to 2 dp", () => {
    expect(trailingWeekdayAverage([closed("a", 10), closed("b", 10), closed("c", 11)])).toMatchObject({ state: "OK", average: 10.33 });
  });

  it("with no past days at all is Insufficient data", () => {
    expect(trailingWeekdayAverage([])).toMatchObject({ state: "INSUFFICIENT_DATA", eligible: 0 });
  });
});

describe("H3 collected against billed (SD-57, SD-61)", () => {
  const order = (id: string, total: number, payments: H3Order["payments"], eligible = true): H3Order => ({ id, eligible, total, payments });

  it("AC-H3-1: billed 10,500 and collected 10,500 gives a gap of 0", () => {
    const r = collectedAgainstBilled(
      [order("a", 5500, [{ status: "SUCCESS", amount: 5500 }]), order("b", 5000, [{ status: "SUCCESS", amount: 5000 }])],
      [],
    );
    expect(r).toMatchObject({ state: "COMPLETE", billed: 10500, collected: 10500, refunded: 0, netCollected: 10500, gap: 0 });
  });

  it("AC-H3-5: a refund of 1,000 on an eligible order reduces billed and net collected by 1,000; the gap stays 0", () => {
    const r = collectedAgainstBilled(
      [order("a", 5000, [{ status: "SUCCESS", amount: 5000 }]), order("b", 5000, [{ status: "SUCCESS", amount: 5000 }])],
      [{ orderId: "a", amount: 1000 }],
    );
    expect(r).toMatchObject({ state: "COMPLETE", billed: 9000, collected: 10000, refunded: 1000, netCollected: 9000, gap: 0 });
  });

  it("AC-H3-17: FAILED-only or PENDING-only payments are not a record, so the order is Incomplete", () => {
    const r = collectedAgainstBilled([order("a", 2000, [{ status: "FAILED", amount: 2000 }, { status: "PENDING", amount: 2000 }])], []);
    expect(r).toEqual({ state: "INCOMPLETE", incompleteOrders: 1 });
  });

  it("AC-H3-18: one SUCCESS row is a record and not Incomplete", () => {
    const r = collectedAgainstBilled([order("a", 2000, [{ status: "SUCCESS", amount: 2000 }])], []);
    expect(r.state).toBe("COMPLETE");
  });

  it("AC-H3-12: a positive-due eligible order with no record makes H3 Incomplete with the count, and the gap is withheld", () => {
    const r = collectedAgainstBilled([order("a", 2000, [{ status: "SUCCESS", amount: 2000 }]), order("b", 2000, [])], []);
    expect(r).toEqual({ state: "INCOMPLETE", incompleteOrders: 1 });
  });

  it("AC-H3-14: a zero-due eligible order with no record does not make H3 Incomplete and adds nothing", () => {
    const r = collectedAgainstBilled([order("a", 2000, [{ status: "SUCCESS", amount: 2000 }]), order("z", 0, [])], []);
    expect(r).toMatchObject({ state: "COMPLETE", billed: 2000, collected: 2000, gap: 0 });
  });

  it("excluded orders (aggregator, manual) are not checked for completeness and do not count", () => {
    const r = collectedAgainstBilled(
      [order("n", 5000, [{ status: "SUCCESS", amount: 5000 }]), order("agg", 800, [], false), order("manual", 1200, [], false)],
      [],
    );
    expect(r).toMatchObject({ state: "COMPLETE", billed: 5000, collected: 5000, gap: 0 });
  });

  it("AC-H3-23: a refund on an excluded order is not in billed or refunded", () => {
    const r = collectedAgainstBilled(
      [order("n", 5000, [{ status: "SUCCESS", amount: 5000 }]), order("agg", 945, [], false)],
      [{ orderId: "agg", amount: 100 }],
    );
    expect(r).toMatchObject({ state: "COMPLETE", billed: 5000, refunded: 0, netCollected: 5000, gap: 0 });
  });

  it("AC-H3-26: payment method never decides exclusion; a cash payment on an eligible order is included", () => {
    const r = collectedAgainstBilled([order("cash", 3000, [{ status: "SUCCESS", amount: 3000 }])], []);
    expect(r).toMatchObject({ state: "COMPLETE", billed: 3000, collected: 3000 });
  });

  it("AC-H3-31: a fully refunded order with REFUNDED rows has a record and nets to zero", () => {
    const r = collectedAgainstBilled([order("a", 5000, [{ status: "REFUNDED", amount: 5000 }])], [{ orderId: "a", amount: 5000 }]);
    expect(r).toMatchObject({ state: "COMPLETE", billed: 0, collected: 5000, refunded: 5000, netCollected: 0, gap: 0 });
  });

  it("duplicate refund rows for different orders are each counted once; a refund for an unknown order is ignored", () => {
    const r = collectedAgainstBilled([order("a", 5000, [{ status: "SUCCESS", amount: 5000 }])], [{ orderId: "a", amount: 100 }, { orderId: "missing", amount: 999 }]);
    expect(r).toMatchObject({ refunded: 100, billed: 4900, netCollected: 4900, gap: 0 });
  });

  it("an empty day is COMPLETE with zeros: a real zero, not missing", () => {
    expect(collectedAgainstBilled([], [])).toMatchObject({ state: "COMPLETE", billed: 0, collected: 0, gap: 0 });
  });

  it("rounds money to 2 dp", () => {
    const r = collectedAgainstBilled([order("a", 10.005, [{ status: "SUCCESS", amount: 10.005 }])], []);
    expect(r).toMatchObject({ state: "COMPLETE", billed: 10.01, collected: 10.01 });
  });
});
