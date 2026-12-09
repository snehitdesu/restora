// @vitest-environment jsdom
/**
 * Charges at the till (services/orderCharges.ts): a charge line is shown under the subtotal, never with the dishes;
 * staff who may change the bill can take it off, and add a charge the outlet offers on this order type. Service
 * charge says it needs the guest's agreement. Without permission there are no buttons.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CartPanel } from "@/features/pos/components/CartPanel";
import { emptyCart } from "@/features/pos/cart";
import type { OrderDTO } from "@/features/pos/types";
import type { OutletChargeView } from "@/features/backoffice/outletCharges";

afterEach(() => cleanup());

const dish = (id: string, name: string, lineTotal: string) => ({ id, name, qty: "1", unitPrice: lineTotal, lineTotal, notes: null, menuItemId: `m-${id}`, modifiers: [], kind: "ITEM" });
const order: OrderDTO = {
  id: "order-1", outletId: "out1", channel: "TAKEAWAY", source: "POS", status: "SENT", tableId: null, customerId: null, covers: 1, notes: null,
  subtotal: "320", discount: "0", tax: "19.6", total: "339.6", createdAt: new Date().toISOString(),
  items: [dish("i-1", "Biryani", "300"), { ...dish("c-1", "Packaging charge", "20"), menuItemId: null, kind: "CHARGE", chargeKind: "PACKAGING" }],
};
const charges: OutletChargeView[] = [
  { id: "s", kind: "SERVICE", label: "Service charge", mode: "PERCENT", value: "10.00", taxPct: "5", hsnSac: null, channels: ["DINE_IN", "TAKEAWAY"], auto: false, active: true },
  { id: "p", kind: "PACKAGING", label: "Packaging charge", mode: "FIXED", value: "20.00", taxPct: "18", hsnSac: null, channels: ["TAKEAWAY"], auto: true, active: true },
  { id: "d", kind: "DELIVERY", label: "Delivery charge", mode: "FIXED", value: "30.00", taxPct: "5", hsnSac: null, channels: ["DELIVERY"], auto: true, active: true },
];
const panel = (running: OrderDTO, onSetCharge?: (kind: string, on: boolean) => void) =>
  render(<CartPanel state={emptyCart("TAKEAWAY")} dispatch={vi.fn()} tables={[]} running={running} onPickTable={vi.fn()} onPickCustomer={vi.fn()} canUseCustomers={false} charges={charges} onSetCharge={onSetCharge} />);

describe("charges on the running bill", () => {
  it("lists the charge under the subtotal (dishes only), not with the ordered dishes", () => {
    panel(order, vi.fn());
    const ordered = screen.getByText("Already ordered").parentElement!;
    expect(within(ordered).getByText(/Biryani/)).toBeInTheDocument();
    expect(within(ordered).queryByText(/Packaging charge/)).not.toBeInTheDocument();
    expect(screen.getByText("Subtotal").nextSibling).toHaveTextContent("300");
    expect(screen.getByText("Packaging charge")).toBeInTheDocument();
  });

  it("takes a charge off, and offers only the charges of this order type that are not on the bill", async () => {
    const onSetCharge = vi.fn();
    panel(order, onSetCharge);
    await userEvent.click(screen.getByRole("button", { name: "Take Packaging charge off this bill" }));
    expect(onSetCharge).toHaveBeenCalledWith("PACKAGING", false);
    const add = screen.getByRole("button", { name: /Service charge \(10%\) · guest agreed/ });
    await userEvent.click(add);
    expect(onSetCharge).toHaveBeenCalledWith("SERVICE", true);
    expect(screen.queryByRole("button", { name: /Delivery charge/ })).not.toBeInTheDocument(); // not offered on takeaway
  });

  it("without permission to change the bill there is nothing to press; an aggregator's bill is offered nothing", () => {
    panel(order);
    expect(screen.queryByRole("button", { name: /Take .* off/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Service charge/ })).not.toBeInTheDocument();
    cleanup();
    panel({ ...order, source: "ZOMATO", items: [order.items[0]], subtotal: "300" }, vi.fn());
    expect(screen.queryByRole("button", { name: /\+ / })).not.toBeInTheDocument();
  });
});
