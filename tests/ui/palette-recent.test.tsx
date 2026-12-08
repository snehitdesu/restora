// @vitest-environment jsdom
/**
 * UX plan §1.3: the search palette offers the last screens this person opened (kept in this browser only), before the
 * quick actions; never the page they are on, never a page they can no longer open.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, within, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RECENT_MAX, SearchPalette, rememberPage } from "@/components/layout/SearchPalette";
import type { NavItem } from "@/lib/nav";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/dashboard" }));
const page = (href: string, label: string): NavItem => ({ href, label, icon: "list", permission: "order.view", section: "Operations", description: `${label} page` }) as NavItem;
const pages = [page("/dashboard", "Dashboard"), page("/menu", "Menu items"), page("/reports", "Reports"), page("/pos", "POS")];

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe("recent screens", () => {
  it("the page just opened goes first, repeats move up, and the list stays short", () => {
    expect(rememberPage(["/a", "/b"], "/c")).toEqual(["/c", "/a", "/b"]);
    expect(rememberPage(["/a", "/b", "/c"], "/b")).toEqual(["/b", "/a", "/c"]);
    expect(rememberPage(["/1", "/2", "/3", "/4", "/5"], "/6")).toHaveLength(RECENT_MAX);
  });

  it("opening a page of the navigation remembers it; the palette offers the others first", async () => {
    localStorage.setItem("restora.palette.recent", JSON.stringify(["/reports", "/gone", "/menu"]));
    render(<SearchPalette pages={pages} />);
    // Being on /dashboard put it first in the list.
    expect(JSON.parse(localStorage.getItem("restora.palette.recent")!)[0]).toBe("/dashboard");
    await userEvent.click(screen.getByRole("button", { name: /Search/ }));
    const recent = screen.getByRole("group", { name: "Recent" });
    expect(within(recent).getAllByRole("option").map((o) => o.textContent)).toEqual(["ReportsReports page", "Menu itemsMenu items page"]);
    expect(screen.getAllByRole("group").map((g) => g.getAttribute("aria-label"))).toEqual(["Recent", "Quick actions"]);
  });

  it("with nothing recent, only the quick actions are offered", async () => {
    render(<SearchPalette pages={[page("/pos", "POS")]} />);
    await userEvent.click(screen.getByRole("button", { name: /Search/ }));
    expect(screen.queryByRole("group", { name: "Recent" })).toBeNull();
    expect(screen.getByRole("group", { name: "Quick actions" })).toBeInTheDocument();
  });
});
