// @vitest-environment jsdom
/**
 * Roadmap G-40: the path to a first bill on the setup screen. Each step is read from what exists; open steps link to
 * where they are done; once the first bill is paid the screen says how long it took after sign-up.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, it, expect, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FirstBillPath, sinceText, type SetupStatus } from "@/features/backoffice/setup";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/setup" }));

const status = (over: Partial<SetupStatus> = {}): SetupStatus => ({ setupCompleted: false, menuItems: 0, recipes: 0, approvedRecipes: 0, draftRecipes: 0, openingStockLines: 0, people: 1, tables: 0, printers: 0, firstBillAt: null, startedAt: "2026-12-09T04:00:00.000Z", ...over });
afterEach(cleanup);
const step = (key: string) => document.querySelector(`[data-step="${key}"]`) as HTMLElement;

describe("the first-bill path", () => {
  it("a new restaurant sees four open steps, each with where to do it", async () => {
    const onMenu = vi.fn();
    render(<FirstBillPath status={status()} onMenu={onMenu} />);
    expect(screen.getByTestId("first-bill-summary")).toHaveTextContent("0 of 4 done · about 10 minutes from a menu to a bill");
    await userEvent.click(within(step("menu")).getByRole("button", { name: "Open menu step" }));
    expect(onMenu).toHaveBeenCalled();
    expect(within(step("tables")).getByRole("link", { name: "Floors & tables" })).toHaveAttribute("href", "/tables");
    expect(within(step("printer")).getByRole("link", { name: "Printers" })).toHaveAttribute("href", "/settings/printers");
    expect(within(step("bill")).getByRole("link", { name: "Open POS" })).toHaveAttribute("href", "/pos");
  });

  it("done steps say so and lose their action; after the first bill it says how long it took", () => {
    const { rerender } = render(<FirstBillPath status={status({ menuItems: 12, printers: 1 })} onMenu={() => undefined} />);
    expect(step("menu")).toHaveAttribute("data-done", "true");
    expect(within(step("menu")).queryByRole("button")).toBeNull();
    expect(step("tables")).toHaveAttribute("data-done", "false");
    expect(screen.getByTestId("first-bill-summary")).toHaveTextContent("2 of 4 done");
    rerender(<FirstBillPath status={status({ menuItems: 12, printers: 1, firstBillAt: "2026-12-09T04:09:30.000Z" })} onMenu={() => undefined} />);
    expect(screen.getByTestId("first-bill-summary")).toHaveTextContent("First bill taken 10 minutes after sign-up");
  });

  it("says minutes, hours or days", () => {
    expect(sinceText("2026-12-09T04:00:00Z", "2026-12-09T04:01:00Z")).toBe("1 minute");
    expect(sinceText("2026-12-09T04:00:00Z", "2026-12-09T09:00:00Z")).toBe("5 hours");
    expect(sinceText("2026-12-01T04:00:00Z", "2026-12-09T04:00:00Z")).toBe("8 days");
  });
});
