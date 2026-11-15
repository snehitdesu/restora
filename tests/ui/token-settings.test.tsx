// @vitest-environment jsdom
/**
 * Settings › Outlets › Tokens (features/backoffice/admin.tsx TokenSettingsDialog): presets and a custom range are sent
 * as typed; an invalid range is not sent; a 409 about held numbers outside a smaller range asks before applying
 * (confirmShrink); the held tokens can be released. The server decides; the screen only asks.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { state, installFetch, teardown, renderAs, OUT_A, posts, fail } from "./harness";
import { OutletsScreen, type TokenSettingsView } from "@/features/backoffice/admin";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/" }));

beforeEach(() => installFetch());
afterEach(teardown);

const outletRow = { id: OUT_A, code: "A1", name: "Andheri", address: null, gstin: null, phone: null, currency: "INR", timezone: "Asia/Kolkata", openTime: null, closeTime: null, active: true, tokenPrefix: "T" };
const presets = [{ min: 1, max: 20 }, { min: 1, max: 30 }, { min: 1, max: 50 }];
const daily: TokenSettingsView = { mode: "DAILY", prefix: "T", range: null, next: null, held: [], presets, defaultRange: { min: 1, max: 30 } };
const cyclic = (over: Partial<TokenSettingsView> = {}): TokenSettingsView => ({ ...daily, mode: "CYCLIC", range: { min: 1, max: 30 }, next: 4, held: [{ number: 3, since: "2026-11-15T10:00:00Z", orders: [{ id: "ord-1", token: "T3", status: "PAID", createdAt: "2026-11-15T10:00:00Z" }] }], ...over });

async function openTokens() {
  renderAs(<OutletsScreen />, ["outlet.manage"]);
  await userEvent.click(await screen.findByRole("button", { name: "Tokens" }));
  return screen.findByRole("dialog", { name: /Order tokens/ });
}

describe("token settings dialog", () => {
  it("switches from daily to a preset range and sends exactly that", async () => {
    let current = daily;
    state.routes = {
      "GET /api/master/outlets": () => [outletRow],
      [`GET /api/master/outlets/${OUT_A}/tokens`]: () => current,
      [`PATCH /api/master/outlets/${OUT_A}/tokens`]: (c) => (current = cyclic({ range: { min: c.body.min, max: c.body.max }, held: [] })),
    };
    const dialog = await openTokens();
    expect(within(dialog).getByRole("radio", { name: /Daily/ })).toBeChecked();
    await userEvent.click(within(dialog).getByRole("radio", { name: /Cyclic range/ }));
    await userEvent.click(within(dialog).getByRole("button", { name: "1–50" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toMatchObject({ method: "PATCH", body: { mode: "CYCLIC", min: 1, max: 50 } });
    expect(await within(dialog).findByText(/next token/)).toBeInTheDocument();
  });

  it("an invalid custom range is explained and never sent", async () => {
    state.routes = { "GET /api/master/outlets": () => [outletRow], [`GET /api/master/outlets/${OUT_A}/tokens`]: () => cyclic() };
    const dialog = await openTokens();
    const last = within(dialog).getByLabelText("Last token");
    await userEvent.clear(last);
    await userEvent.type(last, "0");
    expect(within(dialog).getByRole("alert")).toHaveTextContent(/greater/);
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    expect(posts()).toHaveLength(0);
  });

  it("a shrink refused for held numbers asks first, then resends with confirmShrink", async () => {
    state.routes = {
      "GET /api/master/outlets": () => [outletRow],
      [`GET /api/master/outlets/${OUT_A}/tokens`]: () => cyclic(),
      [`PATCH /api/master/outlets/${OUT_A}/tokens`]: (c) => (c.body.confirmShrink ? cyclic({ range: { min: 1, max: 2 } }) : fail(409, "ConflictError", "Tokens 3 are in use outside 1–2. Confirm to apply the new range")),
    };
    const dialog = await openTokens();
    const last = within(dialog).getByLabelText("Last token");
    await userEvent.clear(last);
    await userEvent.type(last, "2");
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    const ask = await screen.findByRole("dialog", { name: /outside the new range/ });
    expect(ask).toHaveTextContent("Tokens 3 are in use outside 1–2");
    await userEvent.click(within(ask).getByRole("button", { name: "Apply anyway" }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1].body).toEqual({ mode: "CYCLIC", min: 1, max: 2, confirmShrink: true });
  });

  it("shows the next token and held ones; a held token is released through the order", async () => {
    state.routes = {
      "GET /api/master/outlets": () => [outletRow],
      [`GET /api/master/outlets/${OUT_A}/tokens`]: () => cyclic(),
      "POST /api/orders/ord-1/token/release": () => ({ orderId: "ord-1", released: "T3" }),
    };
    const dialog = await openTokens();
    const inUse = within(dialog).getByRole("region", { name: "Tokens in use" });
    expect(inUse).toHaveTextContent("next token T4");
    expect(inUse).toHaveTextContent("T3");
    await userEvent.click(within(inUse).getByRole("button", { name: "Release" }));
    const confirm = await screen.findByRole("dialog", { name: "Release token T3?" });
    await userEvent.click(within(confirm).getByRole("button", { name: "Release" }));
    await waitFor(() => expect(posts().some((c) => c.path === "/api/orders/ord-1/token/release")).toBe(true));
  });
});
