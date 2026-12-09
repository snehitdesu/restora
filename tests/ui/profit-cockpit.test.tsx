// @vitest-environment jsdom
/**
 * Roadmap G-20 on screen: each card states its basis and offers one action; a food-cost % is shown only with the share
 * of sales it rests on, and below half of the sales "Not enough recipes yet" replaces it; a week without a stock count
 * says so instead of ₹0.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { screen, within } from "@testing-library/react";
import { ProfitCockpit, PROFIT_COCKPIT_PATH } from "@/features/dashboard/ProfitCockpit";
import { COCKPIT_COVERAGE_MIN, type ProfitCockpit as Cockpit } from "@/server/services/profitCockpit";
import { installFetch, OUT_A, renderAs, state, teardown } from "./harness";

beforeEach(installFetch);
afterEach(teardown);
const GET = `GET ${PROFIT_COCKPIT_PATH}`;

const full = (over: Partial<Cockpit> = {}): Cockpit => ({
  outlet: { id: OUT_A, name: "Andheri" },
  asOf: "2026-06-15T06:30:00.000Z",
  window: { from: "2026-06-08", to: "2026-06-14", days: 7 },
  foodCost: { state: "OK", pct: 30, coveragePct: 70, soldValue: 1000, costedSales: 700, costedCost: 210, grossProfit: 490 },
  dishes: {
    state: "OK",
    best: [{ menuItemId: "b", name: "Biryani", sold: 40, marginPct: 55, totalMargin: 6000, highCost: false, label: "Star" }],
    weakest: [{ menuItemId: "p", name: "Paneer tikka", sold: 10, marginPct: 28, totalMargin: 400, highCost: true, label: "Dog" }],
  },
  countLoss: { state: "OK", counts: 1, top: { materialId: "r", name: "Rice", unit: "kg", qty: 2, cost: 100 }, totalCost: 130 },
  wastage: { state: "OK", cost: 70, topName: "Oil", topCost: 45 },
  priceRises: { state: "OK", days: 30, count: 1, rises: [{ materialId: "t", material: "Tomato", vendor: "Fresh Farms", latest: 48, prior: 30, changePct: 60 }] },
  ...over,
});
const card = (name: string) => screen.getByRole("article", { name });

describe("profit cockpit", () => {
  it("every card: its figure, what it is based on, and one action", async () => {
    state.routes = { [GET]: () => full() };
    renderAs(<ProfitCockpit outletId={OUT_A} timeZone="Asia/Kolkata" />, ["dashboard.owner"]);
    expect(await screen.findByRole("region", { name: "Profit · last 7 days" })).toHaveTextContent(/completed days \(today is not counted\)/);
    expect(card("Food cost")).toHaveTextContent("30%");
    expect(card("Food cost")).toHaveTextContent("70% of sales carry one (before refunds)");
    expect(within(card("Gross profit on costed dishes")).getByRole("link")).toHaveAttribute("href", "/inventory/variance");
    expect(card("Best dishes")).toHaveTextContent(/Biryani/);
    expect(within(card("Weakest dishes")).getByRole("link", { name: "Re-cost Paneer tikka" })).toHaveAttribute("href", "/recipes");
    expect(card("Weakest dishes")).toHaveTextContent("food cost above 38%");
    expect(within(card("Stock missing at counts")).getByRole("link", { name: "Recount Rice" })).toHaveAttribute("href", "/inventory/counts");
    expect(card("Stock missing at counts")).toHaveTextContent(/Rice: 2 kg short/);
    expect(within(card("Wastage")).getByRole("link", { name: "See wastage" })).toHaveAttribute("href", "/inventory/wastage");
    expect(card("Supplier price rises")).toHaveTextContent(/Tomato \+60%.*Fresh Farms/);
    expect(card("Supplier price rises")).toHaveTextContent("last 30 days");
    for (const a of screen.getAllByRole("article")) expect(within(a).getAllByRole("link").length).toBeLessThanOrEqual(1);
    expect(state.calls[0].query.get("outletId")).toBe(OUT_A);
  });

  it(`below ${COCKPIT_COVERAGE_MIN}% coverage no food-cost % or profit is shown; no count and no wastage are said, never ₹0`, async () => {
    state.routes = {
      [GET]: () => full({
        foodCost: { state: "NOT_ENOUGH_RECIPES", coveragePct: 40, soldValue: 1000, costedSales: 400 },
        dishes: { state: "INSUFFICIENT", reason: "At least two dishes with an approved recipe and a price are needed to split the menu at its medians." },
        countLoss: { state: "NO_COUNT" },
        wastage: { state: "NONE" },
        priceRises: { state: "NONE", days: 30 },
      }),
    };
    renderAs(<ProfitCockpit outletId={OUT_A} timeZone="Asia/Kolkata" />, ["dashboard.owner"]);
    await screen.findByRole("region", { name: "Profit · last 7 days" });
    expect(card("Food cost")).toHaveTextContent("Not enough recipes yet");
    expect(card("Food cost")).toHaveTextContent(`Only 40% of sales carry a recipe cost; a food-cost % needs at least ${COCKPIT_COVERAGE_MIN}%`);
    expect(card("Food cost")).not.toHaveTextContent(/\d%$/);
    expect(within(card("Food cost")).getByRole("link", { name: "Add recipes" })).toHaveAttribute("href", "/recipes");
    expect(card("Gross profit on costed dishes")).not.toHaveTextContent("₹");
    expect(card("Best and weakest dishes")).toHaveTextContent(/two dishes with an approved recipe/);
    expect(card("Stock missing at counts")).toHaveTextContent("No stock count in these 7 days");
    expect(card("Stock missing at counts")).not.toHaveTextContent("₹");
    expect(card("Wastage")).toHaveTextContent("None recorded");
    expect(card("Supplier price rises")).toHaveTextContent("No price rises");
  });

  it("a section the role may not see says so", async () => {
    state.routes = { [GET]: () => full({ dishes: { state: "NOT_ALLOWED" }, priceRises: { state: "NOT_ALLOWED" } }) };
    renderAs(<ProfitCockpit outletId={OUT_A} timeZone="Asia/Kolkata" />, ["dashboard.owner"]);
    await screen.findByRole("region", { name: "Profit · last 7 days" });
    expect(card("Best and weakest dishes")).toHaveTextContent("Not available to your role");
    expect(within(card("Supplier price rises")).queryByRole("link")).toBeNull();
  });
});
