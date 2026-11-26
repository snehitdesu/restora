// @vitest-environment jsdom
/**
 * UX fix list 2026-11-25, batch 4: the side menu by job, settings pages on one Settings page, rare tools folded under
 * "More tools", and nothing becoming unreachable (every page keeps its address and its permission).
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NAV_ITEMS, SETTINGS_GROUPS, sideNavCurrent, sideNavParts, visibleNav } from "@/lib/nav";
import { SideNav } from "@/components/layout/SideNav";
import { SettingsHub } from "@/features/settings/SettingsHub";
import { PERMISSIONS } from "@/server/auth/rbac";
import { renderAs } from "./harness";

let pathname = "/dashboard";
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => pathname }));
afterEach(() => { cleanup(); pathname = "/dashboard"; });

const owner = visibleNav(new Set(PERMISSIONS));
const kitchen = visibleNav(new Set(["kot.view", "kot.update", "order.view", "menu.view"]));
const cashier = visibleNav(new Set(["menu.view", "order.view", "order.create", "payment.take", "customer.view"]));

describe("menu structure", () => {
  it("every page keeps an entry: listed, folded, or on the Settings page; sections are named by job", () => {
    const { main, more } = sideNavParts(owner);
    const hub = owner.filter((i) => i.hub);
    expect(main.length + more.length + hub.length).toBe(owner.length);
    expect(hub.map((i) => i.href)).toContain("/settings/roles");
    expect(main.map((i) => i.href)).toContain("/settings");
    expect(main.length).toBeLessThan(owner.length - 25); // the everyday menu is much shorter
    expect(new Set(owner.map((i) => i.section))).toEqual(new Set(["Operations", "Menu", "Stock", "Buying", "Guests & marketing", "People", "Money", "Insights", "Setup"]));
    for (const i of NAV_ITEMS.filter((x) => x.hub)) expect(SETTINGS_GROUPS).toContain(i.hub!.group);
  });

  it("someone with no settings page has no Settings entry; a cashier has one (printers and the cash drawer)", () => {
    expect(kitchen.map((i) => i.href)).not.toContain("/settings");
    expect(cashier.map((i) => i.href)).toContain("/settings");
  });

  it("a settings page highlights Settings; other pages highlight themselves", () => {
    expect(sideNavCurrent("/settings/roles", owner)).toBe("/settings");
    expect(sideNavCurrent("/audit", owner)).toBe("/settings");
    expect(sideNavCurrent("/customers/campaigns/abc", owner)).toBe("/customers/campaigns");
  });
});

describe("side menu", () => {
  it("folds rare tools under More tools, opened on demand or when one of them is open", async () => {
    render(<SideNav items={owner} />);
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(within(nav).queryByRole("link", { name: "Stock matrix" })).toBeNull();
    expect(within(nav).queryByRole("link", { name: "Roles & permissions" })).toBeNull();
    expect(within(nav).getByRole("link", { name: "Settings" })).toBeInTheDocument();
    await userEvent.click(within(nav).getByRole("button", { name: /More tools/ }));
    expect(within(nav).getByRole("link", { name: "Stock matrix" })).toBeInTheDocument();
    cleanup();
    pathname = "/inventory/matrix";
    render(<SideNav items={owner} />);
    expect(screen.getByRole("link", { name: "Stock matrix" })).toHaveAttribute("aria-current", "page");
  });
});

describe("Settings page", () => {
  it("lists, by group, only the settings pages this login may open", () => {
    renderAs(<SettingsHub />, ["outlet.manage", "payment.take"]);
    expect(screen.getByRole("heading", { name: "Devices & printing" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Printers & drawer/ })).toHaveAttribute("href", "/settings/printers");
    expect(screen.queryByRole("link", { name: /Roles & permissions/ })).toBeNull(); // org.manage only
    cleanup();
    renderAs(<SettingsHub />, ["order.create"]);
    expect(screen.getByText(/Your role has no settings to change/)).toBeInTheDocument();
  });
});
