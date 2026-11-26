// @vitest-environment jsdom
/** Settings → Terminals → Print stations (Option A step 3). */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PrintStationsSection, PRINT_STATIONS_PATH } from "@/features/backoffice/printStations";
import { installFetch, OUT_A, posts, renderAs, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/settings/terminals" }));
beforeEach(installFetch);
afterEach(teardown);

const TOKEN = "f".repeat(64);
const ROW = { id: "s1", outletId: OUT_A, name: "Counter till", createdAt: "2026-11-23T05:00:00Z", lastSeenAt: null, revoked: false };

describe("Print stations section", () => {
  it("is not shown on a server without stations (RESTORA Desktop) or to someone without org.manage", async () => {
    state.routes = { [`GET ${PRINT_STATIONS_PATH}`]: () => ({ enabled: false, stations: [] }) };
    const { unmount } = renderAs(<PrintStationsSection />, ["org.manage"]);
    await waitFor(() => expect(state.calls.length).toBeGreaterThan(0));
    expect(screen.queryByText("Print stations")).not.toBeInTheDocument();
    unmount();
    state.calls.length = 0;
    renderAs(<PrintStationsSection />, ["outlet.manage"]);
    expect(screen.queryByText("Print stations")).not.toBeInTheDocument();
    expect(state.calls).toHaveLength(0);
  });

  it("lists stations; creating shows the token once, then it is gone", async () => {
    state.routes = {
      [`GET ${PRINT_STATIONS_PATH}`]: () => ({ enabled: true, stations: [ROW] }),
      [`POST ${PRINT_STATIONS_PATH}`]: () => ({ station: { ...ROW, id: "s2", name: "Bar" }, token: TOKEN }),
    };
    renderAs(<PrintStationsSection />, ["org.manage"]);
    const table = await screen.findByRole("table", { name: "Print stations" });
    expect(within(table).getByText("Counter till")).toBeInTheDocument();
    expect(within(table).getByText("Not yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Add print station/ }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.type(within(dialog).getByLabelText(/^Station name/), "Bar");
    await userEvent.click(within(dialog).getByRole("button", { name: "Create" }));
    await waitFor(() => expect(posts()[0].body).toEqual({ outletId: OUT_A, name: "Bar" }));
    const tokenDialog = await screen.findByRole("dialog", { name: /Token for Bar/ });
    expect(within(tokenDialog).getByLabelText("Print station token")).toHaveTextContent(TOKEN);
    await userEvent.click(within(tokenDialog).getByRole("button", { name: /Done, I have copied it/ }));
    await waitFor(() => expect(screen.queryByText(TOKEN)).not.toBeInTheDocument());
  });

  it("revoking asks first, then sends one request for that station", async () => {
    state.routes = { [`GET ${PRINT_STATIONS_PATH}`]: () => ({ enabled: true, stations: [ROW] }), [`POST ${PRINT_STATIONS_PATH}/s1/revoke`]: () => ({ ...ROW, revoked: true }) };
    renderAs(<PrintStationsSection />, ["org.manage"]);
    const table = await screen.findByRole("table", { name: "Print stations" });
    await userEvent.click(within(table).getByRole("button", { name: "Revoke" }));
    const confirm = await screen.findByRole("dialog", { name: /Revoke Counter till/ });
    expect(posts()).toHaveLength(0);
    await userEvent.click(within(confirm).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(posts()).toEqual([expect.objectContaining({ method: "POST", path: `${PRINT_STATIONS_PATH}/s1/revoke` })]));
  });
});
