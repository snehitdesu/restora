// @vitest-environment jsdom
/**
 * Optional kitchen display: the outlet switch, the navigation link, and what a QR guest is told
 * (services/kitchenDisplay.ts, domain/orderProgress.ts).
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OutletsScreen } from "@/features/backoffice/admin";
import { NAV_ITEMS, withKitchenDisplay } from "@/lib/nav";
import { FULFILMENT_LABEL, guestFulfilmentLabel, guestTracker } from "@/domain/orderProgress";
import { installFetch, OUT_A, posts, renderAs, state, teardown } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/settings/outlets" }));
beforeEach(installFetch);
afterEach(teardown);

const outletRow = (kdsEnabled: boolean) => ({ id: OUT_A, code: "A1", name: "Andheri", address: null, gstin: null, phone: null, currency: "INR", timezone: "Asia/Kolkata", openTime: null, closeTime: null, active: true, kdsEnabled });

describe("outlet editor: Kitchen display screen", () => {
  it("turning it off sends only kdsEnabled: false and explains printed tickets", async () => {
    state.routes = { "GET /api/master/outlets": () => [outletRow(true)], "PATCH /api/master/outlets/out-a": () => ({}) };
    renderAs(<OutletsScreen />, ["outlet.manage"]);
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    const box = within(dialog).getByRole("checkbox", { name: /Kitchen display screen/ });
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(within(dialog).getByText(/Printed kitchen tickets only/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ kdsEnabled: false });
  });

  it("an outlet without a display shows it unticked, and turning it on sends kdsEnabled: true", async () => {
    state.routes = { "GET /api/master/outlets": () => [outletRow(false)], "PATCH /api/master/outlets/out-a": () => ({}) };
    renderAs(<OutletsScreen />, ["outlet.manage"]);
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const box = within(await screen.findByRole("dialog")).getByRole("checkbox", { name: /Kitchen display screen/ });
    expect(box).not.toBeChecked();
    await userEvent.click(box);
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0].body).toEqual({ kdsEnabled: true });
  });
});

describe("navigation", () => {
  it("hides the Kitchen display link only at an outlet without a display", () => {
    expect(withKitchenDisplay(NAV_ITEMS, true).some((i) => i.href === "/kitchen")).toBe(true);
    const off = withKitchenDisplay(NAV_ITEMS, false);
    expect(off.some((i) => i.href === "/kitchen")).toBe(false);
    expect(off).toHaveLength(NAV_ITEMS.length - 1);
  });
});

describe("QR guest tracker without a kitchen display", () => {
  const order = (status: string, kots: string[]) => ({ status, kots: kots.map((s) => ({ status: s })) });

  it("a prepaid order whose tickets the system closed at payment is 'received', never 'served'", () => {
    expect(guestTracker(order("PAID", ["SERVED"]), false)).toEqual({ step: 0, confirmed: true });
    expect(guestTracker(order("PAID", ["SERVED"]), true)).toEqual({ step: 4, confirmed: true });
    expect(guestFulfilmentLabel("COMPLETED", false)).toBe(FULFILMENT_LABEL.SENT_TO_KITCHEN);
    expect(guestFulfilmentLabel("COMPLETED", true)).toBe(FULFILMENT_LABEL.COMPLETED);
  });

  it("waiting, cancelled and not-yet-sent states are unchanged", () => {
    expect(guestTracker(order("OPEN", []), false)).toEqual({ step: 0, confirmed: false });
    expect(guestTracker(order("CANCELLED", ["CANCELLED"]), false)).toEqual({ step: -1, confirmed: false });
    expect(guestFulfilmentLabel("AWAITING_ACCEPTANCE", false)).toBe(FULFILMENT_LABEL.AWAITING_ACCEPTANCE);
    expect(guestFulfilmentLabel("CANCELLED", false)).toBe(FULFILMENT_LABEL.CANCELLED);
  });
});
