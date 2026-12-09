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

  it("offline billing: shows Off, turns on after asking, and shows the series and unsent bills", async () => {
    const OFF = { enabled: false, series: null, lastSyncAt: null, pending: 0, offlineSince: null };
    state.routes = {
      [`GET ${PRINT_STATIONS_PATH}`]: () => ({ enabled: true, stations: [{ ...ROW, offline: OFF }] }),
      [`POST ${PRINT_STATIONS_PATH}/s1/offline`]: () => ({ ...ROW, offline: { ...OFF, enabled: true, series: "CT1" } }),
    };
    renderAs(<PrintStationsSection />, ["org.manage"]);
    const table = await screen.findByRole("table", { name: "Print stations" });
    expect(within(table).getByText("Off")).toBeInTheDocument();
    await userEvent.click(within(table).getByRole("button", { name: "Turn on offline" }));
    const confirm = await screen.findByRole("dialog", { name: /Turn on offline billing on Counter till/ });
    expect(within(confirm).getByText(/CT1\/2627\/00001/)).toBeInTheDocument();
    expect(posts()).toHaveLength(0);
    await userEvent.click(within(confirm).getByRole("button", { name: "Turn on" }));
    await waitFor(() => expect(posts()).toEqual([expect.objectContaining({ method: "POST", path: `${PRINT_STATIONS_PATH}/s1/offline`, body: { enabled: true } })]));
  });

  it("a counter that is offline with unsent bills says so", async () => {
    state.routes = {
      [`GET ${PRINT_STATIONS_PATH}`]: () => ({ enabled: true, stations: [{ ...ROW, offline: { enabled: true, series: "CT2", lastSyncAt: null, pending: 3, offlineSince: "2026-12-10T08:35:00Z" } }] }),
    };
    renderAs(<PrintStationsSection />, ["org.manage"]);
    const table = await screen.findByRole("table", { name: "Print stations" });
    expect(within(table).getByText("Series CT2")).toBeInTheDocument();
    expect(within(table).getByText("3 bill(s) not sent yet")).toBeInTheDocument();
    expect(within(table).getByText(/Offline since/)).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "Turn off offline" })).toBeInTheDocument();
  });

  it("a counter holding refused bills: the Owner records the stuck invoice number as cancelled, with a reason", async () => {
    state.routes = {
      [`GET ${PRINT_STATIONS_PATH}`]: () => ({ enabled: true, stations: [{ ...ROW, offline: { enabled: true, series: "CT1", lastSyncAt: null, pending: 2, offlineSince: "2026-12-10T08:35:00Z" } }] }),
      [`POST ${PRINT_STATIONS_PATH}/s1/skip-invoice`]: () => ({ number: "CT1/2627/00012", cancelled: true }),
    };
    renderAs(<PrintStationsSection />, ["org.manage"]);
    const table = await screen.findByRole("table", { name: "Print stations" });
    await userEvent.click(within(table).getByRole("button", { name: "Record invoice number as cancelled" }));
    const dialog = await screen.findByRole("dialog", { name: /as cancelled/ });
    await userEvent.type(within(dialog).getByLabelText(/^Invoice number/), "ct1/2627/00012");
    await userEvent.type(within(dialog).getByLabelText(/^Reason/), "bill did not add up on the counter");
    await userEvent.click(within(dialog).getByRole("button", { name: "Record as cancelled" }));
    await waitFor(() => expect(posts()).toEqual([expect.objectContaining({ path: `${PRINT_STATIONS_PATH}/s1/skip-invoice`, body: { number: "CT1/2627/00012", reason: "bill did not add up on the counter" } })]));
  });
});
