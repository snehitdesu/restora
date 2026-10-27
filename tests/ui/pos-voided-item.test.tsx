// @vitest-environment jsdom
/**
 * Billing rule 2026-10-25 at the till: a line whose kitchen tickets were all voided is flagged "still on the bill";
 * only someone allowed to cancel orders (a manager) gets "Remove from bill", which posts the reason and the waste
 * choice to /api/orders/items/:id/remove-voided. A line still being cooked is not flagged.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CartPanel } from "@/features/pos/components/CartPanel";
import { VoidedItemDialog } from "@/features/pos/components/VoidedItemDialog";
import { emptyCart } from "@/features/pos/cart";
import type { OrderDTO } from "@/features/pos/types";
import { ToastProvider } from "@/components/ui/Toast";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const line = (id: string, name: string, lineTotal: string) => ({ id, name, qty: "1", unitPrice: lineTotal, lineTotal, notes: null, menuItemId: `m-${id}`, modifiers: [] });
const order: OrderDTO = {
  id: "order-1", outletId: "out1", channel: "TAKEAWAY", status: "SENT", tableId: null, customerId: null, covers: 1, notes: null,
  subtotal: "300", discount: "0", tax: "15", total: "315", createdAt: new Date().toISOString(),
  items: [line("i-bowl", "Bowl", "200"), line("i-dal", "Dal", "100")],
  kots: [
    { id: "k1", number: 7, status: "CANCELLED", items: [{ orderItemId: "i-bowl" }] },
    { id: "k2", number: 8, status: "PREPARING", items: [{ orderItemId: "i-dal" }] },
  ],
};
const panel = (canRemoveVoided: boolean, onRemoveVoided = vi.fn()) =>
  render(<CartPanel state={emptyCart("TAKEAWAY")} dispatch={vi.fn()} tables={[]} running={order} onPickTable={vi.fn()} onPickCustomer={vi.fn()} canUseCustomers={false} canRemoveVoided={canRemoveVoided} onRemoveVoided={onRemoveVoided} />);

describe("kitchen-voided items at the POS", () => {
  it("flags only the voided line; a cashier is told a manager removes it", () => {
    panel(false);
    expect(screen.getAllByText("Voided by kitchen · still on the bill")).toHaveLength(1);
    expect(screen.getByText("A manager removes it from the bill")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Remove voided/ })).not.toBeInTheDocument();
  });

  it("a manager gets Remove from bill for that line", async () => {
    const onRemove = vi.fn();
    panel(true, onRemove);
    await userEvent.click(screen.getByRole("button", { name: "Remove voided Bowl from the bill" }));
    expect(onRemove).toHaveBeenCalledWith(expect.objectContaining({ id: "i-bowl" }));
    expect(screen.queryByRole("button", { name: "Remove voided Dal from the bill" })).not.toBeInTheDocument();
  });

  it("the dialog needs a reason and posts it with the waste choice", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, body: init.body ? JSON.parse(init.body as string) : undefined });
      return new Response(JSON.stringify({ ok: true, data: { order: {}, wastageId: "w1" } }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const onChanged = vi.fn(async () => undefined);
    const onClose = vi.fn();
    render(<ToastProvider><VoidedItemDialog item={order.items[0]} onClose={onClose} onChanged={onChanged} /></ToastProvider>);
    const remove = screen.getByRole("button", { name: "Remove from bill" });
    expect(remove).toBeDisabled();
    await userEvent.type(screen.getByLabelText(/Reason/), "dropped on the floor");
    await userEvent.click(screen.getByLabelText(/already made/));
    await userEvent.click(remove);
    expect(calls).toEqual([{ url: "/api/orders/items/i-bowl/remove-voided", body: { reason: "dropped on the floor", wasted: true } }]);
    expect(onChanged).toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("the running order's payment state at the POS", () => {
  const withPayments = (payments: NonNullable<OrderDTO["payments"]>, status = "SENT") =>
    render(<CartPanel state={emptyCart("TAKEAWAY")} dispatch={vi.fn()} tables={[]} running={{ ...order, status, payments }} onPickTable={vi.fn()} onPickCustomer={vi.fn()} canUseCustomers={false} />);

  it("a part-paid bill says what is still due; pending and failed payments do not count", () => {
    withPayments([
      { id: "p1", method: "CASH", status: "SUCCESS", amount: "105.00", shareIndex: 1, shareCount: 3 },
      { id: "p2", method: "UPI", status: "PENDING", amount: "105.00" },
      { id: "p3", method: "CARD", status: "FAILED", amount: "105.00" },
    ]);
    expect(screen.getByText("Part-paid · ₹210.00 due")).toBeInTheDocument();
  });

  it("nothing paid yet, or a fully paid bill: no part-paid mark", () => {
    withPayments([{ id: "p2", method: "UPI", status: "PENDING", amount: "315.00" }]);
    expect(screen.queryByText(/Part-paid/)).toBeNull();
    cleanup();
    withPayments([{ id: "p1", method: "CASH", status: "SUCCESS", amount: "315.00" }], "PAID");
    expect(screen.queryByText(/Part-paid/)).toBeNull();
  });
});
