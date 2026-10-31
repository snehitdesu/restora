// @vitest-environment jsdom
/**
 * Coders' Cafe counter rule (owner, 31 Oct 2026): UPI is paid on the guest's phone to the café's own merchant account,
 * and staff must see the money in the café's merchant app BEFORE recording it. The POS cannot see that app, so the
 * payment dialog makes the check an explicit step: for UPI, Charge stays disabled until the cashier confirms that this
 * exact amount was received, and a changed amount asks again. Cash is unchanged.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PaymentDialog } from "@/features/pos/components/PaymentDialog";
import type { OrderDTO } from "@/features/pos/types";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/pos" }));

type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];

const order: OrderDTO = {
  id: "cmorder00upi001", outletId: "out1", channel: "TAKEAWAY", status: "SENT", tableId: null, customerId: null, covers: 1, notes: null,
  subtotal: "100", discount: "0", tax: "5", total: "105", createdAt: "", payments: [],
  items: [{ id: "l1", name: "Cold Coffee", qty: "1", unitPrice: "100", lineTotal: "100", notes: null, menuItemId: "m1", modifiers: [], taxPct: "5", discount: "0" }],
  kots: [{ id: "k1", number: 1, status: "SERVED", items: [{ orderItemId: "l1" }] }],
} as OrderDTO;

beforeEach(() => {
  calls = [];
  let paid = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body as string) : undefined };
    calls.push(c);
    let data: unknown;
    if (c.method === "GET") data = paid ? { ...order, status: "PAID", payments: [{ id: "p1", method: "UPI", status: "SUCCESS", amount: "105.00" }] } : order;
    else if (url === "/api/payments") data = { id: "p1", status: "PENDING", amount: "105.00", method: "UPI" };
    else if (url === "/api/payments/p1/verify") { paid = true; data = { payment: { id: "p1", status: "SUCCESS", amount: "105.00", method: "UPI" }, orderSettled: true }; }
    else return new Response(JSON.stringify({ ok: false, error: { code: "x", message: "x" } }), { status: 404, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const confirmBox = () => screen.queryByRole("checkbox", { name: /merchant app/i });

describe("UPI at the counter: seen in the merchant app before it is recorded", () => {
  it("Charge is disabled for UPI until the cashier confirms this amount arrived; then exactly one UPI payment is recorded", async () => {
    const user = userEvent.setup();
    render(<PaymentDialog orderId={order.id} onClose={() => undefined} onSettled={vi.fn()} />);
    await user.click(await screen.findByRole("radio", { name: "UPI" }));
    const amount = screen.getByLabelText("Amount to charge");
    await user.clear(amount);
    await user.type(amount, "105");
    const charge = screen.getByRole("button", { name: /^Charge ₹105/ });
    expect(confirmBox()).toBeInTheDocument();
    expect(confirmBox()).not.toBeChecked();
    expect(confirmBox()).toHaveAccessibleName(/₹105(\.00)? was received/);
    expect(charge).toBeDisabled();

    await user.click(confirmBox()!);
    expect(charge).toBeEnabled();
    await user.dblClick(charge);
    await waitFor(() => expect(screen.getByText("Paid in full")).toBeInTheDocument());
    const created = calls.filter((c) => c.method === "POST" && c.url === "/api/payments");
    expect(created).toHaveLength(1);
    expect(created[0].body).toMatchObject({ orderId: order.id, method: "UPI", amount: 105 });
  });

  it("a different amount must be confirmed again", async () => {
    const user = userEvent.setup();
    render(<PaymentDialog orderId={order.id} onClose={() => undefined} onSettled={vi.fn()} />);
    await user.click(await screen.findByRole("radio", { name: "UPI" }));
    const amount = screen.getByLabelText("Amount to charge");
    await user.clear(amount);
    await user.type(amount, "105");
    await user.click(confirmBox()!);
    expect(screen.getByRole("button", { name: /^Charge ₹105/ })).toBeEnabled();
    await user.clear(amount);
    await user.type(amount, "50");
    expect(confirmBox()).not.toBeChecked();
    expect(screen.getByRole("button", { name: /^Charge ₹50/ })).toBeDisabled();
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("cash asks for no merchant-app confirmation", async () => {
    const user = userEvent.setup();
    render(<PaymentDialog orderId={order.id} onClose={() => undefined} onSettled={vi.fn()} />);
    const cash = await screen.findByLabelText("Cash received");
    await user.clear(cash);
    await user.type(cash, "200");
    expect(confirmBox()).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Charge ₹105/ })).toBeEnabled();
  });
});
