// @vitest-environment jsdom
/**
 * Owner Dashboard Slice 1A screen (features/dashboard/OwnerHeadlines): today's headlines with their states, as-of time,
 * Refresh, and the loading / error / empty / incomplete states. Figures are never filled in.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OwnerHeadlines, OWNER_HEADLINES_PATH, comparisonText, hasIncompleteData, trailingText } from "@/features/dashboard/OwnerHeadlines";
import type { OwnerDashboardHeadlines } from "@/server/services/ownerDashboard";
import { fail, installFetch, OUT_A, renderAs, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/dashboard" }));
beforeEach(installFetch);
afterEach(teardown);

const GET = `GET ${OWNER_HEADLINES_PATH}`;

const full = (over: Partial<OwnerDashboardHeadlines> = {}): OwnerDashboardHeadlines => ({
  outlet: { id: OUT_A, name: "Andheri", timezone: "Asia/Kolkata" },
  businessDate: "2026-11-22",
  asOf: "2026-11-22T05:12:00.000Z",
  dayStatus: "OPEN",
  empty: false,
  h1: {
    netSales: 560, grossSales: 650, discounts: 70, refundsExTax: 20, settledOrders: 4,
    comparison: { state: "OK", changePct: 40, comparison: 400, date: "2026-11-15" },
    trailing: { state: "OK", average: 300, sample: 3, eligible: 3, excluded: [], dates: ["2026-11-15", "2026-11-08", "2026-11-01", "2026-10-25"] },
    todayClosure: null,
    basis: "SAME_TIME",
  },
  target: { state: "NONE" },
  aov: { aov: 193.33, orders: 4, zeroValueOrders: 1, payingOrders: 3, numerator: 580 },
  h2: { state: "COMPLETE", pct: 99.2, displayPct: 99.2, coveredValue: 575.36, soldValue: 580, uncoveredLines: 0, gaps: [], gapDishes: 0 },
  h3: { state: "COMPLETE", billed: 273, collected: 294, refunded: 21, netCollected: 273, gap: 0, incompleteOrders: 0, ordersConsidered: 2, excludedOrders: 2 },
  ...over,
});

describe("Owner view: figures", () => {
  it("shows the four headlines with their supporting lines and the as-of time; complete data shows no warning", async () => {
    state.routes = { [GET]: () => full() };
    renderAs(<OwnerHeadlines outletId={OUT_A} timeZone="Asia/Kolkata" />, ["dashboard.owner"]);
    const section = await screen.findByRole("region", { name: "Owner view · today" });
    const t = within(section);
    expect(await t.findByText("Net sales today (before tax)")).toBeInTheDocument();
    expect(t.getByText(/\+40\.0% vs same time on/)).toBeInTheDocument();
    expect(t.getByText(/4-week same-day average to this time/)).toBeInTheDocument();
    expect(t.getByText(/sold \(before refunds\) had a recipe cost/)).toBeInTheDocument();
    // Each card opens the detail behind it.
    expect(t.getByRole("link", { name: /Net sales today/ })).toHaveAttribute("href", "/reports/day-summary");
    expect(t.getByRole("link", { name: /Recipe coverage/ })).toHaveAttribute("href", "/recipes");
    expect(t.getByRole("link", { name: /Collected today \(tax included\)/ })).toHaveAttribute("href", "/finance/payments");
    expect(t.getByText("Average order value (before tax)")).toBeInTheDocument();
    expect(t.getByText(/3 paying orders · 1 zero-value left out/)).toBeInTheDocument();
    expect(t.getByText("Complete")).toBeInTheDocument();
    expect(t.getByText("99.2%")).toBeInTheDocument();
    expect(t.getByText(/Matches the bills \(balanced\)/)).toBeInTheDocument();
    expect(t.getByRole("status")).toHaveTextContent(/As of .* day still open/);
    expect(t.queryByText(/Some figures are incomplete/)).not.toBeInTheDocument();
    expect(t.queryByTestId("coverage-nudge")).not.toBeInTheDocument();
    expect(state.calls[0].query.get("outletId")).toBe(OUT_A);
  });

  it("partial recipe coverage names the dishes behind it, largest first, with what to do (roadmap G-24)", async () => {
    const h2 = {
      state: "PARTIAL" as const, pct: 71.43, displayPct: 71.4, coveredValue: 1000, soldValue: 1400, uncoveredLines: 4, gapDishes: 5,
      gaps: [
        { menuItemId: "m-idli", name: "Idli", lines: 1, value: 300, reason: "NOT_COSTED" as const },
        { menuItemId: null, name: "Chef's special", lines: 1, value: 50, reason: "OPEN_ITEM" as const },
        { menuItemId: "m-dosa", name: "Dosa", lines: 2, value: 40, reason: "NO_RECIPE" as const },
      ],
    };
    state.routes = { [GET]: () => full({ h2 }) };
    renderAs(<OwnerHeadlines outletId={OUT_A} timeZone="Asia/Kolkata" />, ["dashboard.owner"]);
    const nudge = await screen.findByRole("region", { name: /Firm up food cost: 71\.4% of today's sales carry a recipe cost/ });
    const rows = within(nudge).getAllByRole("listitem");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Idli.*300.*1 line.*has a recipe, but the sale recorded no cost/),
      expect.stringMatching(/^Chef's special.*typed at the counter, not on the menu/),
      expect.stringMatching(/^Dosa.*2 lines.*no recipe yet/),
    ]);
    expect(within(rows[0]).getByRole("link", { name: "Check recipe" })).toHaveAttribute("href", "/recipes");
    expect(within(rows[1]).queryByRole("link")).toBeNull();
    expect(within(rows[2]).getByRole("link", { name: "Add recipe" })).toHaveAttribute("href", "/recipes");
    expect(nudge).toHaveTextContent("…and 2 more dishes.");
  });

  it("a bill without a payment record: Collected today (tax included) reads Incomplete, no gap, and the page says why", async () => {
    state.routes = { [GET]: () => full({ h3: { state: "INCOMPLETE", incompleteOrders: 2, ordersConsidered: 5, excludedOrders: 0 } }) };
    renderAs(<OwnerHeadlines outletId={OUT_A} />, ["dashboard.owner"]);
    expect(await screen.findByText("Incomplete")).toBeInTheDocument();
    expect(screen.getByText(/2 bills have no payment recorded, so the gap is not shown/)).toBeInTheDocument();
    expect(screen.queryByText(/Matches the bills/)).not.toBeInTheDocument();
    expect(screen.getByText(/Some figures are incomplete/)).toBeInTheDocument();
  });

  it("no paying orders: AOV says so instead of 0", async () => {
    state.routes = { [GET]: () => full({ aov: { aov: null, orders: 1, zeroValueOrders: 1, payingOrders: 0, numerator: 0 } }) };
    renderAs(<OwnerHeadlines outletId={OUT_A} />, ["dashboard.owner"]);
    expect(await screen.findByText("No paying orders")).toBeInTheDocument();
  });

  it("a day with no orders: 'No sales yet today', no cards", async () => {
    state.routes = { [GET]: () => full({ empty: true, h1: { ...full().h1, netSales: 0, trailing: { state: "INSUFFICIENT_DATA", eligible: 1, excluded: [], dates: [] } } }) };
    renderAs(<OwnerHeadlines outletId={OUT_A} />, ["dashboard.owner"]);
    expect(await screen.findByText("No sales yet today")).toBeInTheDocument();
    expect(screen.getByText(/insufficient data \(1 of 3 closed days needed\)/)).toBeInTheDocument();
    expect(screen.queryByText("Average order value (before tax)")).not.toBeInTheDocument();
  });

  it("today is a planned closure with no sales: the reason and the calendar link show above 'No sales yet today', no figures", async () => {
    state.routes = { [GET]: () => full({ empty: true, h1: { ...full().h1, netSales: 0, todayClosure: "Diwali" }, target: { state: "NONE" } }) };
    renderAs(<OwnerHeadlines outletId={OUT_A} />, ["dashboard.owner"]);
    const note = await screen.findByText(/Planned closure today: Diwali\./);
    expect(within(note).getByRole("link", { name: "Operating calendar" })).toHaveAttribute("href", "/settings/closures");
    const empty = screen.getByText("No sales yet today");
    expect(note.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText("Net sales today (before tax)")).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("1A + 1B + 1C together from one response: four cards, the planned-closure comparison, and the target strip with pace", async () => {
    state.routes = {
      [GET]: () => full({
        h1: { ...full().h1, comparison: { state: "PLANNED_CLOSURE", reason: "Holi", date: "2026-11-15" } },
        target: { state: "SET", source: "WEEKDAY", target: 2000, achieved: 1400, pct: 70, displayPct: 70, remaining: 600, met: false, pace: { state: "OK", expectedByNow: 1000, dayShare: 0.5, sample: 3, ahead: 400 } },
      }),
    };
    renderAs(<OwnerHeadlines outletId={OUT_A} />, ["dashboard.owner"]);
    for (const label of ["Net sales today (before tax)", "Average order value (before tax)", "Recipe coverage", "Collected today (tax included)"]) expect(await screen.findByText(label)).toBeInTheDocument();
    expect(screen.getByText(/was a planned closure \(Holi\)/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Net sales against today's target" })).toHaveAttribute("aria-valuenow", "70");
    expect(screen.getByText(/Expected by now .*1,000.* ahead/)).toBeInTheDocument();
    // A planned closure is a known reason: it does not raise the incomplete-data warning.
    expect(screen.queryByText(/Some figures are incomplete/)).not.toBeInTheDocument();
  });
});

describe("Owner view: loading, refresh and errors", () => {
  it("shows a busy placeholder while loading, then the figures", async () => {
    state.routes = { [GET]: () => full() };
    renderAs(<OwnerHeadlines outletId={OUT_A} />, ["dashboard.owner"]);
    // First render: the request is in flight.
    const region = screen.getByRole("region", { name: "Owner view · today" });
    expect(region).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Loading today's figures…")).toBeInTheDocument();
    expect(await screen.findByText(/Matches the bills/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Owner view · today" })).toHaveAttribute("aria-busy", "false");
  });

  it("Refresh reads the figures again and shows the new as-of time", async () => {
    let n = 0;
    state.routes = { [GET]: () => full({ asOf: ++n === 1 ? "2026-11-22T05:12:00.000Z" : "2026-11-22T06:30:00.000Z", h1: { ...full().h1, netSales: n === 1 ? 560 : 720 } }) };
    renderAs(<OwnerHeadlines outletId={OUT_A} timeZone="UTC" />, ["dashboard.owner"]);
    await screen.findByText(/Matches the bills/);
    await userEvent.click(screen.getByRole("button", { name: "Refresh owner figures" }));
    await waitFor(() => expect(state.calls.filter((c) => c.path === OWNER_HEADLINES_PATH)).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/06:30|6:30/));
  });

  it("a load failure says so with Refresh to retry; nothing is shown as a figure", async () => {
    state.routes = { [GET]: () => fail(500, "InternalError", "Database unavailable") };
    renderAs(<OwnerHeadlines outletId={OUT_A} />, ["dashboard.owner"]);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load today's owner figures.");
    expect(screen.queryByText("Net sales today (before tax)")).not.toBeInTheDocument();
    state.routes = { [GET]: () => full() };
    await userEvent.click(screen.getByRole("button", { name: "Refresh owner figures" }));
    expect(await screen.findByText(/Matches the bills/)).toBeInTheDocument();
  });

  it("a forbidden answer says the view is not available to the role", async () => {
    state.routes = { [GET]: () => fail(403, "ForbiddenError", 'Missing permission "dashboard.owner"') };
    renderAs(<OwnerHeadlines outletId={OUT_A} />, ["reports.view"]);
    expect(await screen.findByRole("alert")).toHaveTextContent("The owner view is not available to your role.");
  });
});

describe("Owner view: wording rules (pure)", () => {
  const h1 = full().h1;
  it("comparison: change with the day and amount; a day that was not closed or had no sales is never a percentage", () => {
    expect(comparisonText(h1, "UTC")).toMatch(/^\+40\.0% vs same time on .* \(.*400.*\)$/);
    expect(comparisonText({ ...h1, basis: "FULL_DAY" }, "UTC")).toMatch(/^\+40\.0% vs (?!same time).* \(.*400.*\)$/);
    expect(comparisonText({ ...h1, comparison: { state: "NOT_CLOSED", date: "2026-11-15" } }, "UTC")).toMatch(/^No comparison: .* was not closed$/);
    expect(comparisonText({ ...h1, comparison: { state: "NO_COMPARABLE_DAY", date: "2026-11-15" } }, "UTC")).toMatch(/^No comparable day: no sales on /);
    // Slice 1B: a planned closure names its reason and is never a percentage.
    expect(comparisonText({ ...h1, comparison: { state: "PLANNED_CLOSURE", reason: "Diwali", date: "2026-11-15" } }, "UTC")).toMatch(/^No comparison: .* was a planned closure \(Diwali\)$/);
  });

  it("trailing average: the average and its sample, or insufficient data with the count", () => {
    expect(trailingText(h1)).toMatch(/average to this time .*300.* \(3 closed days\)/);
    expect(trailingText({ ...h1, basis: "FULL_DAY" })).toMatch(/^4-week same-day average .*300/);
    expect(trailingText({ ...h1, trailing: { state: "INSUFFICIENT_DATA", eligible: 2, excluded: [], dates: [] } })).toBe("4-week average: insufficient data (2 of 3 closed days needed)");
  });

  it("incomplete data: any figure that cannot be stated in full", () => {
    expect(hasIncompleteData(full())).toBe(false);
    expect(hasIncompleteData(full({ h2: { ...full().h2, state: "PARTIAL" } }))).toBe(true);
    expect(hasIncompleteData(full({ h1: { ...h1, comparison: { state: "NOT_CLOSED", date: "2026-11-15" } } }))).toBe(true);
    // Slice 1B: a planned closure is a known reason, not missing data.
    expect(hasIncompleteData(full({ h1: { ...h1, comparison: { state: "PLANNED_CLOSURE", reason: "Diwali", date: "2026-11-15" } } }))).toBe(false);
  });
});
