// @vitest-environment jsdom
/** Owner Dashboard Slice 1C: Settings → Sales targets, and the owner view's target strip. */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SalesTargetsScreen, SALES_TARGETS_PATH, parseTarget } from "@/features/backoffice/salesTargets";
import { TargetStrip, paceText } from "@/features/dashboard/OwnerHeadlines";
import { installFetch, OUT_A, renderAs, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/settings/sales-targets" }));
beforeEach(installFetch);
afterEach(teardown);

const patches = () => state.calls.filter((c) => c.method === "PATCH");

describe("Sales targets screen", () => {
  it("loads the weekday targets Monday first and saves only after a change", async () => {
    state.routes = {
      [`GET ${SALES_TARGETS_PATH}`]: () => ({ weekdays: [null, 10000, 10000, 10000, 10000, 20000, 25000], overrides: [{ date: "2099-01-01", amount: 50000 }] }),
      [`PATCH ${SALES_TARGETS_PATH}`]: () => ({ weekdays: [null, 12000, 10000, 10000, 10000, 20000, 25000], overrides: [], changed: 1 }),
    };
    renderAs(<SalesTargetsScreen />, ["dashboard.owner"]);
    const monday = await screen.findByLabelText("Monday");
    await waitFor(() => expect(monday).toHaveValue("10000"));
    expect(screen.getByLabelText("Sunday")).toHaveValue("");
    const save = screen.getByRole("button", { name: "Save weekly targets" });
    expect(save).toBeDisabled();
    expect(within(screen.getByRole("table", { name: "Date targets" })).getByText(/50,000/)).toBeInTheDocument();
    await userEvent.clear(monday);
    await userEvent.type(monday, "12000");
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(patches()[0].body).toEqual({ outletId: OUT_A, weekdays: [null, 12000, 10000, 10000, 10000, 20000, 25000] }));
  });

  it("an invalid amount is explained and blocks saving", async () => {
    state.routes = { [`GET ${SALES_TARGETS_PATH}`]: () => ({ weekdays: [null, null, null, null, null, null, null], overrides: [] }) };
    renderAs(<SalesTargetsScreen />, ["dashboard.owner"]);
    const friday = await screen.findByLabelText("Friday");
    await userEvent.type(friday, "12.345");
    expect(await screen.findByText("Use a whole amount or up to 2 decimals")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save weekly targets" })).toBeDisabled();
  });

  it("parseTarget", () => {
    expect(parseTarget("")).toEqual({ value: null });
    expect(parseTarget(" 12,500.50 ")).toEqual({ value: 12500.5 });
    expect(parseTarget("0")).toHaveProperty("error");
    expect(parseTarget("-1")).toHaveProperty("error");
    expect(parseTarget("abc")).toHaveProperty("error");
  });
});

describe("owner view target strip", () => {
  it("no target: offers to set one, shows no figure", () => {
    render(<TargetStrip target={{ state: "NONE" }} open />);
    expect(screen.getByText(/No sales target for today/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Set daily targets" })).toHaveAttribute("href", "/settings/sales-targets");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
  });

  it("open day part way: progress so far, what is left, where it should be by now, with an accessible bar", () => {
    render(<TargetStrip target={{ state: "SET", source: "WEEKDAY", target: 10000, achieved: 2500, pct: 25, displayPct: 25, remaining: 7500, met: false, pace: { state: "OK", expectedByNow: 2000, dayShare: 0.2, sample: 3, ahead: 500 } }} open />);
    expect(screen.getByText(/Expected by now .*2,000.* · .*500.* ahead \(from 3 earlier same weekdays\)/)).toBeInTheDocument();
    expect(screen.getByTestId("pace-marker")).toHaveStyle({ left: "20%" });
    expect(screen.getByText(/25% · .*7,500.* to go/)).toBeInTheDocument();
    expect(screen.getByText(/weekday target/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Net sales against today's target" })).toHaveAttribute("aria-valuenow", "25");
    expect(screen.getByText(/The day is still open/)).toBeInTheDocument();
  });

  it("closed day short, and met (bar capped at 100)", () => {
    const { unmount } = render(<TargetStrip target={{ state: "SET", source: "DATE", target: 10000, achieved: 9000, pct: 90, displayPct: 90, remaining: 1000, met: false, pace: { state: "FINAL" } }} open={false} />);
    expect(screen.getByText(/Day closed .*1,000.* short/)).toBeInTheDocument();
    expect(screen.queryByText(/Expected by now/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("pace-marker")).not.toBeInTheDocument();
    expect(screen.getByText(/set for this date/)).toBeInTheDocument();
    unmount();
    render(<TargetStrip target={{ state: "SET", source: "WEEKDAY", target: 10000, achieved: 15000, pct: 150, displayPct: 150, remaining: 0, met: true, pace: { state: "INSUFFICIENT_DATA", eligible: 1 } }} open />);
    expect(screen.getByText("Expected by now: not enough history (1 of 3 closed same weekdays needed)")).toBeInTheDocument();
    expect(screen.queryByTestId("pace-marker")).not.toBeInTheDocument();
    expect(screen.getByText(/150% · Target met/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
  });

  it("pace wording: behind and exactly on pace", () => {
    expect(paceText({ state: "OK", expectedByNow: 2000, dayShare: 0.2, sample: 4, ahead: -350 })).toMatch(/^Expected by now .*2,000.* · .*350.* behind \(from 4 earlier same weekdays\)$/);
    expect(paceText({ state: "OK", expectedByNow: 2000, dayShare: 0.2, sample: 3, ahead: 0 })).toMatch(/ · on pace /);
    expect(paceText({ state: "FINAL" })).toBeNull();
  });
});
