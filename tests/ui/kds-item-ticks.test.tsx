// @vitest-environment jsdom
/**
 * Roadmap G-11 on the board: while a ticket is being prepared each dish has a large tick button (pressed state, words
 * not only colour), the card says "n of m done" without counting cancelled dishes, and a tick is sent to the server and
 * the board refreshed. Before cooking starts there is nothing to tick.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "@/components/ui/Toast";
import { KitchenScreen } from "@/features/kitchen/components/KitchenScreen";
import { TicketCard } from "@/features/kitchen/components/TicketCard";
import { itemProgress, type KdsTicket } from "@/features/kitchen/kds";
import { state, installFetch, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/kitchen" }));
beforeEach(installFetch);
afterEach(teardown);

const line = (id: string, name: string, status: string) => ({ id, name, qty: "1", status, notes: null, orderItem: { menuItemId: null, notes: null, modifiers: [] } });
const ticket = (status: KdsTicket["status"], items = [line("i1", "Dosa", "READY"), line("i2", "Idli", "PREPARING"), line("i3", "Lassi", "CANCELLED")]): KdsTicket => ({
  id: "k1", number: 4, status, createdAt: new Date(Date.now() - 60000).toISOString(), orderId: "cmorder00000k1", station: null,
  order: { id: "cmorder00000k1", channel: "DINE_IN", source: "POS", covers: 2, notes: null, createdAt: "", table: { code: "T2" } },
  items,
});

describe("ticking dishes on a ticket", () => {
  it("progress leaves cancelled dishes out", () => {
    expect(itemProgress(ticket("PREPARING"))).toEqual({ done: 1, total: 2 });
  });

  it("while cooking: a tick per live dish with its state in words, and the count", async () => {
    const onToggleItem = vi.fn();
    render(<TicketCard ticket={ticket("PREPARING")} now={Date.now()} pending={false} canUpdate onAction={() => undefined} onToggleItem={onToggleItem} />);
    const card = screen.getByRole("article", { name: /KOT 4,/ });
    expect(within(card).getByTestId("kot-progress")).toHaveTextContent("1 of 2 done");
    const dosa = within(card).getByRole("button", { name: "Dosa: done. Tap to mark not done" });
    expect(dosa).toHaveAttribute("aria-pressed", "true");
    const idli = within(card).getByRole("button", { name: "Mark Idli done" });
    expect(idli).toHaveAttribute("aria-pressed", "false");
    expect(within(card).queryByRole("button", { name: /Lassi/ })).toBeNull();
    expect(card).toHaveTextContent("Cancelled");
    await userEvent.click(idli);
    await userEvent.click(dosa);
    expect(onToggleItem.mock.calls).toEqual([["i2", true], ["i1", false]]);
  });

  it("before cooking starts, on a ready ticket, or without the permission there is nothing to tick", () => {
    const { rerender } = render(<TicketCard ticket={ticket("ACCEPTED")} now={Date.now()} pending={false} canUpdate onAction={() => undefined} onToggleItem={() => undefined} />);
    expect(screen.queryByRole("button", { name: /Mark .* done/ })).toBeNull();
    expect(screen.queryByTestId("kot-progress")).toBeNull();
    rerender(<TicketCard ticket={ticket("READY")} now={Date.now()} pending={false} canUpdate onAction={() => undefined} onToggleItem={() => undefined} />);
    expect(screen.queryByRole("button", { name: /done/ })).toBeNull();
    rerender(<TicketCard ticket={ticket("PREPARING")} now={Date.now()} pending={false} canUpdate={false} onAction={() => undefined} onToggleItem={() => undefined} />);
    expect(screen.queryByRole("button", { name: /Mark Idli done/ })).toBeNull();
  });

  it("the board sends the tick and refreshes", async () => {
    let board = [ticket("PREPARING")];
    state.routes = {
      "GET /api/kitchen/stations": () => [],
      "GET /api/kitchen/kots": () => board,
      "POST /api/kitchen/kots/k1/items/i2/done": () => {
        board = [ticket("READY", [line("i1", "Dosa", "READY"), line("i2", "Idli", "READY"), line("i3", "Lassi", "CANCELLED")])];
        return { ticketStatus: "READY" };
      },
    };
    render(<ToastProvider><KitchenScreen outletId="out1" canUpdate /></ToastProvider>);
    await userEvent.click(await screen.findByRole("button", { name: "Mark Idli done" }));
    const post = state.calls.find((c) => c.method === "POST" && c.path === "/api/kitchen/kots/k1/items/i2/done")!;
    expect(post.body).toEqual({ done: true });
    await waitFor(() => expect(screen.getByRole("button", { name: "Served" })).toBeInTheDocument());
  });
});
