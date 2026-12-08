// @vitest-environment jsdom
/**
 * Roadmap G-22: the purchase price chart. Vendors keep a fixed slot by first appearance (never by rank), a fourth vendor
 * and beyond fold into "Other", one receipt draws no chart, and the figure carries a plain-language summary and a legend
 * with each vendor's name (identity is never colour alone; the history table stays below it as the full record).
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { NO_VENDOR, PriceHistoryChart, priceSeries, type PriceReceipt } from "@/components/charts/Charts";

const r = (id: string, day: string, rate: number, vendor: string | null): PriceReceipt => ({ id, receivedAt: `2026-06-${day}T05:00:00.000Z`, ratePerBase: rate, vendor });

describe("price series", () => {
  it("orders by time, slots vendors by first appearance, folds the fourth and later into Other, and sums up the moves", () => {
    const s = priceSeries([r("e", "09", 33, "Delta"), r("a", "01", 30, "Fresh"), r("c", "05", 36, "Agro"), r("b", "03", 28, "Fresh"), r("d", "07", 40, "Best"), r("f", "11", 45, null)])!;
    expect(s.points.map((p) => [p.id, p.vendor, p.slot])).toEqual([["a", "Fresh", 0], ["b", "Fresh", 0], ["c", "Agro", 1], ["d", "Best", 2], ["e", "Delta", 3], ["f", NO_VENDOR, 3]]);
    expect(s.vendors).toEqual([{ name: "Fresh", slot: 0 }, { name: "Agro", slot: 1 }, { name: "Best", slot: 2 }, { name: "Other (2 vendors)", slot: 3 }]);
    expect(s).toMatchObject({ first: 30, last: 45, low: 28, high: 45, changePct: 50 });
  });

  it("one receipt is not a trend", () => {
    expect(priceSeries([r("a", "01", 30, "Fresh")])).toBeNull();
    const { container } = render(<PriceHistoryChart receipts={[r("a", "01", 30, "Fresh")]} unit="kg" formatDay={String} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("the figure says what moved, and the legend names each vendor", () => {
    render(<PriceHistoryChart receipts={[r("a", "01", 30, "Fresh"), r("b", "03", 36, "Agro")]} unit="kg" formatDay={String} />);
    expect(screen.getByTestId("price-history-chart")).toHaveTextContent("Price per kg over 2 receipts: first ₹30.00, latest ₹36.00 (+20%), lowest ₹30.00, highest ₹36.00.");
    const legend = screen.getByRole("list", { name: "Vendors on the chart" });
    expect(within(legend).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Fresh", "Agro"]);
  });
});
