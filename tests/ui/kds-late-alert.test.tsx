// @vitest-environment jsdom
/**
 * Roadmap G-12 on the board: a ticket that turns late sounds the late chime once (never on opening the board or for
 * tickets it already knew were late), and a late ticket offers "Tell the manager", which posts once and then says so.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "@/components/ui/Toast";
import { KitchenScreen } from "@/features/kitchen/components/KitchenScreen";
import { TicketCard } from "@/features/kitchen/components/TicketCard";
import { newlyLate, type KdsTicket } from "@/features/kitchen/kds";
import { playChime } from "@/lib/sound";
import { state, installFetch, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/kitchen" }));
vi.mock("@/lib/sound", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/sound")>()), playChime: vi.fn(() => true) }));
beforeEach(() => {
  installFetch();
  vi.mocked(playChime).mockClear();
});
afterEach(teardown);

const minsAgo = (m: number) => new Date(Date.now() - m * 60000).toISOString();
const ticket = (id: string, number: number, waitedMin: number, status: KdsTicket["status"] = "PREPARING"): KdsTicket => ({
  id, number, status, createdAt: minsAgo(waitedMin), orderId: `cmorder${id}00000`, station: { id: "s1", name: "Main" },
  order: { id: `cmorder${id}00000`, channel: "DINE_IN", source: "POS", covers: 2, notes: null, createdAt: "", table: { code: "T3" } },
  items: [{ id: `${id}-i1`, name: "Dosa", qty: "1", status: "PREPARING", notes: null, orderItem: { menuItemId: null, notes: null, modifiers: [] } }],
});
const lateChimes = () => vi.mocked(playChime).mock.calls.filter(([k]) => k === "lateTicket").length;

describe("which tickets have just become late", () => {
  it("the first look learns silently; later only tickets that turned late since are fresh; ready food never is", () => {
    const now = Date.now();
    const first = newlyLate(null, [ticket("a", 1, 25), ticket("b", 2, 3)], now);
    expect(first.fresh).toEqual([]);
    expect([...first.announced]).toEqual(["a"]);
    const second = newlyLate(first.announced, [ticket("a", 1, 26), ticket("b", 2, 21), ticket("c", 3, 30, "READY")], now);
    expect(second.fresh).toEqual(["b"]);
    expect(newlyLate(second.announced, [ticket("a", 1, 27), ticket("b", 2, 22)], now).fresh).toEqual([]);
  });
});

describe("the board", () => {
  it("does not chime for tickets already late on opening; chimes once when another turns late", async () => {
    let board = [ticket("a", 1, 25)];
    state.routes = {
      "GET /api/kitchen/stations": () => [],
      "GET /api/kitchen/kots": () => board,
      "POST /api/kitchen/kots/a/late-alert": () => ({ told: true, alreadyTold: false }),
      "POST /api/kitchen/kots/a/status": () => ({}),
    };
    render(<ToastProvider><KitchenScreen outletId="out1" canUpdate /></ToastProvider>);
    await screen.findByRole("article", { name: /KOT 1,/ });
    expect(lateChimes()).toBe(0);
    board = [ticket("a", 1, 25), ticket("b", 2, 22), ticket("c", 3, 21)];
    // Any action refreshes the board.
    await userEvent.click(within(screen.getByRole("article", { name: /KOT 1,/ })).getByRole("button", { name: "Ready" }));
    await screen.findByRole("article", { name: /KOT 3,/ });
    await waitFor(() => expect(lateChimes()).toBe(1)); // two tickets turned late: one chime
  });

  it("'Tell the manager' on a late ticket posts once, then says the manager was told", async () => {
    state.routes = {
      "GET /api/kitchen/stations": () => [],
      "GET /api/kitchen/kots": () => [ticket("a", 1, 25), ticket("b", 2, 2)],
      "POST /api/kitchen/kots/a/late-alert": () => ({ told: true, alreadyTold: false }),
    };
    render(<ToastProvider><KitchenScreen outletId="out1" canUpdate /></ToastProvider>);
    const late = await screen.findByRole("article", { name: /KOT 1,/ });
    expect(within(screen.getByRole("article", { name: /KOT 2,/ })).queryByRole("button", { name: "Tell the manager" })).toBeNull();
    await userEvent.click(within(late).getByRole("button", { name: "Tell the manager" }));
    expect(await within(late).findByRole("button", { name: "Manager told" })).toBeDisabled();
    expect(state.calls.filter((c) => c.method === "POST" && c.path === "/api/kitchen/kots/a/late-alert")).toHaveLength(1);
  });

  it("a board that cannot update tickets offers no button", () => {
    render(<TicketCard ticket={ticket("a", 1, 25)} now={Date.now()} pending={false} canUpdate={false} onAction={() => undefined} onTellManager={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Tell the manager" })).toBeNull();
  });
});
