// @vitest-environment jsdom
/** Help & support: plain-language checks first, and the support report to copy or download. */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SupportScreen } from "@/features/backoffice/support";
import { gets, installFetch, renderAs, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/settings/support" }));
beforeEach(installFetch);
afterEach(teardown);

describe("Help & support", () => {
  it("a manager sees the checks and can copy the report", async () => {
    state.routes = { "GET /api/system/diagnostics": () => ({ generatedAt: "2026-11-30T13:00:00Z", hints: ["No receipt printer is set up."], printers: { active: 1 } }) };
    const writeText = vi.fn(async () => undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    renderAs(<SupportScreen />, ["outlet.manage"]);
    expect(await screen.findByRole("list", { name: "Checks" })).toHaveTextContent("No receipt printer is set up.");
    expect(screen.getByRole("link", { name: "Open the RESTORA status page" })).toHaveAttribute("href", "https://stats.uptimerobot.com/ftQ2x4pyqG");
    await userEvent.click(screen.getByRole("button", { name: "Copy report" }));
    expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"No receipt printer is set up."'));
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("someone without outlet management is not shown the report", async () => {
    renderAs(<SupportScreen />, ["order.view"]);
    expect(await screen.findByText(/owner or manager can open the support report/)).toBeInTheDocument();
    expect(gets("/api/system/diagnostics")).toHaveLength(0);
  });
});
