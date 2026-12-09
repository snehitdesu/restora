// @vitest-environment jsdom
/**
 * UX fix list 2026-11-25, batch 2: refusals and errors in words people can act on, loading placeholders shaped like
 * the content (no layout jump), helpful empty tables, and ready-made first campaigns.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, describeError, forbiddenMessage, waitPhrase } from "@/lib/api/client";
import { LoadingState } from "@/components/ui/States";
import { DataTable } from "@/components/ui/Table";
import { EMPTY_HINTS } from "@/components/ui/emptyHints";
import { CampaignsScreen, CAMPAIGN_TEMPLATES } from "@/features/backoffice/growthCampaigns";
import { state, installFetch, teardown, renderAs } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/customers/campaigns" }));

describe("messages", () => {
  it("a missing permission is named in words, with who can change it", () => {
    expect(forbiddenMessage('Missing permission "menu.view"')).toBe("Your role can't do this: “See the menu”. Ask the Owner to allow it in Settings › Roles & permissions.");
    expect(describeError(new ApiError(403, "ForbiddenError", 'Missing permission "payment.take" for outlet abc'))).toMatch(/^Your role can't do this: “/);
    // Other refusals keep the server's own explanation.
    expect(forbiddenMessage("Only the Owner can do that")).toBe("Only the Owner can do that");
    expect(forbiddenMessage("")).toMatch(/Ask the Owner/);
  });

  it("waits are said the way a person would", () => {
    expect(waitPhrase(1)).toBe("in 1 second");
    expect(waitPhrase(45)).toBe("in 45 seconds");
    expect(waitPhrase(120)).toBe("in 2 minutes");
    expect(waitPhrase(undefined)).toBe("in 60 seconds");
  });

  it("network, sign-out and server errors say what to do", () => {
    expect(describeError(new ApiError(0, "NetworkError", "x"))).toBe("Can't reach RESTORA. Check the internet or Wi-Fi, then try again.");
    expect(describeError(new ApiError(401, "UnauthorizedError", "x"))).toBe("You've been signed out. Sign in again to carry on.");
  });
});

describe("loading and empty", () => {
  afterEach(cleanup);

  it("loading shows placeholder lines and is announced, without a spinner", () => {
    const { container } = render(<LoadingState label="Loading menu…" />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading menu…");
    expect(container.querySelectorAll(".skeleton").length).toBeGreaterThanOrEqual(5);
    expect(container.querySelector(".animate-spin")).toBeNull();
  });

  it("an empty table loading shows placeholder rows; an empty table without its own hint says what it holds", () => {
    const cols = [{ key: "n", header: "Name", cell: (r: { n: string }) => r.n }];
    const { container, rerender } = render(<DataTable label="Menu items" rows={[]} rowKey={(r) => r.n} loading columns={cols} />);
    expect(container.querySelectorAll(".skeleton")).toHaveLength(5);
    rerender(<DataTable label="Menu items" rows={[]} rowKey={(r) => r.n} columns={cols} empty="No menu items" />);
    expect(screen.getByText("No menu items")).toBeInTheDocument();
    expect(screen.getByText(EMPTY_HINTS["Menu items"])).toBeInTheDocument();
    // A screen's own hint wins; an unknown table gets none.
    rerender(<DataTable label="Menu items" rows={[]} rowKey={(r) => r.n} columns={cols} emptyHint="Own hint" />);
    expect(screen.getByText("Own hint")).toBeInTheDocument();
    rerender(<DataTable label="Something else" rows={[]} rowKey={(r) => r.n} columns={cols} />);
    expect(screen.queryByText(/clear the search/)).toBeNull();
  });
});

describe("first campaign", () => {
  beforeEach(installFetch);
  afterEach(teardown);

  it("an empty Campaigns screen offers ready messages that open filled in", async () => {
    state.routes = {
      "GET /api/growth/campaigns": () => [],
      "GET /api/growth/whatsapp-today": () => ({ dailyLimit: 50, sentLast24h: 0, quietHours: { now: false, start: 21, end: 9 }, items: [], done: [] }),
      "GET /api/growth/tiers": () => [],
      "GET /api/growth/coupons": () => [],
      "POST /api/growth/campaigns/preview": () => ({ matching: 4, optedInOnChannel: 9, sample: [] }),
    };
    renderAs(<CampaignsScreen />, ["growth.view", "growth.manage", "customer.view", "customer.manage"]);
    const t = CAMPAIGN_TEMPLATES[1];
    await userEvent.click(await screen.findByRole("button", { name: t.name }));
    const dlg = await screen.findByRole("dialog", { name: "New campaign" });
    expect(within(dlg).getByLabelText(/^Name/)).toHaveValue(t.name);
    expect(within(dlg).getByLabelText(/^Message/)).toHaveValue(t.body);
    expect(within(dlg).getByLabelText("Last visit over … days ago")).toHaveValue(30);
  });
});
