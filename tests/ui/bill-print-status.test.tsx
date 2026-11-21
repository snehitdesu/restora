// @vitest-environment jsdom
/**
 * After "Paid in full" (Owner, 2026-11-19): the bill prints by itself on an automatic bill printer and the dialog says
 * what really happened to THAT print job; a bill printer without automatic printing prints on one tap, silently
 * (2026-11-22); with no bill printer at all, a single "Print bill" opens the browser dialog and returns to the POS. The dialog never claims paper came out.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BillPrintStatus } from "@/features/pos/components/BillPrintStatus";

type Call = { url: string; method: string };
let calls: Call[] = [];
let respond: (url: string, method: string) => unknown;

beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method });
    return new Response(JSON.stringify({ ok: true, data: respond(url, method) }), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const EPSON = { id: "p1", name: "EPSON TM-T88V Receipt", role: "BOTH", active: true, autoReceipt: true };
const job = (status: string, extra: Record<string, unknown> = {}) => ({ id: "j1", kind: "RECEIPT", status, lastError: null, printerId: "p1", sourceType: "Order", sourceId: "o1", reprintOfId: null, ...extra });

describe("BillPrintStatus", () => {
  it("automatic bill printer: follows this order's bill job and says it was sent (not 'printed')", async () => {
    respond = (url) => (url.startsWith("/api/print/printers") ? [EPSON] : [job("SPOOLED")]);
    render(<BillPrintStatus orderId="o1" outletId="out1" />);
    expect(await screen.findByText("Bill sent to EPSON TM-T88V Receipt.")).toBeInTheDocument();
    expect(screen.queryByText(/printed/i)).toBeNull();
    // It asked for THIS order's jobs at this outlet.
    expect(calls.some((c) => c.url.includes("/api/print/jobs?outletId=out1&orderId=o1"))).toBe(true);
    expect(screen.getByRole("link", { name: "View bill / print another copy" })).toHaveAttribute("href", "/pos/bill/o1");
  });

  it("a failed bill print shows the reason and retries THAT job on the printer", async () => {
    let retried = false;
    respond = (url, method) => {
      if (url.startsWith("/api/print/printers")) return [EPSON];
      if (url === "/api/print/jobs/j1/retry" && method === "POST") {
        retried = true;
        return job("QUEUED");
      }
      return [retried ? job("SPOOLED") : job("FAILED", { lastError: "Windows does not list the printer (unplugged?)" })];
    };
    render(<BillPrintStatus orderId="o1" outletId="out1" />);
    expect(await screen.findByText("Windows does not list the printer (unplugged?)")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Print from this screen" })).toHaveAttribute("href", "/pos/bill/o1?print=1&back=pos");
    await userEvent.click(screen.getByRole("button", { name: "Retry on EPSON TM-T88V Receipt" }));
    expect(await screen.findByText("Bill sent to EPSON TM-T88V Receipt.")).toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/print/jobs/j1/retry" && c.method === "POST")).toHaveLength(1);
  });

  it("a bill printer without automatic printing: 'Print bill' prints silently on it, no browser dialog (Owner 2026-11-22)", async () => {
    respond = (url) => (url.startsWith("/api/print/orders/") ? { status: "QUEUED", duplicate: false, lastError: null } : [{ ...EPSON, autoReceipt: false }]);
    render(<BillPrintStatus orderId="o1" outletId="out1" />);
    await userEvent.click(await screen.findByRole("button", { name: "Print bill" }));
    expect(await screen.findByText("Sent to the printer.")).toBeInTheDocument();
    expect(calls.filter((c) => c.url === "/api/print/orders/o1/receipt" && c.method === "POST")).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "Print bill" })).not.toBeInTheDocument();
  });

  it("no bill printer at all: one 'Print bill' that opens the print dialog and comes back to the POS", async () => {
    respond = () => [{ ...EPSON, role: "KOT", autoReceipt: false }];
    render(<BillPrintStatus orderId="o1" outletId="out1" />);
    expect(await screen.findByRole("link", { name: "Print bill" })).toHaveAttribute("href", "/pos/bill/o1?print=1&back=pos");
    expect(screen.getByText(/Settings → Printers/)).toBeInTheDocument();
    expect(calls.some((c) => c.url.startsWith("/api/print/jobs"))).toBe(false);
  });

  it("an unexpected answer from the server falls back to 'Print bill', never a broken dialog", async () => {
    respond = () => ({ unexpected: true });
    render(<BillPrintStatus orderId="o1" outletId="out1" />);
    expect(await screen.findByRole("link", { name: "Print bill" })).toBeInTheDocument();
  });
});
