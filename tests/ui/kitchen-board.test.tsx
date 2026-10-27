// @vitest-environment jsdom
/**
 * Kitchen display (production hardening, Phase F): a ticket that arrives while the board is open is marked "just in" until
 * it is accepted or a minute passes (never the tickets already there when the board opened), and a board that loses the
 * server says so across the whole screen with when it last heard from it, instead of in a small corner note.
 * Presentation only: no ticket status changes here.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "@/components/ui/Toast";
import { KitchenScreen } from "@/features/kitchen/components/KitchenScreen";
import { ARRIVAL_HIGHLIGHT_MS, isJustIn, trackArrivals, type KdsTicket } from "@/features/kitchen/kds";
import { state, installFetch, teardown, fail } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/kitchen" }));
beforeEach(installFetch);
afterEach(teardown);

const ticket = (id: string, number: number, status: KdsTicket["status"] = "NEW"): KdsTicket => ({
  id, number, status, createdAt: new Date().toISOString(), orderId: `cmorder${id}`, station: { id: "s1", name: "Main" },
  order: { id: `cmorder${id}`, channel: "DINE_IN", source: "POS", covers: 2, notes: null, createdAt: "", table: { code: "T3" } },
  items: [{ id: `${id}-i`, name: "Masala Dosa", qty: "1", status: "NEW", notes: null, orderItem: { menuItemId: "m-dosa", notes: null, modifiers: [] } }],
});

describe("arrival tracking", () => {
  it("the first load is what was already there; later tickets are just in until accepted or a minute has passed", () => {
    const t0 = 1_000_000;
    let a = trackArrivals(null, [ticket("a", 1)], t0);
    expect(isJustIn(a, ticket("a", 1), t0)).toBe(false);
    a = trackArrivals(a, [ticket("a", 1), ticket("b", 2)], t0 + 5_000);
    expect(isJustIn(a, ticket("b", 2), t0 + 5_000)).toBe(true);
    expect(isJustIn(a, ticket("a", 1), t0 + 5_000)).toBe(false);
    // Accepted: no longer "just in", and it does not come back if it is seen again.
    a = trackArrivals(a, [ticket("a", 1), ticket("b", 2, "ACCEPTED")], t0 + 10_000);
    expect(isJustIn(a, ticket("b", 2, "ACCEPTED"), t0 + 10_000)).toBe(false);
    // A minute after it arrived the highlight ends, even if nobody has touched it.
    a = trackArrivals(a, [ticket("a", 1), ticket("c", 3)], t0 + 20_000);
    expect(isJustIn(a, ticket("c", 3), t0 + 20_000 + ARRIVAL_HIGHLIGHT_MS - 1)).toBe(true);
    expect(isJustIn(a, ticket("c", 3), t0 + 20_000 + ARRIVAL_HIGHLIGHT_MS)).toBe(false);
    a = trackArrivals(a, [ticket("a", 1), ticket("c", 3)], t0 + 20_000 + ARRIVAL_HIGHLIGHT_MS);
    expect(a.arrivedAt.has("c")).toBe(false);
  });
});

describe("kitchen board", () => {
  const routes = (kots: () => unknown) => ({
    "GET /api/kitchen/stations": () => [{ id: "s1", name: "Main", kind: "KITCHEN" }],
    "GET /api/kitchen/kots": kots,
    "GET /api/kitchen/prep-times": () => ({ dishes: [] }),
  });

  it("marks a ticket that arrives while the board is open, and says how many are just in", async () => {
    let tickets = [ticket("a", 1)];
    state.routes = routes(() => tickets);
    render(<ToastProvider><KitchenScreen outletId="out1" canUpdate /></ToastProvider>);
    const first = await screen.findByRole("article", { name: /KOT 1,/ });
    expect(within(first).queryByTestId("kot-just-in")).toBeNull();
    expect(screen.queryByTestId("kds-just-in")).toBeNull();

    tickets = [ticket("a", 1), ticket("b", 2)];
    const second = await screen.findByRole("article", { name: /KOT 2,/ }, { timeout: 8_000 }); // next poll (every 5 s)
    expect(within(second).getByTestId("kot-just-in")).toHaveTextContent("Just in");
    expect(within(screen.getByRole("article", { name: /KOT 1,/ })).queryByTestId("kot-just-in")).toBeNull();
    expect(screen.getByTestId("kds-just-in")).toHaveTextContent("1 new ticket just in");
    expect(screen.getByTestId("kds-just-in")).toHaveAttribute("role", "status");
  }, 15_000);

  it("a lost connection is announced across the board with when it last updated; Retry now brings it back", async () => {
    let down = false;
    state.routes = routes(() => (down ? fail(503, "Unavailable", "The system is reconnecting to its database — please retry in a moment") : [ticket("a", 1)]));
    render(<ToastProvider><KitchenScreen outletId="out1" canUpdate /></ToastProvider>);
    await screen.findByRole("article", { name: /KOT 1,/ });
    expect(screen.queryByTestId("kds-connection-lost")).toBeNull();

    down = true;
    const alert = await screen.findByTestId("kds-connection-lost", {}, { timeout: 8_000 });
    expect(alert).toHaveAttribute("role", "alert");
    expect(alert).toHaveTextContent("Connection lost");
    expect(alert).toHaveTextContent(/These tickets may be out of date \(last updated 0m ago\)\. New orders will not appear until it is back\. Retrying every 5s\./);
    // The last known tickets stay on the board, and the toolbar keeps the time it last heard from the server.
    expect(screen.getByRole("article", { name: /KOT 1,/ })).toBeInTheDocument();
    expect(screen.getByText(/^Last updated /)).toBeInTheDocument();

    down = false;
    await userEvent.click(within(alert).getByRole("button", { name: "Retry now" }));
    await waitFor(() => expect(screen.queryByTestId("kds-connection-lost")).toBeNull());
    expect(screen.getByText(/^Updated /)).toBeInTheDocument();
  }, 15_000);
});
