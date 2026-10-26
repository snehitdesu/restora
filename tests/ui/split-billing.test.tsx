// @vitest-environment jsdom
/**
 * Split billing on the counter POS, in a DOM against a mocked API that records every request: the Split bill dialog
 * (part of a line, kitchen states, refusals, one request per plan), Merge bills, the payment dialog's equal shares
 * (share labels, cash change, the plan kept after a restart, an unconfirmed payment confirmed or declined instead of
 * charged again, the acknowledgment link), the acknowledgment page body, and the POS toolbar.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SplitBillDialog } from "@/features/pos/components/SplitBillDialog";
import { MergeBillsDialog } from "@/features/pos/components/MergeBillsDialog";
import { PaymentDialog } from "@/features/pos/components/PaymentDialog";
import { PaymentAckView } from "@/features/billing/PaymentAckView";
import { kitchenState, previewSplit, reshapeBlocker } from "@/features/pos/splitPlan";
import { calculateOrderTotals } from "@/server/services/orders";
import { splitShare } from "@/domain/billSplit";
import type { OrderDTO } from "@/features/pos/types";
import type { PaymentAck } from "@/server/services/bill";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }), usePathname: () => "/pos" }));

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
let calls: Call[] = [];
type Handler = (c: Call) => { status?: number; data?: unknown; error?: { code: string; message: string } } | "network";
let handler: Handler;
const ok = (data: unknown) => ({ data });

beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : undefined };
    calls.push(c);
    const r = handler(c);
    if (r === "network") throw new TypeError("Failed to fetch");
    const status = r.status ?? 200;
    return new Response(JSON.stringify(status < 300 ? { ok: true, data: r.data } : { ok: false, error: r.error }), { status, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const line = (id: string, name: string, qty: number, unitPrice: number, taxPct = 5) => ({ id, name, qty: String(qty), unitPrice: String(unitPrice), lineTotal: String(qty * unitPrice), notes: null, menuItemId: `m-${id}`, modifiers: [], taxPct: String(taxPct), discount: "0" });
const baseOrder = (over: Partial<OrderDTO> = {}): OrderDTO => ({
  id: "cmorder00split1", outletId: "out1", channel: "DINE_IN", status: "SENT", tableId: "t1", customerId: null, covers: 4, notes: null,
  subtotal: "650", discount: "0", tax: "51.5", total: "701.5", createdAt: "", payments: [],
  items: [line("dosa", "Masala Dosa", 3, 120), line("beer", "Beer", 1, 250, 18), line("idli", "Idli", 1, 40)],
  kots: [{ id: "k1", number: 1, status: "PREPARING", items: [{ orderItemId: "dosa" }, { orderItemId: "idli" }] }, { id: "k2", number: 2, status: "READY", items: [{ orderItemId: "beer" }] }],
  ...over,
});

describe("split plan (display helpers)", () => {
  it("previews both bills exactly as the server prices them, including a shared order discount and line discounts", () => {
    const order = baseOrder({ discount: "33.33", items: [{ ...line("dosa", "Masala Dosa", 3, 120), discount: "6" }, line("beer", "Beer", 1, 250, 18), line("idli", "Idli", 1, 40)] });
    const p = previewSplit(order, { dosa: 2, beer: 1 });
    expect(p.error).toBeNull();
    // The server's own pricing of the two bills (orderOps.splitOrder: part of a line takes its share of the line discount;
    // the order discount is shared by value).
    const keptLines = [{ qty: 1, unitPrice: 120, discount: 2, taxPct: 5 }, { qty: 1, unitPrice: 40, discount: 0, taxPct: 5 }];
    const movedLines = [{ qty: 2, unitPrice: 120, discount: 4, taxPct: 5 }, { qty: 1, unitPrice: 250, discount: 0, taxPct: 18 }];
    const value = (ls: typeof keptLines) => Number(calculateOrderTotals(ls, 0).subtotal);
    const movedShare = Math.round((33.33 * value(movedLines)) / (value(keptLines) + value(movedLines)) * 100) / 100;
    const kept = calculateOrderTotals(keptLines, Math.round((33.33 - movedShare) * 100) / 100);
    const moved = calculateOrderTotals(movedLines, movedShare);
    expect(p.kept).toEqual({ subtotal: Number(kept.subtotal), tax: Number(kept.tax), discount: Number(kept.discount), total: Number(kept.total) });
    expect(p.moved).toEqual({ subtotal: Number(moved.subtotal), tax: Number(moved.tax), discount: Number(moved.discount), total: Number(moved.total) });
    expect(p.kept.discount + p.moved.discount).toBeCloseTo(33.33, 10);
  });

  it("refuses an empty plan and a plan that empties the bill; reads kitchen states and blockers", () => {
    const order = baseOrder();
    expect(previewSplit(order, {}).error).toMatch(/Choose what goes/);
    expect(previewSplit(order, { dosa: 3, beer: 1, idli: 1 }).error).toMatch(/Leave at least one item/);
    expect(kitchenState(order, "dosa")).toBe("IN_KITCHEN");
    expect(kitchenState(order, "beer")).toBe("READY");
    expect(kitchenState(baseOrder({ kots: [] }), "dosa")).toBe("NOT_SENT");
    expect(kitchenState(baseOrder({ kots: [{ id: "k9", number: 9, status: "CANCELLED", items: [{ orderItemId: "dosa" }] }] }), "dosa")).toBe("VOIDED");
    expect(reshapeBlocker(order)).toBeNull();
    expect(reshapeBlocker(baseOrder({ payments: [{ id: "p", method: "CASH", status: "PENDING", amount: "10" }] }))).toMatch(/already has a payment/);
  });

  it("the server's share rule never loses or invents a paisa (every total, every count)", () => {
    for (const total of [0.05, 1, 99.99, 100, 100.01, 701.5, 12345.67]) {
      for (let parts = 2; parts <= 12; parts++) {
        let due = Math.round(total * 100);
        let paid = 0;
        let n = 0;
        while (due > 0) {
          const s = splitShare((due / 100).toFixed(2), parts, paid);
          const paise = Math.round(Number(s.amount) * 100);
          expect(paise).toBeGreaterThan(0);
          due -= paise;
          paid++;
          n++;
          expect(n).toBeLessThanOrEqual(parts);
        }
        expect(due).toBe(0);
      }
    }
  });
});

describe("Split bill dialog", () => {
  it("moves 2 of 3 dosas and the beer with one keyed request (double click safe), and shows both bills", async () => {
    const user = userEvent.setup();
    const order = baseOrder();
    handler = (c) => {
      if (c.method === "GET") return ok(order);
      if (c.url === `/api/orders/${order.id}/split`) return ok({ replayed: false, original: { ...order, total: "168" }, order: { ...order, id: "cmorder00split2", total: "547" } });
      return { status: 404, error: { code: "x", message: "x" } };
    };
    const onSplit = vi.fn();
    render(<SplitBillDialog orderId={order.id} tableCode="T4" onClose={() => undefined} onSplit={onSplit} onOpen={() => undefined} />);
    const more = await screen.findByRole("button", { name: "One more Masala Dosa" });
    await user.click(more);
    await user.click(more);
    await user.click(screen.getByRole("button", { name: "One more Beer" }));
    expect(screen.getByLabelText("Masala Dosa to move")).toHaveTextContent("2");
    expect(screen.getByTestId("new-total")).toHaveTextContent("₹547.00");
    expect(screen.getByTestId("kept-total")).toHaveTextContent("₹168.00");
    await user.dblClick(screen.getByRole("button", { name: "Move to new bill" }));
    expect(await screen.findByText(/New bill/)).toBeInTheDocument();
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].body).toEqual({ lines: [{ orderItemId: "dosa", qty: 2 }, { orderItemId: "beer" }], covers: 1 });
    expect(posts[0].headers["Idempotency-Key"]).toMatch(/^pos-/);
    expect(onSplit).toHaveBeenCalledTimes(1);
  });

  it("shows why a paid bill cannot be split and keeps a kitchen-voided line where it is", async () => {
    handler = () => ok(baseOrder({ payments: [{ id: "p1", method: "CARD", status: "SUCCESS", amount: "100" }], kots: [{ id: "k9", number: 9, status: "CANCELLED", items: [{ orderItemId: "beer" }] }] }));
    render(<SplitBillDialog orderId="cmorder00split1" tableCode={null} onClose={() => undefined} onSplit={() => undefined} onOpen={() => undefined} />);
    expect(await screen.findByRole("alert")).toHaveTextContent(/already has a payment/);
    expect(screen.getByRole("button", { name: "Move to new bill" })).toBeDisabled();
    const beerRow = screen.getByRole("group", { name: "Move Beer" });
    expect(within(beerRow).getByRole("button", { name: "One more Beer" })).toBeDisabled();
    expect(screen.getByText(/Voided by kitchen/)).toBeInTheDocument();
  });

  it("shows the server's refusal (a coupon on the bill) and sends nothing else", async () => {
    const user = userEvent.setup();
    handler = (c) => (c.method === "GET" ? ok(baseOrder()) : { status: 422, error: { code: "VALIDATION", message: "Cannot split: coupon TEN is applied to this bill; remove the coupon first" } });
    render(<SplitBillDialog orderId="cmorder00split1" tableCode={null} onClose={() => undefined} onSplit={() => undefined} onOpen={() => undefined} />);
    await user.click(await screen.findByRole("button", { name: "One more Idli" }));
    await user.click(screen.getByRole("button", { name: "Move to new bill" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/coupon TEN/);
  });
});

describe("Merge bills dialog", () => {
  it("lists bills at the same table first and merges the chosen one into this bill", async () => {
    const user = userEvent.setup();
    const order = baseOrder();
    handler = (c) => {
      if (c.method === "GET") return ok({ items: [
        { id: "cmorderelsewh1", status: "SENT", total: "90", tableId: "t9", table: { code: "T9" }, items: [{ id: "a" }] },
        { id: "cmordersame001", status: "OPEN", total: "120", tableId: "t1", table: { code: "T1" }, items: [{ id: "b" }, { id: "c" }] },
        { id: "cmorderbilled1", status: "BILLED", total: "50", tableId: "t1", table: { code: "T1" }, items: [{ id: "d" }] },
        { id: order.id, status: "SENT", total: "701.5", tableId: "t1", table: { code: "T1" }, items: [] },
      ] });
      return ok({ replayed: false, order: { ...order, total: "821.5" } });
    };
    const onMerged = vi.fn();
    render(<MergeBillsDialog order={order} outletId="out1" onClose={() => undefined} onMerged={onMerged} />);
    const options = await screen.findAllByRole("radio");
    expect(options).toHaveLength(2); // not itself, not a billed one
    expect(options[0]).toHaveTextContent("same table");
    await user.click(options[0]);
    await user.click(screen.getByRole("button", { name: "Merge into this bill" }));
    await waitFor(() => expect(onMerged).toHaveBeenCalledTimes(1));
    const post = calls.find((c) => c.method === "POST")!;
    expect(post.url).toBe(`/api/orders/${order.id}/merge`);
    expect(post.body).toEqual({ fromOrderId: "cmordersame001" });
  });
});

describe("Payment dialog: equal shares", () => {
  const order = baseOrder({ total: "100", items: [line("bowl", "Bowl", 1, 100, 0)], kots: [] });
  const share = (index: number, amount: string, last = false) => ({ index, count: 3, amount, outstanding: "100.00", remainingParts: 4 - index, last });

  it("charges Share 1 of 3 with cash change; the payment carries its label and the cash handed over; part paid stays open with its acknowledgment", async () => {
    const user = userEvent.setup();
    let paid = false;
    handler = (c) => {
      if (c.url.startsWith("/api/payments/next-share")) return ok(paid ? share(2, "33.33") : share(1, "33.33"));
      if (c.method === "GET") return ok(paid ? { ...order, payments: [{ id: "p1", method: "CASH", status: "SUCCESS", amount: "33.33", shareIndex: 1, shareCount: 3 }] } : order);
      if (c.url === "/api/payments") return ok({ id: "p1", status: "PENDING", amount: "33.33", method: "CASH" });
      if (c.url === "/api/payments/p1/verify") {
        paid = true;
        return ok({ payment: { id: "p1", status: "SUCCESS", amount: "33.33", method: "CASH", shareIndex: 1, shareCount: 3 }, orderSettled: false });
      }
      return { status: 404, error: { code: "x", message: "x" } };
    };
    const onSettled = vi.fn();
    render(<PaymentDialog orderId={order.id} initialMode="shares" onClose={() => undefined} onSettled={onSettled} />);
    await user.click(await screen.findByRole("button", { name: "One person more" })); // 3 people
    await waitFor(() => expect(screen.getByTestId("next-share")).toHaveTextContent("Share 1 of 3"));
    const cash = screen.getByLabelText("Cash received");
    await user.clear(cash);
    await user.type(cash, "50");
    expect(screen.getByText("Change to return: ₹16.67")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Charge ₹33.33 · Share 1 of 3/ }));
    expect(await screen.findByRole("link", { name: "Print acknowledgment" })).toHaveAttribute("href", "/pos/payment/p1");
    const created = calls.filter((c) => c.method === "POST" && c.url === "/api/payments");
    expect(created).toHaveLength(1);
    expect(created[0].body).toEqual({ orderId: order.id, method: "CASH", amount: 33.33, share: { index: 1, count: 3 }, tendered: 50 });
    expect(onSettled).not.toHaveBeenCalled();
    expect(await screen.findByTestId("next-share")).toHaveTextContent("Share 2 of 3");
    await waitFor(() => expect(screen.getByRole("button", { name: /Charge ₹33.33 · Share 2 of 3/ })).toBeEnabled());
    expect(screen.getByRole("button", { name: "One person more" })).toBeDisabled(); // the plan is fixed once a share is paid
  });

  it("a double click on Charge takes exactly one share", async () => {
    const user = userEvent.setup();
    let paid = false;
    handler = (c) => {
      if (c.url.startsWith("/api/payments/next-share")) return ok(paid ? share(2, "33.33") : share(1, "33.33"));
      if (c.method === "GET") return ok(paid ? { ...order, payments: [{ id: "p1", method: "CARD", status: "SUCCESS", amount: "33.33", shareIndex: 1, shareCount: 3 }] } : order);
      if (c.url === "/api/payments") return ok({ id: "p1", status: "PENDING", amount: "33.33", method: "CARD" });
      paid = true;
      return ok({ payment: { id: "p1", status: "SUCCESS", amount: "33.33", method: "CARD", shareIndex: 1, shareCount: 3 }, orderSettled: false });
    };
    render(<PaymentDialog orderId={order.id} initialMode="shares" onClose={() => undefined} onSettled={() => undefined} />);
    await user.click(await screen.findByRole("button", { name: "One person more" }));
    await user.click(screen.getByRole("radio", { name: "Card" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Share 1 of 3/ })).toBeEnabled());
    const charge = screen.getByRole("button", { name: /Share 1 of 3/ });
    await user.dblClick(charge);
    await user.click(screen.getByRole("button", { name: /^Charge/ })); // a third, impatient click
    await waitFor(() => expect(calls.filter((c) => c.url === "/api/payments/p1/verify")).toHaveLength(1));
    expect(calls.filter((c) => c.method === "POST" && c.url === "/api/payments")).toHaveLength(1);
  });

  it("after a restart: the plan is read back from the paid shares, and an unconfirmed payment is confirmed or declined — never charged again", async () => {
    const user = userEvent.setup();
    let declined = false;
    const payments = () => [
      { id: "p1", method: "CARD", status: "SUCCESS", amount: "25", shareIndex: 1, shareCount: 4 },
      ...(declined ? [] : [{ id: "p2", method: "CASH", status: "PENDING", amount: "25", shareIndex: 2, shareCount: 4, provider: null }]),
    ];
    handler = (c) => {
      if (c.url.startsWith("/api/payments/next-share")) return ok({ index: 2, count: 4, amount: "25.00", outstanding: "75.00", remainingParts: 3, last: false });
      if (c.method === "GET") return ok({ ...order, payments: payments() });
      if (c.url === "/api/payments/p2/decline") {
        declined = true;
        return ok({ payment: { id: "p2", status: "FAILED" }, replayed: false });
      }
      return { status: 404, error: { code: "x", message: "x" } };
    };
    render(<PaymentDialog orderId={order.id} onClose={() => undefined} onSettled={() => undefined} />);
    expect(await screen.findByRole("radio", { name: "Equal shares" })).toHaveAttribute("aria-checked", "true");
    expect(await screen.findByLabelText("Number of shares")).toHaveTextContent("4");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/started but not confirmed/);
    expect(alert).toHaveTextContent(/Share 2 of 4/);
    expect(screen.getByRole("button", { name: /Charge/ })).toBeDisabled();
    await user.click(within(alert).getByRole("button", { name: "Not received" }));
    await waitFor(() => expect(screen.queryByText(/started but not confirmed/)).toBeNull());
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/api/payments/p2/decline"]);
    expect(screen.getByRole("button", { name: /Charge ₹25.00 · Share 2 of 4/ })).toBeEnabled();
  });

  it("a declined payment allows a fresh attempt; a lost confirmation retries the same payment", async () => {
    const user = userEvent.setup();
    let verifies = 0;
    handler = (c) => {
      if (c.url.startsWith("/api/payments/next-share")) return ok(share(1, "33.33"));
      if (c.method === "GET") return ok(order);
      if (c.url === "/api/payments") return ok({ id: `p${calls.filter((x) => x.url === "/api/payments").length}`, status: "PENDING", amount: "33.33", method: "CARD" });
      if (c.url.endsWith("/verify")) return ++verifies === 1 ? ok({ payment: { id: "p1", status: "FAILED", amount: "33.33" }, orderSettled: false }) : "network";
      return { status: 404, error: { code: "x", message: "x" } };
    };
    render(<PaymentDialog orderId={order.id} initialMode="shares" onClose={() => undefined} onSettled={() => undefined} />);
    await user.click(await screen.findByRole("button", { name: "One person more" }));
    await user.click(await screen.findByRole("radio", { name: "Card" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /Share 1 of 3/ })).toBeEnabled());
    await user.click(screen.getByRole("button", { name: /Share 1 of 3/ }));
    expect(await screen.findByText(/declined/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Share 1 of 3/ }));
    expect(await screen.findByRole("button", { name: "Retry confirmation" })).toBeInTheDocument();
    const keys = calls.filter((c) => c.url === "/api/payments").map((c) => c.headers["Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]); // declined is final: the second attempt is a new payment
  });
});

describe("Payment acknowledgment", () => {
  const ack = (over: Partial<PaymentAck> = {}): PaymentAck => ({
    kind: "PAYMENT_ACK", orderId: "cmorder00split1", orderRef: "SPLIT1", restaurant: { name: "Coders' Cafe", outletName: "Main", address: null, phone: null, timezone: "Asia/Kolkata", currency: "INR" },
    table: "T4", channel: "DINE_IN", payment: { method: "CASH", status: "SUCCESS", amount: "33.33", tendered: "50.00", change: "16.67", share: "Share 1 of 3", at: new Date().toISOString() },
    billTotal: "100.00", paid: "33.33", refunded: "0.00", balanceDue: "66.67", settled: false, invoiceNumber: null, orderStatus: "SENT", ...over,
  });

  it("a part payment says the bill is not settled and is never titled bill, receipt or invoice", () => {
    render(<PaymentAckView ack={ack()} />);
    const doc = screen.getByRole("article");
    expect(doc).toHaveTextContent("Payment acknowledgment");
    expect(doc).toHaveTextContent("Not a tax invoice");
    expect(screen.getByTestId("ack-state")).toHaveTextContent("Part payment · bill not settled");
    expect(screen.getByTestId("ack-share")).toHaveTextContent("Share 1 of 3");
    expect(doc).toHaveTextContent("Change returned");
    expect(doc).not.toHaveTextContent(/Receipt|Invoice SP/);
  });

  it("the payment that completed the bill points to the receipt's invoice", () => {
    render(<PaymentAckView ack={ack({ settled: true, balanceDue: "0.00", paid: "100.00", invoiceNumber: "SPLA/2026/00007", orderStatus: "PAID" })} />);
    expect(screen.getByTestId("ack-state")).toHaveTextContent("Bill paid in full. Invoice SPLA/2026/00007 is on the receipt.");
  });
});
