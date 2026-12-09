// @vitest-environment jsdom
/**
 * Component behaviour in a DOM: POS (menu -> cart -> submit, duplicate-submit
 * protection, idempotent retry), modifiers, payment validation and single
 * payment creation, KDS tickets + transitions, login. The network is a mocked
 * fetch that records every request (URL, method, headers, body).
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, within, waitFor, act, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PosScreen } from "@/features/pos/components/PosScreen";
import { ModifierDialog } from "@/features/pos/components/ModifierDialog";
import { PaymentDialog } from "@/features/pos/components/PaymentDialog";
import { TicketCard } from "@/features/kitchen/components/TicketCard";
import { KitchenScreen } from "@/features/kitchen/components/KitchenScreen";
import { LoginForm, safeNext } from "@/app/login/LoginForm";
import type { MenuItemDTO } from "@/features/pos/types";
import type { KdsTicket } from "@/features/kitchen/kds";
import { ToastProvider } from "@/components/ui/Toast";

/** Same tree the /pos page renders (errors surface as toasts). */
const renderPos = () => render(<ToastProvider><PosScreen outletId="out1" perms={perms} /></ToastProvider>);

const router = { replace: vi.fn(), refresh: vi.fn(), push: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router, usePathname: () => "/pos" }));

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
let calls: Call[] = [];
type Handler = (c: Call) => { status?: number; data?: unknown; error?: { code: string; message: string } } | "network";
let handler: Handler;

const ok = (data: unknown) => ({ data });

beforeEach(() => {
  calls = [];
  sessionStorage.clear(); // each test is a fresh counter tab (the POS keeps an unsent order per tab)
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined };
    calls.push(c);
    const r = handler(c);
    if (r === "network") throw new TypeError("Failed to fetch");
    const status = r.status ?? 200;
    return new Response(JSON.stringify(status < 300 ? { ok: true, data: r.data } : { ok: false, error: r.error }), { status, headers: { "content-type": "application/json" } });
  }));
  vi.stubGlobal("confirm", () => true);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const item = (over: Partial<MenuItemDTO> = {}): MenuItemDTO => ({
  id: "i-dosa", name: "Masala Dosa", description: null, price: "120", taxPct: "5", station: "KITCHEN", isVeg: true, active: true, soldOut: false,
  categoryId: "c1", category: { id: "c1", name: "Tiffin", sortOrder: 1 }, variants: [], modifierGroups: [], effectivePrice: 120, offered: true, effectiveSoldOut: false, ...over,
});

const pizza = item({
  id: "i-pizza", name: "Margherita", effectivePrice: 300, price: "300", taxPct: "5",
  variants: [{ id: "v-large", name: "Large", priceDelta: "180", active: true }],
  modifierGroups: [
    { group: { id: "crust", name: "Crust", minSelect: 1, maxSelect: 1, active: true, options: [{ id: "thin", name: "Thin", priceDelta: "0", active: true }, { id: "stuffed", name: "Stuffed", priceDelta: "60", active: true }] } },
    { group: { id: "top", name: "Toppings", minSelect: 0, maxSelect: 2, active: true, options: [{ id: "olive", name: "Olive", priceDelta: "30", active: true }, { id: "jal", name: "Jalapeno", priceDelta: "25", active: true }, { id: "corn", name: "Corn", priceDelta: "20", active: true }] } },
  ],
});

const perms = { pay: true, discount: true, cancel: true, customerView: true, customerManage: true, coupons: true };

function posBackend(overrides: Partial<Record<string, Handler>> = {}): Handler {
  return (c) => {
    for (const [prefix, h] of Object.entries(overrides)) if (`${c.method} ${c.url}`.startsWith(prefix)) return h!(c);
    if (c.url.startsWith("/api/menu")) return ok([item(), item({ id: "i-idli", name: "Idli", effectivePrice: 60, effectiveSoldOut: true })]);
    if (c.url.startsWith("/api/master/tables")) return ok([]);
    if (c.method === "GET" && c.url.startsWith("/api/orders?")) return ok({ items: [], nextCursor: null });
    if (c.method === "GET" && c.url.startsWith("/api/orders/")) {
      return ok({ id: c.url.replace("/api/orders/", "").split("?")[0], outletId: "out1", channel: "TAKEAWAY", status: "OPEN", tableId: null, customerId: null, customer: null, covers: 1, items: [], total: "126" });
    }
    if (c.method === "POST" && c.url === "/api/orders") return ok({ id: "cmorder000123", outletId: "out1", channel: "TAKEAWAY", status: "SENT", tableId: null, items: [], total: "126" });
    return { status: 404, error: { code: "NotFound", message: "no mock" } };
  };
}

