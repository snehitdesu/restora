/** Chart data helpers: hourly gaps and readable breakdowns. */
import { describe, expect, it } from "vitest";
import { fillHours, topWithOther } from "@/components/charts/series";

describe("fillHours", () => {
  it("fills quiet hours between the first and last trading hour with zeros", () => {
    expect(fillHours([{ hour: 12, orders: 2, revenue: 500 }, { hour: 14, orders: 1, revenue: 200 }])).toEqual([
      { hour: 12, orders: 2, revenue: 500 },
      { hour: 13, orders: 0, revenue: 0 },
      { hour: 14, orders: 1, revenue: 200 },
    ]);
  });
  it("no trading, no hours", () => {
    expect(fillHours([])).toEqual([]);
  });
});

describe("topWithOther", () => {
  const rows = [5, 40, 10, 0, 25, 20].map((value, i) => ({ label: `C${i}`, value }));
  it("keeps the largest groups and folds the rest into Other (zeros dropped)", () => {
    expect(topWithOther(rows, 3)).toEqual([
      { label: "C1", value: 40 },
      { label: "C4", value: 25 },
      { label: "Other", value: 35 },
    ]);
  });
  it("short lists are left alone, largest first", () => {
    expect(topWithOther(rows, 8).map((r) => r.label)).toEqual(["C1", "C4", "C5", "C2", "C0"]);
  });
});
