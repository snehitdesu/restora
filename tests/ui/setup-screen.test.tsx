// @vitest-environment jsdom
/**
 * Must-do (support): the setup screen a new owner lands on shows how far they are, lets them leave with Finish later
 * (the dashboard keeps the open items), and imports a menu from a CSV file with a template and a preview.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MENU_TEMPLATE_CSV, SetupScreen, parseCsvRows, setupProgress, type SetupStatus } from "@/features/backoffice/setup";
import { installFetch, posts, renderAs, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => "/setup",
  useSearchParams: () => new URLSearchParams("next=/pos"),
}));
beforeEach(installFetch);
afterEach(teardown);

const fresh: SetupStatus = { setupCompleted: false, menuItems: 0, recipes: 0, approvedRecipes: 0, draftRecipes: 0, openingStockLines: 0, people: 1 };

describe("setup progress and CSV reading", () => {
  it("counts the four steps; staff counts once someone besides the owner is active", () => {
    expect(setupProgress(fresh).done).toBe(0);
    expect(setupProgress({ ...fresh, menuItems: 12, approvedRecipes: 1, people: 2 })).toMatchObject({ menu: true, recipes: true, stock: false, staff: true, done: 3 });
  });

  it("reads quoted fields with commas and doubled quotes, and skips blank lines", () => {
    expect(parseCsvRows('a,b\r\n"x, y","say ""hi"""\n\n1,2')).toEqual([["a", "b"], ["x, y", 'say "hi"'], ["1", "2"]]);
    expect(parseCsvRows(MENU_TEMPLATE_CSV)[2][4]).toBe("Served with raita, salan");
  });
});

describe("setup screen", () => {
  it("shows the progress, imports a menu from an uploaded CSV with a preview first", async () => {
    let imported = false;
    state.routes = {
      "GET /api/setup/status": () => (imported ? { ...fresh, menuItems: 2 } : fresh),
      "POST /api/setup/menu/validate": () => ({ summary: { total: 2, valid: 2, invalid: 0 }, invalid: [], duplicates: [] }),
      "POST /api/setup/menu/import": () => { imported = true; return { categoriesCreated: 2, categoriesReused: 0, itemsCreated: 2 }; },
    };
    const user = userEvent.setup();
    renderAs(<SetupScreen />, ["org.manage"]);
    expect(await screen.findByText("0 of 4 steps done")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Setup progress" })).toHaveAttribute("aria-valuenow", "0");
    expect(screen.getByRole("link", { name: "Download the template" })).toHaveAttribute("download", "restora-menu-template.csv");

    await user.upload(screen.getByLabelText("Upload a menu CSV file"), new File([MENU_TEMPLATE_CSV], "menu.csv", { type: "text/csv" }));
    await waitFor(() => expect((screen.getByLabelText(/^Menu CSV/) as HTMLTextAreaElement).value).toContain("Chicken Biryani"));
    await user.click(screen.getByRole("button", { name: "Check" }));
    const preview = await screen.findByRole("table", { name: "Menu preview" });
    expect(within(preview).getByText("Chicken Biryani")).toBeInTheDocument();
    expect(within(preview).getByText("220")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Import menu" }));
    expect(await screen.findByText("1 of 4 steps done")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /1\. Menu ✓/ })).toBeInTheDocument();
  });

  it("Finish later leaves setup for the page the owner was going to", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    state.routes = { "GET /api/setup/status": () => fresh, "POST /api/setup/complete": () => ({ setupCompleted: true }) };
    renderAs(<SetupScreen />, ["org.manage"]);
    await userEvent.click(await screen.findByRole("button", { name: "Finish later" }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith("/pos"));
    expect(posts().map((p) => p.path)).toContain("/api/setup/complete");
  });
});
