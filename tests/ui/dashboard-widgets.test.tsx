// @vitest-environment jsdom
/** Dashboard widgets: compact dismissible alert strips, KPI trend badges, and charts with empty states. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AlertStrip } from "@/components/ui/AlertStrip";
import { MetricCard } from "@/components/ui/Page";
import { BreakdownChart, HourlySalesChart, SalesTrendChart } from "@/components/charts/Charts";
import { compareTrend } from "@/lib/trend";

beforeEach(() => sessionStorage.clear());
afterEach(() => cleanup());

describe("AlertStrip", () => {
  it("is one compact line; details open on demand; the action link is there", async () => {
    render(
      <AlertStrip id="tax" title="Tax is charged, but no GSTIN is set" action={{ href: "/settings/organization", label: "Open organization settings" }}>
        <p>Long explanation</p>
      </AlertStrip>,
    );
    expect(screen.getByRole("status", { name: "Tax is charged, but no GSTIN is set" })).toBeInTheDocument();
    expect(screen.getByText("Long explanation")).not.toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("Long explanation")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open organization settings" })).toHaveAttribute("href", "/settings/organization");
  });

  it("dismiss hides it for this session only (the problem is not fixed by hiding it)", async () => {
    const { unmount } = render(<AlertStrip id="rec" title="Owner account recovery is not fully set up" />);
    await userEvent.click(screen.getByRole("button", { name: "Dismiss: Owner account recovery is not fully set up" }));
    expect(screen.queryByRole("status")).toBeNull();
    unmount();
    render(<AlertStrip id="rec" title="Owner account recovery is not fully set up" />);
    expect(screen.queryByRole("status")).toBeNull(); // same session: stays hidden
    sessionStorage.clear(); // next sign-in / new session
    cleanup();
    render(<AlertStrip id="rec" title="Owner account recovery is not fully set up" />);
    expect(screen.getByRole("status")).toBeInTheDocument();
  });
});

describe("MetricCard trend badge", () => {
  it("shows the change with an arrow and reads it out in words", () => {
    render(<MetricCard label="Net sales today" value="₹11,200.00" icon="wallet" trend={compareTrend(11200, 10000, { higherIsGood: true, vs: "this time yesterday" })} />);
    expect(screen.getByText("+12%")).toBeInTheDocument();
    expect(screen.getByText("12% more than this time yesterday")).toHaveClass("sr-only");
  });
  it("no badge when there is no baseline", () => {
    const { container } = render(<MetricCard label="Net sales today" value="₹500.00" trend={compareTrend(500, 0, { higherIsGood: true, vs: "this time yesterday" })} />);
    expect(container.querySelector("[data-trend]")).toBeNull();
  });
});

describe("charts", () => {
  it("empty data shows an empty state, not a flat line", () => {
    render(<SalesTrendChart points={[{ label: "2026-11-01", value: 0 }]} />);
    expect(screen.getByText("No settled orders in this period")).toBeInTheDocument();
    cleanup();
    render(<HourlySalesChart hours={[]} />);
    expect(screen.getByText("No settled orders yet today")).toBeInTheDocument();
    cleanup();
    render(<BreakdownChart rows={[{ label: "Cash", value: 0 }]} emptyTitle="No payments in this period" />);
    expect(screen.getByText("No payments in this period")).toBeInTheDocument();
  });

  it("every chart carries a plain-language summary for screen readers", () => {
    render(<HourlySalesChart hours={[{ hour: 13, orders: 4, revenue: 1200 }, { hour: 20, orders: 9, revenue: 5400 }]} />);
    expect(screen.getByText(/busiest hour 8pm with ₹5,400\.00 from 9 orders/)).toBeInTheDocument();
    cleanup();
    render(<BreakdownChart rows={[{ label: "Cash", value: 300 }, { label: "Upi", value: 700 }]} valueLabel="Net collected" emptyTitle="x" />);
    expect(screen.getByText(/Upi ₹700\.00 \(70%\), Cash ₹300\.00 \(30%\)/)).toBeInTheDocument();
  });
});
