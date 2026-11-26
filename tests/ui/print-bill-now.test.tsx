// @vitest-environment jsdom
/** PrintBillNow (Owner 2026-11-22): one tap prints the bill silently; a second tap offers a marked copy; no printer → browser page. */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PrintBillNow } from "@/features/billing/PrintBillNow";
import { fail, installFetch, posts, state, teardown } from "./harness";

beforeEach(installFetch);
afterEach(teardown);

const PATH = "POST /api/print/orders/o1/receipt";

describe("PrintBillNow", () => {
  it("prints on the receipt printer without a dialog", async () => {
    state.routes = { [PATH]: () => ({ status: "QUEUED", duplicate: false, lastError: null }) };
    const print = vi.spyOn(window, "print").mockImplementation(() => {});
    render(<PrintBillNow orderId="o1" />);
    await userEvent.click(screen.getByRole("button", { name: "Print bill" }));
    expect(await screen.findByText("Sent to the printer.")).toBeInTheDocument();
    expect(posts()[0].body).toEqual({});
    expect(print).not.toHaveBeenCalled();
  });

  it("already printed for this amount: offers a copy, sent as a reprint with its reason", async () => {
    state.routes = { [PATH]: (c) => (c.body.reprint ? { status: "QUEUED", duplicate: false, lastError: null } : { status: "SPOOLED", duplicate: true, lastError: null }) };
    render(<PrintBillNow orderId="o1" />);
    await userEvent.click(screen.getByRole("button", { name: "Print bill" }));
    expect(await screen.findByText("Already printed for this amount.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Print a copy" }));
    expect(await screen.findByText("Sent to the printer.")).toBeInTheDocument();
    expect(posts()[1].body).toEqual({ reprint: true, reason: "Extra copy" });
  });

  it("a failed print says so, with where to retry", async () => {
    state.routes = { [PATH]: () => ({ status: "FAILED", duplicate: false, lastError: "Printer offline" }) };
    render(<PrintBillNow orderId="o1" />);
    await userEvent.click(screen.getByRole("button", { name: "Print bill" }));
    expect(await screen.findByText(/Not printed: Printer offline/)).toBeInTheDocument();
  });

  it("no receipt printer at this outlet: goes to the bill page to print from the browser", async () => {
    state.routes = { [PATH]: () => fail(422, "ValidationError", "No receipt printer is set up at this outlet") };
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    render(<PrintBillNow orderId="o1" />);
    await userEvent.click(screen.getByRole("button", { name: "Print bill" }));
    await vi.waitFor(() => expect(assign).toHaveBeenCalledWith("/pos/bill/o1?print=1&back=pos"));
  });
});
