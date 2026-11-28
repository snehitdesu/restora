// @vitest-environment jsdom
/**
 * Shared-till PIN login UI (docs/staff-pin-login.md, WS07). The lock screen lists staff by name and role (never
 * e-mail), posts the chosen person + PIN to /api/auth/pin/switch, wipes the PIN after every attempt and sends the
 * browser on; an un-enrolled browser is sent to the password sign-in. The discount dialog turns the server's
 * DISCOUNT_LIMIT refusal into an in-place manager approval that retries with the one-shot token, and only on a terminal.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installFetch, teardown, state, fail, posts, renderAs } from "./harness";
import { PinLockScreen } from "@/features/pos/components/PinLockScreen";
import { LockTerminalButton } from "@/features/pos/components/LockTerminalButton";
import { DiscountDialog } from "@/features/pos/components/DiscountDialog";
import { SentItemDialog } from "@/features/pos/components/SentItemDialog";
import { TerminalsScreen } from "@/features/backoffice/terminals";
import { ToastProvider } from "@/components/ui/Toast";
import type { OrderDTO } from "@/features/pos/types";

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/pos" }));

beforeEach(() => { installFetch(); router.replace.mockClear(); });
afterEach(teardown);

const TERMINAL = { id: "t1", name: "Counter till", outletId: "out-a" };
const PROFILES = [
  { id: "u-asha", name: "Asha", roles: ["CASHIER"], locked: false },
  { id: "u-meera", name: "Meera", roles: ["MANAGER"], locked: false },
  { id: "u-ravi", name: "Ravi", roles: ["CASHIER"], locked: true },
];

describe("lock screen", () => {
  it("an un-enrolled browser is told so and offered the password sign-in; nothing else is fetched", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: null });
    render(<PinLockScreen next="/pos" />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/not set up as a till/);
    expect(screen.getByRole("link", { name: "Sign in with your password" })).toHaveAttribute("href", "/login?password=1&next=%2Fpos");
    expect(state.calls.map((c) => c.path)).toEqual(["/api/auth/pin/terminal"]);
  });

  it("lists this outlet's staff by name and role only, and a correct PIN signs in and moves on", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: TERMINAL });
    state.routes["GET /api/auth/pin/profiles"] = () => ({ terminal: TERMINAL, profiles: PROFILES });
    state.routes["POST /api/auth/pin/switch"] = () => ({ user: { id: "u-asha", name: "Asha" }, expiresAt: new Date().toISOString(), terminal: TERMINAL });
    render(<PinLockScreen next="/pos" />);
    const list = await screen.findByRole("list", { name: "Staff" });
    expect(within(list).getAllByRole("button")).toHaveLength(3);
    expect(within(list).getByText("Manager")).toBeInTheDocument();
    expect(within(list).getByText(/Cashier · locked/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/@/); // no e-mail anywhere on the lock screen

    await userEvent.click(within(list).getByRole("button", { name: /Asha/ }));
    expect(screen.getByText(/Unlocking as/)).toHaveTextContent("Asha");
    const unlock = screen.getByRole("button", { name: "Unlock" });
    expect(unlock).toBeDisabled(); // nothing typed yet
    for (const d of ["4", "8", "1", "5"]) await userEvent.click(screen.getByRole("button", { name: d }));
    expect(screen.getByLabelText("PIN")).toHaveValue("4815");
    await userEvent.click(unlock);

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/pos"));
    const sw = posts().find((c) => c.path === "/api/auth/pin/switch");
    expect(sw?.body).toEqual({ userId: "u-asha", pin: "4815" });
  });

  it("a wrong PIN shows the server's uniform message, clears the field and re-reads who is locked", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: TERMINAL });
    let listed = 0;
    state.routes["GET /api/auth/pin/profiles"] = () => { listed++; return { terminal: TERMINAL, profiles: PROFILES }; };
    state.routes["POST /api/auth/pin/switch"] = () => fail(401, "UnauthorizedError", "PIN incorrect");
    render(<PinLockScreen />);
    await userEvent.click(await screen.findByRole("button", { name: /Meera/ }));
    await userEvent.type(screen.getByLabelText("PIN"), "9999{enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("PIN incorrect");
    expect(screen.getByLabelText("PIN")).toHaveValue("");
    await waitFor(() => expect(listed).toBe(2));
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("a locked person is warned before typing; a 429 says how long to wait", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: TERMINAL });
    state.routes["GET /api/auth/pin/profiles"] = () => ({ terminal: TERMINAL, profiles: PROFILES });
    state.routes["POST /api/auth/pin/switch"] = () => new Response(JSON.stringify({ ok: false, error: { code: "RateLimitedError", message: "Too many" } }), { status: 429, headers: { "retry-after": "42" } });
    render(<PinLockScreen />);
    await userEvent.click(await screen.findByRole("button", { name: /Ravi/ }));
    expect(screen.getByText(/locked after too many wrong tries/)).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("PIN"), "1234{enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again in 42s");
  });

  it("the keypad only ever accepts digits, up to the maximum length", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: TERMINAL });
    state.routes["GET /api/auth/pin/profiles"] = () => ({ terminal: TERMINAL, profiles: PROFILES });
    render(<PinLockScreen />);
    await userEvent.click(await screen.findByRole("button", { name: /Asha/ }));
    await userEvent.type(screen.getByLabelText("PIN"), "12ab34567890");
    expect(screen.getByLabelText("PIN")).toHaveValue("12345678");
    await userEvent.click(screen.getByRole("button", { name: "Backspace" }));
    expect(screen.getByLabelText("PIN")).toHaveValue("1234567");
    await userEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(screen.getByLabelText("PIN")).toHaveValue("");
  });
});

describe("Lock button on the POS", () => {
  it("is absent on an un-enrolled browser", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: null });
    render(<LockTerminalButton />);
    await waitFor(() => expect(state.calls).toHaveLength(1));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("on a terminal it ends the session and shows the lock screen", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: TERMINAL });
    state.routes["POST /api/auth/pin/lock"] = () => ({ locked: true });
    render(<LockTerminalButton />);
    await userEvent.click(await screen.findByRole("button", { name: /Lock/ }));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith("/lock?next=%2Fpos"));
    expect(posts().map((c) => c.path)).toEqual(["/api/auth/pin/lock"]);
  });
});

const order: OrderDTO = {
  id: "o-1", outletId: "out-a", channel: "DINE_IN", status: "SENT", tableId: null, customerId: null, covers: 2, notes: null,
  subtotal: "1000", discount: "0", tax: "50", total: "1050", createdAt: new Date().toISOString(), items: [], kots: [],
};
const LIMIT = { code: "DISCOUNT_LIMIT", discountPct: "10.00", limitPct: 5, approvalScope: "order.discount", targetId: "o-1" };

function discountDialog(onChanged = vi.fn(async () => undefined), onClose = vi.fn()) {
  render(<ToastProvider><DiscountDialog order={order} coupons={false} onClose={onClose} onChanged={onChanged} /></ToastProvider>);
  return { onChanged, onClose };
}

describe("discount above the cashier's limit", () => {
  it("off a terminal: the limit is explained and the cashier is told to call a manager; no approval UI", async () => {
    state.routes["POST /api/orders/o-1/discount"] = () => fail(403, "ForbiddenError", "Discount of 10.00% is above your limit of 5%", LIMIT);
    state.routes["GET /api/auth/pin/profiles"] = () => fail(401, "UnauthorizedError", "This device is not an enrolled terminal");
    const { onClose } = discountDialog();
    await userEvent.clear(screen.getByLabelText("Discount amount (₹)"));
    await userEvent.type(screen.getByLabelText("Discount amount (₹)"), "100");
    await userEvent.selectOptions(screen.getByLabelText(/Why/), "CUSTOMER_COMPLAINT"); // a reason is required on every discount
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    const notice = await screen.findByTestId("discount-limit");
    expect(notice).toHaveTextContent("10.0% is above your limit of 5%");
    expect(notice).toHaveTextContent("Ask a manager to apply it from their own sign-in");
    expect(screen.queryByTestId("discount-approval")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("on a terminal: a manager approves with their PIN and the discount is retried once with the token", async () => {
    const discountCalls: unknown[] = [];
    state.routes["POST /api/orders/o-1/discount"] = (c) => {
      discountCalls.push(c.body);
      return c.body.approvalToken === "tok-1" ? { ...order, discount: "100" } : fail(403, "ForbiddenError", "Discount of 10.00% is above your limit of 5%", LIMIT);
    };
    state.routes["GET /api/auth/pin/profiles"] = () => ({ terminal: TERMINAL, profiles: PROFILES });
    state.routes["POST /api/auth/pin/approve"] = () => ({ token: "tok-1", scope: "order.discount", targetId: "o-1", approver: { id: "u-meera", name: "Meera" }, expiresAt: new Date().toISOString() });
    const { onChanged, onClose } = discountDialog();
    await userEvent.clear(screen.getByLabelText("Discount amount (₹)"));
    await userEvent.type(screen.getByLabelText("Discount amount (₹)"), "100");
    await userEvent.selectOptions(screen.getByLabelText(/Why/), "CUSTOMER_COMPLAINT"); // a reason is required on every discount
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));

    const panel = await screen.findByTestId("discount-approval");
    expect(panel).toHaveTextContent("A manager can approve it here with their PIN");
    await userEvent.click(within(panel).getByRole("button", { name: /Meera/ }));
    await userEvent.type(screen.getByLabelText("Meera's PIN"), "7391");
    await userEvent.click(screen.getByRole("button", { name: "Unlock" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const approve = posts().find((c) => c.path === "/api/auth/pin/approve");
    expect(approve?.body).toEqual({ approverId: "u-meera", pin: "7391", scope: "order.discount", targetId: "o-1" });
    expect(discountCalls).toEqual([{ amount: 100, reason: "CUSTOMER_COMPLAINT" }, { amount: 100, reason: "CUSTOMER_COMPLAINT", approvalToken: "tok-1" }]);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("a wrong manager PIN is reported and nothing is applied", async () => {
    state.routes["POST /api/orders/o-1/discount"] = () => fail(403, "ForbiddenError", "Discount of 10.00% is above your limit of 5%", LIMIT);
    state.routes["GET /api/auth/pin/profiles"] = () => ({ terminal: TERMINAL, profiles: PROFILES });
    state.routes["POST /api/auth/pin/approve"] = () => fail(401, "UnauthorizedError", "PIN incorrect");
    const { onChanged, onClose } = discountDialog();
    await userEvent.clear(screen.getByLabelText("Discount amount (₹)"));
    await userEvent.type(screen.getByLabelText("Discount amount (₹)"), "100");
    await userEvent.selectOptions(screen.getByLabelText(/Why/), "CUSTOMER_COMPLAINT"); // a reason is required on every discount
    await userEvent.click(screen.getByRole("button", { name: "Apply" }));
    await userEvent.click(within(await screen.findByTestId("discount-approval")).getByRole("button", { name: /Meera/ }));
    await userEvent.type(screen.getByLabelText("Meera's PIN"), "0000{enter}");
    await waitFor(() => expect(screen.getAllByRole("alert").some((a) => /PIN incorrect/.test(a.textContent ?? ""))).toBe(true));
    expect(screen.getByLabelText("Meera's PIN")).toHaveValue("");
    expect(posts().filter((c) => c.path === "/api/orders/o-1/discount")).toHaveLength(1);
    expect(onChanged).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("Settings → Terminals", () => {
  it("lists the outlet's terminals, marks this device, and enrols from the device with a name", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: TERMINAL });
    const rows = [{ ...TERMINAL, enrolledById: "u1", lastSeenAt: null, revokedAt: null, createdAt: "2026-10-01T10:00:00Z" }, { id: "t2", outletId: "out-a", name: "Bar", enrolledById: "u1", lastSeenAt: "2026-10-20T10:00:00Z", revokedAt: "2026-10-21T10:00:00Z", createdAt: "2026-10-01T10:00:00Z" }];
    state.routes["GET /api/auth/pin/terminals"] = () => rows;
    state.routes["POST /api/auth/pin/terminals"] = () => ({ terminal: { id: "t3", outletId: "out-a", name: "Kitchen screen", enrolledById: "u1", lastSeenAt: null, revokedAt: null, createdAt: new Date().toISOString() } });
    renderAs(<TerminalsScreen />, ["outlet.manage"]);
    const table = await screen.findByRole("table", { name: "Terminals" });
    expect(within(table).getByText("This device")).toBeInTheDocument();
    expect(within(table).getByText(/^Revoked/)).toBeInTheDocument();
    expect(within(table).getAllByRole("button", { name: "Revoke" })).toHaveLength(1); // only the active one

    await userEvent.click(screen.getByRole("button", { name: /Enrol this device/ }));
    await userEvent.type(screen.getByLabelText(/Terminal name/), "Kitchen screen");
    await userEvent.click(screen.getByRole("button", { name: "Enrol" }));
    await waitFor(() => expect(posts().find((c) => c.path === "/api/auth/pin/terminals")?.body).toEqual({ outletId: "out-a", name: "Kitchen screen" }));
  });

  it("without outlet.manage the page is read-only", async () => {
    state.routes["GET /api/auth/pin/terminal"] = () => ({ terminal: null });
    state.routes["GET /api/auth/pin/terminals"] = () => [];
    renderAs(<TerminalsScreen />, ["payment.take"]);
    expect(await screen.findByText(/not a terminal/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Enrol this device/ })).not.toBeInTheDocument();
  });
});

const sentItem = { id: "it-1", name: "Paneer Tikka", qty: "1", unitPrice: "260", lineTotal: "260", discount: "0", notes: null, modifiers: [] } as unknown as OrderDTO["items"][number];
const NEED = { code: "APPROVAL_REQUIRED", approvalScope: "order.cancel_sent", targetId: "it-1" };

function sentDialog(onChanged = vi.fn(async () => undefined), onClose = vi.fn()) {
  render(<ToastProvider><SentItemDialog item={sentItem} onClose={onClose} onChanged={onChanged} /></ToastProvider>);
  return { onChanged, onClose };
}

describe("remove an item before cooking", () => {
  it("a manager gives a reason and it is removed in one request", async () => {
    state.routes["POST /api/orders/items/it-1/cancel-sent"] = () => ({ id: "o-1" });
    const { onChanged, onClose } = sentDialog();
    const remove = screen.getByRole("button", { name: "Remove item" });
    expect(remove).toBeDisabled(); // no reason yet
    await userEvent.type(screen.getByLabelText(/Reason/), "Guest changed their mind");
    await userEvent.click(remove);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posts().filter((c) => c.path === "/api/orders/items/it-1/cancel-sent").map((c) => c.body)).toEqual([{ reason: "Guest changed their mind" }]);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("at the till the server asks for a manager: the PIN approval is used once and the request is retried with the token", async () => {
    const calls: unknown[] = [];
    state.routes["POST /api/orders/items/it-1/cancel-sent"] = (c) => {
      calls.push(c.body);
      return c.body.approvalToken === "tok-9" ? { id: "o-1" } : fail(403, "ForbiddenError", "Removing an item that was sent to the kitchen needs a manager.", NEED);
    };
    state.routes["GET /api/auth/pin/profiles"] = () => ({ terminal: TERMINAL, profiles: PROFILES });
    state.routes["POST /api/auth/pin/approve"] = () => ({ token: "tok-9", scope: "order.cancel_sent", targetId: "it-1", approver: { id: "u-meera", name: "Meera" }, expiresAt: new Date().toISOString() });
    const { onChanged, onClose } = sentDialog();
    await userEvent.type(screen.getByLabelText(/Reason/), "Guest left");
    await userEvent.click(screen.getByRole("button", { name: "Remove item" }));
    const panel = await screen.findByTestId("sent-item-approval");
    await userEvent.click(within(panel).getByRole("button", { name: /Meera/ }));
    await userEvent.type(screen.getByLabelText("Meera's PIN"), "7391");
    await userEvent.click(screen.getByRole("button", { name: "Unlock" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(posts().find((c) => c.path === "/api/auth/pin/approve")?.body).toEqual({ approverId: "u-meera", pin: "7391", scope: "order.cancel_sent", targetId: "it-1" });
    expect(calls).toEqual([{ reason: "Guest left" }, { reason: "Guest left", approvalToken: "tok-9" }]);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("off a terminal the cashier is told to ask a manager, and nothing is removed", async () => {
    state.routes["POST /api/orders/items/it-1/cancel-sent"] = () => fail(403, "ForbiddenError", "Removing an item that was sent to the kitchen needs a manager.", NEED);
    state.routes["GET /api/auth/pin/profiles"] = () => fail(401, "UnauthorizedError", "This device is not an enrolled terminal");
    const { onClose } = sentDialog();
    await userEvent.type(screen.getByLabelText(/Reason/), "Guest left");
    await userEvent.click(screen.getByRole("button", { name: "Remove item" }));
    expect(await screen.findByText(/Ask a manager to remove it from their own sign-in/)).toBeInTheDocument();
    expect(screen.queryByTestId("sent-item-approval")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows the server's reason when the kitchen has already started the item", async () => {
    state.routes["POST /api/orders/items/it-1/cancel-sent"] = () => fail(422, "ValidationError", "The kitchen has already started or finished this item.");
    const { onClose } = sentDialog();
    await userEvent.type(screen.getByLabelText(/Reason/), "Guest left");
    await userEvent.click(screen.getByRole("button", { name: "Remove item" }));
    expect(await screen.findByText(/kitchen has already started/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
