// @vitest-environment jsdom
/** Settings → Operating calendar (Owner Dashboard Slice 1B). */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OperatingCalendarScreen, CLOSURES_PATH, addedMessage } from "@/features/backoffice/operatingCalendar";
import { installFetch, OUT_A, posts, renderAs, setValue, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/settings/closures" }));
beforeEach(installFetch);
afterEach(teardown);

const ROWS = [
  { id: "c1", date: "2020-01-26", reason: "Republic Day", createdAt: "2020-01-01T00:00:00Z" },
  { id: "c2", date: "2099-12-25", reason: "Christmas", createdAt: "2026-11-22T00:00:00Z" },
];

describe("Operating calendar screen", () => {
  it("lists upcoming and earlier closures separately, with their reasons", async () => {
    state.routes = { [`GET ${CLOSURES_PATH}`]: () => ROWS };
    renderAs(<OperatingCalendarScreen />, ["outlet.manage"]);
    const upcoming = await screen.findByRole("table", { name: "Upcoming closures" });
    expect(within(upcoming).getByText("Christmas")).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "Earlier closures" })).getByText("Republic Day")).toBeInTheDocument();
    expect(state.calls[0].query.get("outletId")).toBe(OUT_A);
  });

  it("adds a range with its reason and reports what happened", async () => {
    state.routes = { [`GET ${CLOSURES_PATH}`]: () => [], [`POST ${CLOSURES_PATH}`]: () => ({ added: [{}, {}], alreadyClosed: ["2099-01-03"] }) };
    renderAs(<OperatingCalendarScreen />, ["outlet.manage"]);
    await userEvent.click(await screen.findByRole("button", { name: /Add closure/ }));
    const dialog = await screen.findByRole("dialog");
    setValue(within(dialog).getByLabelText(/^From/), "2099-01-01");
    setValue(within(dialog).getByLabelText(/^To/), "2099-01-03");
    await userEvent.type(within(dialog).getByLabelText(/^Reason/), "Renovation");
    await userEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(posts()[0].body).toEqual({ outletId: OUT_A, from: "2099-01-01", to: "2099-01-03", reason: "Renovation" }));
    expect(await screen.findByText("Added 2 days; 1 was already closed")).toBeInTheDocument();
  });

  it("removing asks first, then sends one DELETE for that closure and reloads", async () => {
    let listed = ROWS;
    state.routes = { [`GET ${CLOSURES_PATH}`]: () => listed, [`DELETE ${CLOSURES_PATH}/c2`]: () => { listed = [ROWS[0]]; return { removed: "2099-12-25" }; } };
    renderAs(<OperatingCalendarScreen />, ["outlet.manage"]);
    const upcoming = await screen.findByRole("table", { name: "Upcoming closures" });
    await userEvent.click(within(upcoming).getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("dialog", { name: /Remove the closure on/ });
    expect(posts()).toHaveLength(0); // nothing sent before confirming
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(posts()).toEqual([expect.objectContaining({ method: "DELETE", path: `${CLOSURES_PATH}/c2` })]));
    await waitFor(() => expect(screen.queryByText("Christmas")).not.toBeInTheDocument());
  });

  it("without outlet.manage (owner view only): reads, but no add or remove", async () => {
    state.routes = { [`GET ${CLOSURES_PATH}`]: () => ROWS };
    renderAs(<OperatingCalendarScreen />, ["dashboard.owner"]);
    await screen.findByText("Christmas");
    expect(screen.queryByRole("button", { name: /Add closure/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Remove" })).not.toBeInTheDocument();
  });

  it("the result message covers every case", () => {
    expect(addedMessage({ added: [{}], alreadyClosed: [] })).toBe("Added 1 day");
    expect(addedMessage({ added: [], alreadyClosed: ["a"] })).toBe("That day was already closed");
    expect(addedMessage({ added: [], alreadyClosed: ["a", "b", "c"] })).toBe("All 3 days were already closed");
  });
});
