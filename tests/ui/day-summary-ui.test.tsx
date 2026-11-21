// @vitest-environment jsdom
/** Reports -> Day summary (Owner 2026-11-22): figures on screen; "Print on receipt printer" prints silently. */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DaySummaryScreen, type DaySummaryView } from "@/features/backoffice/daySummary";
import { fail, installFetch, OUT_A, posts, renderAs, setValue, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/reports/day-summary" }));
beforeEach(installFetch);
afterEach(teardown);

const VIEW: DaySummaryView = {
  outlet: { id: OUT_A, name: "Andheri", address: null }, businessDate: "2026-11-22", generatedAt: "2026-11-22T18:00:00Z",
  sales: { orders: 2, covers: 3, grossSales: 240, discounts: 0, refunds: 21, refundsExTax: 20, netSales: 220, taxes: 12, revenue: 231 },
  categories: [{ category: "Mains", netSales: 200 }, { category: "Drinks", netSales: 20 }],
  taxes: [{ ratePct: 5, cgst: 6, sgst: 6, igst: 0, unclassified: 0, total: 12 }],
  payments: [{ method: "CASH", count: 1, collected: 231, refunded: 0, net: 231 }],
  paymentsTotal: 231, metrics: { sales: 2, averageSale: 120, people: 3, averagePerPerson: 80 },
  open: { orders: 1, total: 105, paid: 0, balance: 105 }, complimentary: { bills: 0, value: 0 }, cancelled: { orders: 1, value: 21 },
  channels: [{ channel: "DINE_IN", orders: 1, netAmount: 220 }],
};
const GET = "GET /api/analytics/day-summary";
const PRINT = "POST /api/print/reports/day-summary";

describe("Day summary screen", () => {
  it("shows the day's figures by section", async () => {
    state.routes = { [GET]: () => VIEW };
    renderAs(<DaySummaryScreen />, ["reports.view"]);
    expect(await screen.findByText("Net sales (ex-tax)")).toBeInTheDocument();
    for (const s of ["Net sales by category", "Tax summary", "Payment summary", "Sale metrics", "CGST 2.5%", "Mains", "Open order balance", "Cancelled orders"]) expect(screen.getByText(s)).toBeInTheDocument();
  });

  it("a different business day asks for that day", async () => {
    state.routes = { [GET]: (c) => ({ ...VIEW, businessDate: c.query.get("businessDate")! }) };
    renderAs(<DaySummaryScreen />, ["reports.view"]);
    await screen.findByText("Net sales (ex-tax)");
    setValue(screen.getByLabelText("Business day"), "2026-11-20");
    await waitFor(() => expect(state.calls.some((c) => c.path === "/api/analytics/day-summary" && c.query.get("businessDate") === "2026-11-20")).toBe(true));
  });

  it("Print on receipt printer sends the outlet and day to the printer, with no browser dialog", async () => {
    state.routes = { [GET]: () => VIEW, [PRINT]: () => ({ status: "QUEUED", lastError: null }) };
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    renderAs(<DaySummaryScreen />, ["reports.view"]);
    await screen.findByText("Net sales (ex-tax)");
    await userEvent.click(screen.getByRole("button", { name: /Print on receipt printer/ }));
    await waitFor(() => expect(posts().find((c) => c.path === "/api/print/reports/day-summary")?.body).toMatchObject({ outletId: OUT_A }));
    expect(print).not.toHaveBeenCalled();
  });

  it("no receipt printer: says so and offers printing from the browser", async () => {
    state.routes = { [GET]: () => VIEW, [PRINT]: () => fail(422, "ValidationError", "No receipt printer is set up at this outlet") };
    renderAs(<DaySummaryScreen />, ["reports.view"]);
    await screen.findByText("Net sales (ex-tax)");
    await userEvent.click(screen.getByRole("button", { name: /Print on receipt printer/ }));
    expect(await screen.findByText(/No receipt printer is set up at this outlet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Print from this browser" })).toBeInTheDocument();
  });
});
