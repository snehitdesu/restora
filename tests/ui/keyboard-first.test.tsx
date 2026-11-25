// @vitest-environment jsdom
/**
 * UX fix list 2026-11-25, batch 3: Ctrl+K also finds pages and offers quick actions; Ctrl+Enter saves any form; arrow
 * keys move through table rows; screen choices live in the address; one-click printing does not print again on
 * refresh.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SearchPalette, matchPages } from "@/components/layout/SearchPalette";
import { FormDialog } from "@/components/ui/Form";
import { DataTable } from "@/components/ui/Table";
import { useQueryState } from "@/lib/hooks/useQueryState";
import { AutoPrint } from "@/features/billing/AutoPrint";
import { METHOD_KEYS } from "@/features/pos/paymentMath";
import { NAV_ITEMS } from "@/lib/nav";
import { state, installFetch, teardown } from "./harness";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/dashboard" }));

beforeEach(() => { installFetch(); push.mockClear(); window.history.replaceState(null, "", "/"); });
afterEach(() => { teardown(); cleanup(); });

describe("Ctrl+K", () => {
  const pages = NAV_ITEMS.filter((p) => ["/pos", "/settings/roles", "/settings/printers", "/reports/day-summary", "/staff"].includes(p.href));

  it("matches pages by name or description, best first; nothing for blank input", () => {
    expect(matchPages(pages, "roles").map((p) => p.href)[0]).toBe("/settings/roles");
    expect(matchPages(pages, "print").map((p) => p.href)[0]).toBe("/settings/printers");
    expect(matchPages(pages, "  ")).toEqual([]);
    expect(matchPages(pages, "nothing-like-this")).toEqual([]);
  });

  it("opens on quick actions the login can use, finds pages from the first letter, Enter opens", async () => {
    state.routes = { "GET /api/search": () => ({ groups: [] }) };
    render(<SearchPalette pages={pages} />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const dlg = await screen.findByRole("dialog", { name: "Search" });
    const quick = within(dlg).getByRole("group", { name: "Quick actions" });
    expect(within(quick).getByText("New order at the POS")).toBeInTheDocument();
    expect(within(quick).queryByText("Kitchen display")).toBeNull(); // not in this login's pages
    await userEvent.type(within(dlg).getByRole("combobox"), "r");
    expect(within(dlg).getByRole("group", { name: "Pages" })).toHaveTextContent("Roles & permissions");
    await userEvent.type(within(dlg).getByRole("combobox"), "oles{Enter}");
    expect(push).toHaveBeenCalledWith("/settings/roles");
  });
});

describe("forms and tables", () => {
  it("Ctrl+Enter in any field saves the form", async () => {
    const onSubmit = vi.fn(async () => ({}));
    render(<FormDialog open onClose={() => {}} title="Edit" onSubmit={onSubmit} onDone={() => {}}><input aria-label="Name" defaultValue="x" /></FormDialog>);
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter", ctrlKey: true });
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1));
  });

  it("arrow keys move between clickable rows; Enter opens the focused one", () => {
    const open = vi.fn();
    render(<DataTable label="Rows" rows={[{ n: "a" }, { n: "b" }]} rowKey={(r) => r.n} onRowClick={open} columns={[{ key: "n", header: "N", cell: (r) => r.n }]} />);
    const rows = screen.getAllByRole("row").slice(1);
    rows[0].focus();
    fireEvent.keyDown(rows[0], { key: "ArrowDown" });
    expect(rows[1]).toHaveFocus();
    fireEvent.keyDown(rows[1], { key: "ArrowUp" });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[0], { key: "Enter" });
    expect(open).toHaveBeenCalledWith({ n: "a" });
  });

  it("payment methods have one key each", () => {
    expect(METHOD_KEYS).toEqual({ CASH: "C", CARD: "D", UPI: "U", WALLET: "W" });
  });
});

describe("the address", () => {
  it("keeps a screen choice, leaves the default out, ignores unknown values", () => {
    window.history.replaceState(null, "", "/settings/roles?role=CASHIER&x=1");
    const { result } = renderHook(() => useQueryState("role", "MANAGER", ["MANAGER", "CASHIER"]));
    expect(result.current[0]).toBe("CASHIER");
    act(() => result.current[1]("MANAGER"));
    expect(window.location.search).toBe("?x=1");
    act(() => result.current[1]("CASHIER"));
    expect(window.location.search).toBe("?x=1&role=CASHIER");
    window.history.replaceState(null, "", "/settings/roles?role=HACKER");
    const other = renderHook(() => useQueryState("role", "MANAGER", ["MANAGER", "CASHIER"]));
    expect(other.result.current[0]).toBe("MANAGER");
  });

  it("one-click printing removes print=1 from the address, so Refresh does not print again", () => {
    vi.useFakeTimers();
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    window.history.replaceState(null, "", "/pos/bill/o1?print=1&back=pos");
    render(<AutoPrint back="pos" />);
    expect(window.location.search).toBe("?back=pos");
    vi.advanceTimersByTime(400);
    expect(print).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });
});
