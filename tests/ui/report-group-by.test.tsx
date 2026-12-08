// @vitest-environment jsdom
/**
 * Roadmap G-21: trend reports (sales, purchases, wastage) offer "Group by" day / week / month, with each report's own
 * default (wastage weekly, purchases monthly), and the choice is sent with the request. Other reports have no such filter.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReportsScreen, TREND_REPORTS } from "@/features/backoffice/reports";
import { state, installFetch, teardown, renderAs } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/reports" }));
beforeEach(installFetch);
afterEach(teardown);

const cols = [{ key: "period", header: "Period" }];
const result = (id: string) => ({ report: id, title: id, columns: cols, rows: [{ period: "2026-06-01" }], rowCount: 1, truncated: false, offset: 0, nextOffset: null });
const asked = (id: string) => state.calls.filter((c) => c.path === `/api/reports/${id}`).map((c) => c.query.get("granularity"));

describe("Group by on trend reports", () => {
  it("wastage trend starts weekly; picking Month asks again by month; a plain report has no Group by", async () => {
    expect(TREND_REPORTS).toEqual({ SALES_TREND: "day", PURCHASE_TREND: "month", WASTAGE_TREND: "week" });
    state.routes = {
      "GET /api/reports": () => [{ id: "WASTAGE_TREND", title: "Wastage trend", columns: cols }, { id: "DAILY_SALES", title: "Daily sales", columns: cols }],
      "GET /api/reports/WASTAGE_TREND": () => result("WASTAGE_TREND"),
      "GET /api/reports/DAILY_SALES": () => result("DAILY_SALES"),
    };
    renderAs(<ReportsScreen />, ["reports.view"] as never);
    const groupBy = await screen.findByLabelText("Group by");
    expect(groupBy).toHaveValue("week");
    await waitFor(() => expect(asked("WASTAGE_TREND")).toEqual(["week"]));
    await userEvent.selectOptions(groupBy, "month");
    await waitFor(() => expect(asked("WASTAGE_TREND")).toEqual(["week", "month"]));
    await userEvent.click(screen.getByRole("button", { name: "Daily sales" }));
    await waitFor(() => expect(asked("DAILY_SALES")).toEqual([null]));
    expect(screen.queryByLabelText("Group by")).toBeNull();
  });
});
