// @vitest-environment jsdom
/**
 * UX plan §5: the kitchen board shows one button per station with what is still to cook there; choosing a station shows
 * only its tickets (the board asks the server for that station).
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "@/components/ui/Toast";
import { KitchenScreen } from "@/features/kitchen/components/KitchenScreen";
import { state, installFetch, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/kitchen" }));
beforeEach(() => {
  installFetch();
  vi.stubGlobal("EventSource", undefined);
});
afterEach(() => {
  teardown();
  vi.unstubAllGlobals();
});

describe("station buttons", () => {
  it("each station shows what is still to cook; choosing one asks for its tickets only", async () => {
    state.routes = {
      "GET /api/kitchen/stations": () => [{ id: "g", name: "Grill", kind: "KITCHEN" }, { id: "b", name: "Bar", kind: "BAR" }],
      "GET /api/kitchen/kots": () => [],
      "GET /api/kitchen/prep-times": () => ({ dishes: [] }),
      "GET /api/kitchen/station-counts": () => ({ total: 5, byStation: { g: 3, none: 1, b: 1 } }),
    };
    render(<ToastProvider><KitchenScreen outletId="out1" canUpdate /></ToastProvider>);
    expect(await screen.findByTestId("station-count-g")).toHaveTextContent("3 to cook");
    expect(screen.getByTestId("station-count-all")).toHaveTextContent("5 to cook");
    expect(screen.getByRole("button", { name: /^All stations/ })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: /^Grill/ }));
    expect(screen.getByRole("button", { name: /^Grill/ })).toHaveAttribute("aria-pressed", "true");
    await waitFor(() => expect(state.calls.some((c) => c.path === "/api/kitchen/kots" && c.query.get("stationId") === "g")).toBe(true));
  });
});