describe("POS", () => {
  it("builds a cart from the real menu, blocks sold-out items, and submits once with an idempotency key", async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    handler = posBackend({ "POST /api/orders": (c) => { void gate; return ok({ id: "cmorder000123", tableId: null, status: "SENT", items: [], total: "252", body: c.body }); } });
    renderPos();

    const dosa = await screen.findByRole("button", { name: /Masala Dosa/ });
    expect(screen.getByRole("button", { name: /Idli.*sold out/ })).toBeDisabled();
    await user.click(dosa);
    await user.click(dosa);
    const cart = screen.getByRole("list", { name: "New items" });
    expect(within(cart).getByLabelText("Quantity of Masala Dosa")).toHaveValue("2");
    await user.click(screen.getByRole("button", { name: "Increase Masala Dosa" }));
    await user.click(screen.getByRole("button", { name: "Decrease Masala Dosa" }));
    expect(screen.getByText("Estimate").nextSibling).toHaveTextContent("252.00"); // 2 × 120 + 5%

    await user.click(screen.getByRole("radio", { name: "Takeaway" }));
    const send = screen.getByRole("button", { name: "Send to kitchen" });
    await user.click(send);
    await user.click(send); // double tap
    release();
    await waitFor(() => expect(screen.queryByRole("list", { name: "New items" })).toBeNull());

    const posts = calls.filter((c) => c.method === "POST" && c.url === "/api/orders");
    expect(posts).toHaveLength(1);
    expect(posts[0].headers["Idempotency-Key"]).toMatch(/^pos-/);
    expect(posts[0].body).toMatchObject({ outletId: "out1", channel: "TAKEAWAY", submit: true, items: [{ menuItemId: "i-dosa", qty: 2 }] });
  });

  it("keyboard shortcuts: badges on the empty cart; F1 searches; F2 and F4 obey their buttons' rules", async () => {
    const user = userEvent.setup();
    handler = posBackend();
    renderPos();
    const dosa = await screen.findByRole("button", { name: /Masala Dosa/ });

    // The empty cart lists exactly the keys the screen implements.
    const keys = within(screen.getByTestId("cart-empty")).getByRole("list", { name: "Keyboard shortcuts" });
    expect(within(keys).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["Search menuF1 or /", "Send to kitchenF2 or Ctrl+Enter", "Send & payF4", "All shortcuts?"]);
    // The key badges inside the buttons are not part of their accessible names.
    expect(screen.getByRole("button", { name: "Send to kitchen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send & pay" })).toBeInTheDocument();

    await user.keyboard("{F1}");
    expect(screen.getByRole("searchbox", { name: "Search menu" })).toHaveFocus();

    // Nothing to send yet: F2 does what the disabled button would do, nothing.
    await user.keyboard("{F2}");
    expect(calls.filter((c) => c.method === "POST" && c.url === "/api/orders")).toHaveLength(0);

    await user.click(dosa);
    await user.click(screen.getByRole("radio", { name: "Takeaway" }));
    await user.keyboard("{F2}");
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.url === "/api/orders")).toHaveLength(1));
    expect(calls.find((c) => c.method === "POST" && c.url === "/api/orders")!.body).toMatchObject({ submit: true, items: [{ menuItemId: "i-dosa", qty: 1 }] });
  });

  it("without payment permission there is no F4 badge and F4 does nothing", async () => {
    handler = posBackend();
    render(<ToastProvider><PosScreen outletId="out1" perms={{ ...perms, pay: false }} /></ToastProvider>);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /Masala Dosa/ }));
    expect(screen.queryByRole("button", { name: "Send & pay" })).toBeNull();
    await user.keyboard("{F4}");
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("keeps the cart on a network failure and retries with the same idempotency key", async () => {
    const user = userEvent.setup();
    let attempt = 0;
    handler = posBackend({ "POST /api/orders": () => (++attempt === 1 ? "network" : ok({ id: "cmorder000999", tableId: null, status: "SENT", items: [], total: "126" })) });
    renderPos();
    await user.click(await screen.findByRole("button", { name: /Masala Dosa/ }));
    await user.click(screen.getByRole("radio", { name: "Takeaway" }));
    await user.click(screen.getByRole("button", { name: "Send to kitchen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/Can.t reach RESTORA/);
    expect(screen.getByRole("list", { name: "New items" })).toBeInTheDocument(); // not cleared
    await user.click(screen.getByRole("button", { name: "Send to kitchen" }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "New items" })).toBeNull());
    const keys = calls.filter((c) => c.method === "POST" && c.url === "/api/orders").map((c) => c.headers["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
  });

  it("adds a kitchen note through an in-app dialog (Electron has no window.prompt) and sends it with the line", async () => {
    const user = userEvent.setup();
    const prompt = vi.fn(() => {
      throw new Error("window.prompt is not available in the desktop app");
    });
    vi.stubGlobal("prompt", prompt);
    handler = posBackend({ "POST /api/orders": () => ok({ id: "cmorder000555", tableId: null, status: "SENT", items: [], total: "126" }) });
    renderPos();
    await user.click(await screen.findByRole("button", { name: /Masala Dosa/ }));
    await user.click(screen.getByRole("button", { name: "Note for Masala Dosa" }));
    const dlg = screen.getByRole("dialog", { name: "Kitchen note" });
    await user.type(within(dlg).getByLabelText("Note for this item"), "extra crispy");
    await user.click(within(dlg).getByRole("button", { name: "Save note" }));
    expect(screen.queryByRole("dialog", { name: "Kitchen note" })).toBeNull();
    expect(within(screen.getByRole("list", { name: "New items" })).getByText("“extra crispy”")).toBeInTheDocument();
    expect(prompt).not.toHaveBeenCalled();

    await user.click(screen.getByRole("radio", { name: "Takeaway" }));
    await user.click(screen.getByRole("button", { name: "Send to kitchen" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/orders")).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.url === "/api/orders")!;
    expect(post.body).toMatchObject({ items: [{ menuItemId: "i-dosa", notes: "extra crispy" }] });
  });

  it("requires a table for dine-in and shows server validation errors", async () => {
    const user = userEvent.setup();
    handler = posBackend({ "POST /api/orders": () => ({ status: 422, error: { code: "ValidationError", message: "Masala Dosa is sold out at this outlet" } }) });
    renderPos();
    await user.click(await screen.findByRole("button", { name: /Masala Dosa/ }));
    // A new order starts as Takeaway (Owner request 2026-11-24); dine-in still needs a table.
    expect(screen.getByRole("radio", { name: "Takeaway" })).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByRole("radio", { name: "Dine-in" }));
    await user.click(screen.getByRole("button", { name: "Send to kitchen" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose a table for dine-in");
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    await user.click(screen.getByRole("radio", { name: "Takeaway" }));
    await user.click(screen.getByRole("button", { name: "Send to kitchen" }));
    expect(await screen.findByText("Masala Dosa is sold out at this outlet")).toBeInTheDocument();
  });

  it("a new guest is saved with name, date of birth, anniversary and the offers they agreed to (Owner request 2026-11-24)", async () => {
    const user = userEvent.setup();
    handler = posBackend({
      "GET /api/customers": () => ok([]),
      "POST /api/customers": () => ok({ id: "c-new", name: "Asha Rao", phone: "9812345678", email: null }),
    });
    renderPos();
    await user.click(await screen.findByRole("button", { name: "Customer" }));
    const dlg = await screen.findByRole("dialog", { name: "Customer" });
    await user.type(within(dlg).getByPlaceholderText("Phone number"), "98123 45678");
    await user.click(within(dlg).getByRole("button", { name: "Find" }));
    await user.type(await within(dlg).findByLabelText(/^Name/), "Asha Rao");
    await user.type(within(dlg).getByLabelText("Date of birth"), "1995-03-14");
    await user.type(within(dlg).getByLabelText("Anniversary"), "2020-12-01");
    // E-mail offers need an e-mail address; nothing is ticked for the guest.
    expect(within(dlg).getByRole("checkbox", { name: "E-mail" })).toBeDisabled();
    for (const ch of ["WhatsApp", "SMS"]) expect(within(dlg).getByRole("checkbox", { name: ch })).not.toBeChecked();
    await user.click(within(dlg).getByRole("checkbox", { name: "WhatsApp" }));
    await user.click(within(dlg).getByRole("button", { name: "Add customer" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/customers")).toBe(true));
    expect(calls.find((c) => c.method === "POST" && c.url === "/api/customers")!.body).toEqual({
      name: "Asha Rao", phone: "9812345678", birthday: "1995-03-14", anniversary: "2020-12-01", consent: { WHATSAPP: true, SMS: false, EMAIL: false },
    });
    expect(await screen.findByRole("button", { name: "Asha Rao" })).toBeInTheDocument();
  });

  it("a full mobile number looks the guest up by itself, also typed with +91 (UX fix list 2026-11-25)", async () => {
    const user = userEvent.setup();
    handler = posBackend({ "GET /api/customers": () => ok([{ id: "c-asha", name: "Asha Rao", phone: "9812345678", email: null }]) });
    renderPos();
    await user.click(await screen.findByRole("button", { name: "Customer" }));
    const dlg = await screen.findByRole("dialog", { name: "Customer" });
    await user.type(within(dlg).getByPlaceholderText("Phone number"), "+91 98123 4567");
    expect(calls.some((c) => c.url.startsWith("/api/customers"))).toBe(false); // not complete yet
    await user.type(within(dlg).getByPlaceholderText("Phone number"), "8");
    await waitFor(() => expect(calls.filter((c) => c.method === "GET" && c.url.startsWith("/api/customers"))).toHaveLength(1));
    expect(calls.find((c) => c.url.startsWith("/api/customers"))!.url).toContain("phone=9812345678");
    expect(await within(dlg).findByText("Asha Rao")).toBeInTheDocument();
  });

  it("for takeaway, Send & pay is the one primary action; dine-in keeps Send to kitchen primary", async () => {
    const user = userEvent.setup();
    handler = posBackend();
    renderPos();
    await user.click(await screen.findByRole("button", { name: /Masala Dosa/ }));
    const send = screen.getByRole("button", { name: /Send to kitchen/ });
    expect(send.className).not.toContain("bg-action-brand");
    expect(screen.getByRole("button", { name: /Send & pay/ })).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Dine-in" }));
    expect(screen.getByRole("button", { name: /Send to kitchen/ }).className).toContain("bg-action-brand");
  });

  it("typing a number before tapping a dish adds that many; Esc cancels; ? lists every shortcut (UX fix list 2026-11-25)", async () => {
    const user = userEvent.setup();
    handler = posBackend();
    renderPos();
    const dosa = await screen.findByRole("button", { name: /Masala Dosa/ });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: "1" });
    fireEvent.keyDown(document.body, { key: "2" });
    expect(screen.getByText("×12: tap a dish to add 12 · Esc cancels")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByText(/tap a dish to add/)).toBeNull();
    fireEvent.keyDown(document.body, { key: "3" });
    await user.click(dosa);
    await user.click(screen.getByRole("button", { name: "Send to kitchen" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url === "/api/orders")).toBe(true));
    expect(calls.find((c) => c.method === "POST" && c.url === "/api/orders")!.body).toMatchObject({ items: [{ menuItemId: "i-dosa", qty: 3 }] });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document.body, { key: "?" });
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toHaveTextContent("Add 3 of that dish");
  });

  it("an order not yet sent comes back after a reload or sign-out in the same tab; an empty cart leaves nothing behind", async () => {
    const user = userEvent.setup();
    handler = posBackend();
    sessionStorage.setItem("restora.pos.draft.out1", JSON.stringify({ lines: [{ key: "k", menuItemId: "i-dosa", name: "Masala Dosa", modifierOptionIds: [], modifierLabels: [], unitPrice: 120, modifiersPerUnit: 0, taxPct: 5, qty: 2 }] }));
    renderPos();
    expect(await screen.findByText("Brought back the order you had not sent yet")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "New items" })).getByText("Masala Dosa")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(sessionStorage.getItem("restora.pos.draft.out1")).toBeNull());
    sessionStorage.clear();
  });

  it("guests picked at this counter are offered again as one-tap chips", async () => {
    const user = userEvent.setup();
    handler = posBackend({ "GET /api/customers": () => ok([{ id: "c-asha", name: "Asha Rao", phone: "9812345678", email: null }]) });
    renderPos();
    await user.click(await screen.findByRole("button", { name: "Customer" }));
    let dlg = await screen.findByRole("dialog", { name: "Customer" });
    await user.type(within(dlg).getByPlaceholderText("Phone number"), "9812345678");
    await user.click(await within(dlg).findByRole("button", { name: /Asha Rao/ }));
    await user.click(await screen.findByRole("button", { name: "Asha Rao" }));
    dlg = await screen.findByRole("dialog", { name: "Customer" });
    await user.clear(within(dlg).getByPlaceholderText("Phone number"));
    expect(within(dlg).getByText("Recent at this counter")).toBeInTheDocument();
    sessionStorage.clear();
  });

  it("shows an error state (with retry) when the menu cannot load", async () => {
    handler = () => ({ status: 403, error: { code: "ForbiddenError", message: "Missing permission \"menu.view\"" } });
    renderPos();
    expect(await screen.findByText("Not allowed")).toBeInTheDocument();
  });

  it("restores a delivery customer after save, close and reopen", async () => {
    const user = userEvent.setup();
    const guest = { id: "c-asha", name: "Asha Rao", phone: "9000011111", email: null };
    const saved = {
      id: "cmorder-deliv", outletId: "out1", channel: "DELIVERY", status: "OPEN", tableId: null,
      customerId: guest.id, customer: guest, covers: 1,
      items: [{ id: "li1", name: "Masala Dosa", qty: "1", unitPrice: "120", lineTotal: "126", notes: null, menuItemId: "i-dosa", modifiers: [] }],
      total: "126", subtotal: "120", tax: "6", discount: "0",
    };
    handler = posBackend({
      "GET /api/customers": () => ok([guest]),
      "POST /api/orders": () => ok(saved),
      "GET /api/orders?": () => ok({ items: [{ ...saved, items: [{ id: "li1", name: "Masala Dosa", qty: "1", lineTotal: "126" }] }], nextCursor: null }),
      "GET /api/orders/cmorder-deliv": () => ok(saved),
    });
    renderPos();
    const cart = () => screen.getByRole("region", { name: "Current order" });
    await user.click(await screen.findByRole("radio", { name: "Delivery" }));
    await user.click(within(cart()).getByRole("button", { name: "Customer" }));
    const pick = await screen.findByRole("dialog", { name: "Customer" });
    await user.type(within(pick).getByPlaceholderText("Phone number"), "9000011111");
    await user.click(within(pick).getByRole("button", { name: "Find" }));
    await user.click(await within(pick).findByRole("button", { name: /Asha Rao/ }));
    await expect(within(cart()).getByRole("button", { name: "Asha Rao" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Masala Dosa/ }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await expect(await screen.findByRole("button", { name: "Asha Rao" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await expect(within(cart()).getByRole("button", { name: "Customer" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Open orders" }));
    const open = await screen.findByRole("dialog", { name: "Open orders" });
    await user.click(within(open).getByRole("button", { name: /Asha Rao/ }));
    await expect(within(cart()).getByRole("button", { name: "Asha Rao" })).toBeVisible();
  });
});

describe("modifier dialog", () => {
  it("enforces required groups and max selections, and prices variant + modifiers", async () => {
    const user = userEvent.setup();
    const onAdd = vi.fn();
    render(<ModifierDialog item={pizza} onClose={() => undefined} onAdd={onAdd} />);
    const dialog = screen.getByRole("dialog", { name: "Margherita" });
    await user.click(within(dialog).getByRole("button", { name: /^Add/ }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Choose at least 1");
    expect(onAdd).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("radio", { name: /Large/ }));
    await user.click(within(dialog).getByRole("radio", { name: /Stuffed/ }));
    await user.click(within(dialog).getByRole("checkbox", { name: /Olive/ }));
    await user.click(within(dialog).getByRole("checkbox", { name: /Jalapeno/ }));
    expect(within(dialog).getByRole("checkbox", { name: /Corn/ })).toBeDisabled(); // max 2
    await user.click(within(dialog).getByRole("button", { name: "Increase quantity" }));
    await user.click(within(dialog).getByRole("button", { name: /^Add/ }));
    expect(onAdd).toHaveBeenCalledWith(expect.objectContaining({
      menuItemId: "i-pizza", variantId: "v-large", modifierOptionIds: ["stuffed", "olive", "jal"], unitPrice: 480, modifiersPerUnit: 115, qty: 2, name: "Margherita (Large)",
    }));
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ModifierDialog item={pizza} onClose={onClose} onAdd={() => undefined} />);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });
});

describe("payment dialog", () => {
  const order = { id: "cmorder000123", total: "756", status: "SENT", payments: [], items: [], subtotal: "720", tax: "36", discount: "0" };

  it("validates against the balance due and computes change", async () => {
    const user = userEvent.setup();
    handler = () => ok(order);
    render(<PaymentDialog orderId="cmorder000123" onClose={() => undefined} onSettled={() => undefined} />);
    const input = await screen.findByLabelText("Cash received");
    await user.clear(input);
    await user.type(input, "1000");
    expect(screen.getByText("Change to return: ₹244.00")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "Card" }));
    const amount = screen.getByLabelText("Amount to charge");
    await user.clear(amount);
    await user.type(amount, "800");
    expect(screen.getByText("Amount exceeds the balance due")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Charge/ })).toBeDisabled();
  });

  function paymentBackend(failFirstVerify: boolean): Handler {
    let verifies = 0;
    return (c) => {
      if (c.method === "GET") return ok(verifies > (failFirstVerify ? 1 : 0) ? { ...order, status: "PAID", payments: [{ id: "p1", status: "SUCCESS", amount: "756" }] } : order);
      if (c.url === "/api/payments") return ok({ id: "p1", status: "PENDING", amount: "756", method: "CASH" });
      if (c.url === "/api/payments/p1/verify") return ++verifies === 1 && failFirstVerify ? "network" : ok({ payment: { id: "p1", status: "SUCCESS", amount: "756" }, orderSettled: true });
      return { status: 404, error: { code: "x", message: "x" } };
    };
  }

  it("a double click creates exactly one payment", async () => {
    const user = userEvent.setup();
    handler = paymentBackend(false);
    const onSettled = vi.fn();
    render(<PaymentDialog orderId="cmorder000123" onClose={() => undefined} onSettled={onSettled} />);
    await user.dblClick(await screen.findByRole("button", { name: /Charge/ }));
    expect(await screen.findByText("Paid in full")).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "POST" && c.url === "/api/payments")).toHaveLength(1);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });

  it("a failed confirmation retries the SAME payment instead of charging again", async () => {
    const user = userEvent.setup();
    handler = paymentBackend(true);
    const onSettled = vi.fn();
    render(<PaymentDialog orderId="cmorder000123" onClose={() => undefined} onSettled={onSettled} />);
    await user.click(await screen.findByRole("button", { name: /Charge/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/do not charge the guest again/);
    expect(screen.queryByRole("button", { name: /Charge/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry confirmation" }));
    expect(await screen.findByText("Paid in full")).toBeInTheDocument();
    expect(calls.filter((c) => c.method === "POST" && c.url === "/api/payments")).toHaveLength(1);
    expect(calls.filter((c) => c.url === "/api/payments/p1/verify")).toHaveLength(2);
    expect(onSettled).toHaveBeenCalledTimes(1);
  });
});

const ticket = (over: Partial<KdsTicket> = {}): KdsTicket => ({
  id: "k1", number: 42, status: "NEW", createdAt: new Date(Date.now() - 12 * 60000).toISOString(), orderId: "cmorder000123", station: { id: "s1", name: "Main" },
  order: { id: "cmorder000123", channel: "DINE_IN", source: "POS", covers: 4, notes: "Birthday", createdAt: "", table: { code: "T6" } },
  items: [{ id: "ki1", name: "Margherita (Large)", qty: "2", status: "NEW", notes: null, orderItem: { notes: "well done", modifiers: [{ name: "Crust: Stuffed" }] } }],
  ...over,
});

describe("KDS", () => {
  it("renders a ticket with table, age, items, modifiers and notes, and triggers the next transition", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    render(<TicketCard ticket={ticket()} now={Date.now()} pending={false} canUpdate onAction={onAction} />);
    const card = screen.getByRole("article", { name: "KOT 42, Table T6" });
    expect(card).toHaveTextContent("4 pax");
    expect(card).toHaveTextContent("2 × Margherita (Large)");
    expect(card).toHaveTextContent("Crust: Stuffed");
    expect(card).toHaveTextContent("“well done”");
    expect(card).toHaveTextContent("Order note: Birthday");
    expect(within(card).getByLabelText("Waiting 12m")).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Accept" }));
    expect(onAction).toHaveBeenCalledWith("ACCEPTED");
  });

  it("voids a ticket only after confirming in an in-app dialog", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    render(<TicketCard ticket={ticket()} now={Date.now()} pending={false} canUpdate onAction={onAction} />);
    await user.click(screen.getByRole("button", { name: "Void" }));
    const dlg = screen.getByRole("dialog", { name: "Void KOT 42?" });
    await user.click(within(dlg).getByRole("button", { name: "Keep ticket" }));
    expect(onAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Void" }));
    await user.click(within(screen.getByRole("dialog", { name: "Void KOT 42?" })).getByRole("button", { name: "Void KOT" }));
    expect(onAction).toHaveBeenCalledWith("CANCELLED");
    expect(confirm).not.toHaveBeenCalled();
  });

  it("hides actions for view-only roles", () => {
    render(<TicketCard ticket={ticket({ status: "READY" })} now={Date.now()} pending={false} canUpdate={false} onAction={() => undefined} />);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("a ticket marked ready by mistake can be taken back with one tap; other columns offer no recall", async () => {
    const user = userEvent.setup();
    const onAction = vi.fn();
    const { unmount } = render(<TicketCard ticket={ticket({ status: "READY" })} now={Date.now()} pending={false} canUpdate onAction={onAction} />);
    expect(screen.getByRole("button", { name: "Served" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Void" })).toBeNull(); // ready food is not voided from the KDS
    await user.click(screen.getByRole("button", { name: "Not ready" }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction).toHaveBeenCalledWith("PREPARING");
    unmount();
    for (const status of ["NEW", "ACCEPTED", "PREPARING"] as const) {
      const r = render(<TicketCard ticket={ticket({ status })} now={Date.now()} pending={false} canUpdate onAction={onAction} />);
      expect(screen.queryByRole("button", { name: "Not ready" })).toBeNull();
      r.unmount();
    }
  });

  it("polls tickets into columns and refreshes from the server after an action", async () => {
    const user = userEvent.setup();
    let status: KdsTicket["status"] = "NEW";
    handler = (c) => {
      if (c.url.startsWith("/api/kitchen/stations")) return ok([{ id: "s1", name: "Main", kind: "KITCHEN" }]);
      if (c.url.startsWith("/api/kitchen/kots?")) return ok([ticket({ status })]);
      if (c.url === "/api/kitchen/kots/k1/status") {
        status = (c.body as { status: KdsTicket["status"] }).status;
        return ok({ id: "k1", status });
      }
      return { status: 404, error: { code: "x", message: "x" } };
    };
    render(<ToastProvider><KitchenScreen outletId="out1" canUpdate /></ToastProvider>);
    const newCol = await screen.findByRole("region", { name: /New/ });
    expect(await within(newCol).findByText("KOT 42")).toBeInTheDocument();
    await user.click(within(newCol).getByRole("button", { name: "Accept" }));
    const progress = screen.getByRole("region", { name: /In progress/ });
    expect(await within(progress).findByText("KOT 42")).toBeInTheDocument();
    expect(calls.find((c) => c.url === "/api/kitchen/kots/k1/status")?.body).toEqual({ status: "ACCEPTED" });

    // UX plan 5 (0916f4f): stations are buttons now, one per station.
    await user.click(within(screen.getByRole("group", { name: "Stations" })).getByRole("button", { name: /^Main/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("stationId=s1"))).toBe(true));
  });

  it("shows a forbidden error instead of a blank board", async () => {
    handler = (c) => (c.url.startsWith("/api/kitchen/stations") ? ok([]) : { status: 403, error: { code: "ForbiddenError", message: "Missing permission" } });
    render(<ToastProvider><KitchenScreen outletId="out1" canUpdate={false} /></ToastProvider>);
    expect(await screen.findByText("Not allowed")).toBeInTheDocument();
  });
});

describe("login", () => {
  // Two steps like the leading POS products: "Email address or mobile number" → Continue → Password → Sign in.
  const identify = () => screen.getByLabelText("Email address or mobile number");
  async function toPassword(user: ReturnType<typeof userEvent.setup>, id: string) {
    await user.type(identify(), id);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
  }

  it("shows the server's error and never redirects off-site", async () => {
    const user = userEvent.setup();
    handler = () => ({ status: 401, error: { code: "UnauthorizedError", message: "Invalid email or password" } });
    render(<LoginForm next="//evil.example" />);
    await toPassword(user, "a@b.co");
    expect(calls).toHaveLength(0); // the first step never asks the server (no account enumeration)
    await user.type(screen.getByLabelText("Password"), "wrong");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    // Bad credentials must read as bad credentials, not "session ended" (found in browser E2E LOGIN-002).
    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid email or password");
    expect(safeNext("//evil.example")).toBe("/dashboard");
    expect(safeNext(`/${String.fromCharCode(92)}evil.example`)).toBe("/dashboard"); // browsers read "/\\" as "//" (found in E2E hardening)
    expect(safeNext("/pos")).toBe("/pos");

    handler = () => ok({ user: {} });
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Sign in" }));
    });
    expect(router.replace).toHaveBeenCalledWith("/dashboard");
  });

  it("two-step sign-in: after the password it asks for the app's code, then signs in", async () => {
    const user = userEvent.setup();
    router.replace.mockClear();
    handler = (c) => {
      if (c.url === "/api/auth/login") return ok({ twoFactorRequired: true, challenge: "challenge-token-0123456789", expiresAt: "2026-11-30T10:05:00Z" });
      if (c.url === "/api/auth/login/code") return (c.body as { code: string }).code === "123456" ? ok({ user: {} }) : { status: 401, error: { code: "UnauthorizedError", message: "That code is not right." } };
      return ok({ user: {} });
    };
    render(<LoginForm />);
    await toPassword(user, "owner@cafe.in");
    await user.type(screen.getByLabelText("Password"), "secret");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const code = await screen.findByLabelText("Code from your authenticator app");
    expect(screen.getByText(/Two-step sign-in is on for owner@cafe.in/)).toBeInTheDocument();
    expect(router.replace).not.toHaveBeenCalled();
    await user.type(code, "000000");
    await user.click(screen.getByRole("button", { name: "Verify and sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That code is not right.");
    await user.clear(code);
    await user.type(code, "123456");
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Verify and sign in" }));
    });
    expect(calls.filter((c) => c.url === "/api/auth/login/code").at(-1)!.body).toEqual({ challenge: "challenge-token-0123456789", code: "123456" });
    expect(router.replace).toHaveBeenCalledWith("/dashboard");
  });

  it("two-step sign-in: an ended challenge goes back to the password", async () => {
    const user = userEvent.setup();
    handler = (c) => c.url === "/api/auth/login" ? ok({ twoFactorRequired: true, challenge: "challenge-token-0123456789" }) : { status: 401, error: { code: "UnauthorizedError", message: "This sign-in has ended. Enter your email and password again." } };
    render(<LoginForm />);
    await toPassword(user, "owner@cafe.in");
    await user.type(screen.getByLabelText("Password"), "secret");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await user.type(await screen.findByLabelText("Code from your authenticator app"), "111111");
    await user.click(screen.getByRole("button", { name: "Verify and sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This sign-in has ended");
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
  });

  it("does not navigate when the browser dropped the session cookie (e.g. plain-HTTP production)", async () => {
    const user = userEvent.setup();
    router.replace.mockClear();
    handler = (c) => (c.url === "/api/auth/me" ? { status: 401, error: { code: "UnauthorizedError", message: "Authentication required" } } : ok({ user: {} }));
    render(<LoginForm />);
    await toPassword(user, "a@b.co");
    await user.type(screen.getByLabelText("Password"), "secret");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("did not keep the sign-in cookie");
    expect(router.replace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
  });

  it("uses what is in the fields even if typing happened before React attached its handlers", async () => {
    handler = () => ok({ user: {} });
    router.replace.mockClear();
    const { container } = render(<LoginForm />);
    // Pre-hydration typing: the DOM holds the text but no change event reached React.
    (identify() as HTMLInputElement).value = "early@b.co";
    await act(async () => {
      screen.getByRole("button", { name: "Continue" }).click();
    });
    expect(calls).toHaveLength(0);
    (screen.getByLabelText("Password") as HTMLInputElement).value = "early-secret";
    await act(async () => {
      screen.getByRole("button", { name: "Sign in" }).click();
    });
    expect(calls[0]?.body).toEqual({ email: "early@b.co", password: "early-secret" });
    expect(router.replace).toHaveBeenCalled();
    // Without JS the browser must not append credentials to the URL.
    expect(container.querySelector("form")).toHaveAttribute("method", "post");
  });

  it("a password manager that fills both fields on the first screen signs in straight away", async () => {
    handler = () => ok({ user: {} });
    router.replace.mockClear();
    const { container } = render(<LoginForm />);
    (identify() as HTMLInputElement).value = "saved@b.co";
    (container.querySelector('input[name="password"]') as HTMLInputElement).value = "saved-secret";
    await act(async () => {
      screen.getByRole("button", { name: "Continue" }).click();
    });
    expect(calls[0]?.body).toEqual({ email: "saved@b.co", password: "saved-secret" });
    expect(router.replace).toHaveBeenCalled();
  });

  it("explains empty or malformed input without calling the API; a mobile number is accepted; Change goes back", async () => {
    const user = userEvent.setup();
    handler = () => ok({ user: {} });
    render(<LoginForm />);
    const cont = screen.getByRole("button", { name: "Continue" });
    expect(cont).toBeEnabled();
    await user.click(cont);
    expect(screen.getByText("Enter your email address or mobile number.")).toBeInTheDocument();
    expect(identify()).toHaveAttribute("aria-invalid", "true");
    await user.type(identify(), "not an address");
    await user.click(cont);
    expect(screen.getByText(/doesn't look like an email address or a 10-digit mobile number/)).toBeInTheDocument();
    await user.clear(identify());
    await user.type(identify(), "+91 98765 43210");
    await user.click(cont);
    expect(await screen.findByLabelText("Password")).toBeInTheDocument();
    expect(identify()).toHaveValue("+91 98765 43210");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByText("Enter your password.")).toBeInTheDocument();
    expect(calls).toHaveLength(0);
    await user.type(screen.getByLabelText("Password"), "secret");
    await user.click(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByLabelText("Password")).toHaveAttribute("type", "text");
    expect(screen.getByRole("link", { name: "Forgot password?" })).toHaveAttribute("href", "/forgot-password");
    await user.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(identify()).toHaveValue("+91 98765 43210");
  });

  it("offers Sign in with Google only when it is set up, keeps the return path, and shows a Google error", () => {
    const { unmount } = render(<LoginForm />);
    expect(screen.queryByRole("link", { name: "Sign in with Google" })).toBeNull();
    unmount();
    render(<LoginForm google next="/pos" notice="No RESTORA account uses this Google address." />);
    expect(screen.getByRole("link", { name: "Sign in with Google" })).toHaveAttribute("href", "/api/auth/google/start?next=%2Fpos");
    expect(screen.getByRole("alert")).toHaveTextContent("No RESTORA account uses this Google address.");
  });
});
