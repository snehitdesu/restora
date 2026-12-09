// @vitest-environment jsdom
/**
 * UX plan 3.4: the POS menu's "Popular" tab lists the outlet's most-sold dishes, most sold first, right after "All";
 * there is no such tab until the outlet has sales, and search narrows it like any other tab.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MenuPanel } from "@/features/pos/components/MenuPanel";
import type { MenuItemDTO } from "@/features/pos/types";

afterEach(cleanup);

const item = (id: string, name: string, categoryId: string): MenuItemDTO =>
  ({
    id, name, description: null, price: 100, effectivePrice: 100, taxPct: 5, station: "KITCHEN", isVeg: true, active: true, offered: true, soldOut: false, effectiveSoldOut: false,
    categoryId, category: { id: categoryId, name: categoryId === "c-main" ? "Mains" : "Drinks", sortOrder: categoryId === "c-main" ? 1 : 2 }, variants: [], modifierGroups: [],
  }) as unknown as MenuItemDTO;
const items = [item("i-dosa", "Masala Dosa", "c-main"), item("i-tea", "Masala Tea", "c-drink"), item("i-idli", "Idli", "c-main")];
const grid = () => screen.getAllByRole("listitem").map((li) => within(li).getByRole("button").getAttribute("aria-label")?.split(",")[0]);

describe("POS menu: Popular tab", () => {
  it("comes right after All and lists the outlet's most-sold dishes in order, skipping ones not on this menu", async () => {
    render(<MenuPanel items={items} onPick={vi.fn()} popular={["i-tea", "i-gone", "i-dosa"]} />);
    const tabs = within(screen.getByRole("tablist", { name: "Categories" })).getAllByRole("tab").map((t) => t.textContent);
    expect(tabs).toEqual(["All", "Popular", "Mains", "Drinks"]);
    await userEvent.click(screen.getByRole("tab", { name: "Popular" }));
    expect(grid()).toEqual(["Masala Tea", "Masala Dosa"]);
    await userEvent.type(screen.getByPlaceholderText(/Search menu/), "dosa");
    expect(grid()).toEqual(["Masala Dosa"]);
  });

  it("is not offered before the outlet has sales", () => {
    render(<MenuPanel items={items} onPick={vi.fn()} />);
    expect(screen.queryByRole("tab", { name: "Popular" })).toBeNull();
  });
});
