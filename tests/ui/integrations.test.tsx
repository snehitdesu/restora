// @vitest-environment jsdom
/**
 * Phase 7 screens in a DOM: connections show their real mode (MOCK / SANDBOX /
 * LIVE) and health, secrets are never displayed and the save posts them
 * write-only; the outbox offers retry for failed deliveries; printers show
 * simulated vs network, test print and retry; the receipt page's printer
 * actions dedupe and ask a reason for reprints.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { IntegrationsScreen, PrintersScreen, printerCoverageGaps, printerTroubleshooting } from "@/features/backoffice/integrations";
import { PrinterActions } from "@/features/billing/PrinterActions";
import { state, installFetch, teardown, renderAs, posts } from "./harness";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }), usePathname: () => "/settings/integrations" }));
beforeEach(installFetch);
afterEach(teardown);

const at = "2026-10-05T06:30:00.000Z";
const connections = [
  { id: "c1", kind: "PAYMENT", provider: "razorpay", outletId: null, externalRef: "acc_1", status: "CONNECTED", mode: "SANDBOX", declaredMode: "SANDBOX", configured: true, hasWebhookSecret: true, hasCredentials: false, config: null, lastCheckedAt: at, lastSuccessAt: at, lastFailureAt: null, lastError: null },
  { id: "c2", kind: "MESSAGING", provider: "mock", outletId: null, externalRef: null, status: "CONNECTED", mode: "MOCK", declaredMode: "SANDBOX", configured: true, hasWebhookSecret: false, hasCredentials: false, config: { channel: "SMS", templates: { PAYMENT_RECEIVED: true } }, lastCheckedAt: null, lastSuccessAt: null, lastFailureAt: at, lastError: "Provider unreachable" },
];

describe("integrations screen", () => {
  it("shows modes and health; tests a connection; never shows a secret; saves credentials write-only", async () => {
    state.routes = {
      "GET /api/integrations": () => ({ connections, deployment: { payment: { provider: "mock", mode: "MOCK", configured: true, note: "Test gateway — no money moves" }, mockProvidersAllowed: true } }),
      "POST /api/integrations/c1/test": () => connections[0],
      "POST /api/integrations": () => ({ id: "c3" }),
    };
    renderAs(<IntegrationsScreen />, ["integration.manage"]);
    const table = await screen.findByRole("table", { name: "Connections" });
    const pay = within(table).getByText("razorpay").closest("tr")!;
    expect(pay).toHaveTextContent("SANDBOX");
    const msg = within(table).getAllByText("mock")[0].closest("tr")!;
    expect(msg).toHaveTextContent("MOCK");
    expect(msg).toHaveTextContent("Provider unreachable");
    expect(screen.getByTestId("deployment-payment")).toHaveTextContent("Test gateway — no money moves");
    await userEvent.click(within(pay).getByRole("button", { name: "Test" }));
    await waitFor(() => expect(posts().some((p) => p.path === "/api/integrations/c1/test")).toBe(true));

    await userEvent.click(screen.getByRole("button", { name: /Connect/ }));
    const dlg = await screen.findByRole("dialog", { name: "Connect an integration" });
    // E-mail (Gmail / SMTP) is the default messaging provider since 2026-11-19; pick Twilio for SMS.
    await userEvent.selectOptions(within(dlg).getByLabelText(/^Provider/), "twilio");
    await userEvent.type(within(dlg).getByLabelText(/Account SID/), `AC${"d".repeat(32)}`);
    await userEvent.type(within(dlg).getByLabelText(/Auth token/), "secret-token-value-123456");
    expect(within(dlg).getByLabelText(/Auth token/)).toHaveAttribute("type", "password");
    await userEvent.click(within(dlg).getByRole("checkbox", { name: "Payment received" }));
    await userEvent.click(within(dlg).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts().some((p) => p.path === "/api/integrations" && p.method === "POST")).toBe(true));
    const sent = posts().find((p) => p.path === "/api/integrations" && p.method === "POST")!;
    expect(sent.body).toMatchObject({ kind: "MESSAGING", provider: "twilio", mode: "SANDBOX", credentials: { authToken: "secret-token-value-123456" }, config: { templates: { PAYMENT_RECEIVED: true, ORDER_READY: false } } });
  });

  it("e-mail: connect the restaurant's Gmail (App password, write-only), e-mail the bill, and send a test e-mail", async () => {
    const smtp = { ...connections[1], id: "c9", provider: "smtp", mode: "LIVE", declaredMode: "LIVE", hasCredentials: true, config: { emailBill: true }, lastFailureAt: null, lastError: null };
    state.routes = {
      "GET /api/integrations": () => ({ connections: [...connections, smtp], deployment: { payment: { provider: "mock", mode: "MOCK", configured: true }, mockProvidersAllowed: true } }),
      "POST /api/integrations": () => ({ id: "c9" }),
      "POST /api/integrations/c9/test-email": () => ({ ok: true, error: null, target: "o***@example.com" }),
    };
    renderAs(<IntegrationsScreen />, ["integration.manage"]);
    const table = await screen.findByRole("table", { name: "Connections" });
    expect(within(table).getByText("E-mail: Gmail / SMTP")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: /Connect/ }));
    const dlg = await screen.findByRole("dialog", { name: "Connect an integration" });
    expect(within(dlg).getByLabelText(/^Provider/)).toHaveValue("smtp");
    expect(within(dlg).getByLabelText(/^Mail server/)).toHaveValue("smtp.gmail.com"); // the Gmail preset
    await userEvent.type(within(dlg).getByLabelText(/^E-mail address \(login\)/), "coderscafe@gmail.com");
    await userEvent.type(within(dlg).getByLabelText(/^App password/), "abcd efgh ijkl mnop");
    expect(within(dlg).getByLabelText(/^App password/)).toHaveAttribute("type", "password");
    expect(within(dlg).queryByRole("checkbox", { name: "Payment received" })).toBeNull(); // SMS order messages are not e-mail options
    await userEvent.click(within(dlg).getByRole("checkbox", { name: /E-mail the bill to the guest when it is paid/ }));
    await userEvent.click(within(dlg).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts().some((p) => p.path === "/api/integrations" && p.method === "POST")).toBe(true));
    expect(posts().find((p) => p.path === "/api/integrations" && p.method === "POST")!.body).toMatchObject({
      kind: "MESSAGING", provider: "smtp",
      credentials: { host: "smtp.gmail.com", port: "465", secure: "true", user: "coderscafe@gmail.com", pass: "abcd efgh ijkl mnop", from: "coderscafe@gmail.com" },
      config: { emailBill: true },
    });

    const row = within(table).getByText("E-mail: Gmail / SMTP").closest("tr")!;
    await userEvent.click(within(row).getByRole("button", { name: "Send test e-mail" }));
    const t = await screen.findByRole("dialog", { name: "Send a test e-mail" });
    await userEvent.type(within(t).getByLabelText(/Send to/), "owner@example.com");
    await userEvent.click(within(t).getByRole("button", { name: "Send" }));
    expect(await within(t).findByTestId("test-email-result")).toHaveTextContent("Sent to o***@example.com");
    expect(posts().find((p) => p.path === "/api/integrations/c9/test-email")!.body).toEqual({ to: "owner@example.com" });
  });

  it("outbox lists deliveries with masked targets and retries failed ones", async () => {
    state.routes = {
      "GET /api/integrations": () => ({ connections, deployment: { payment: { provider: "mock", mode: "MOCK", configured: true }, mockProvidersAllowed: true } }),
      "GET /api/integrations/deliveries": () => [{ id: "d1", kind: "MESSAGE", provider: "twilio", mode: "SANDBOX", target: "+91******3210", status: "FAILED", attempts: 1, maxAttempts: 3, lastError: "Provider returned 503", sourceType: "Order", sourceId: "o1", createdAt: at, sentAt: null }],
      "POST /api/integrations/deliveries/d1/retry": () => ({}),
    };
    renderAs(<IntegrationsScreen />, ["integration.manage"]);
    await userEvent.click(await screen.findByRole("tab", { name: "Outbox" }));
    const row = (await screen.findByText("+91******3210")).closest("tr")!;
    expect(row).toHaveTextContent("Provider returned 503");
    await userEvent.click(within(row).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posts().some((p) => p.path === "/api/integrations/deliveries/d1/retry")).toBe(true));
  });
});

describe("printers screen + receipt actions", () => {
  it("lists printers with their mode, runs a test print and retries a failed job", async () => {
    state.routes = {
      "GET /api/print/printers": () => [
        { id: "p1", name: "Front", role: "RECEIPT", station: null, transport: "NETWORK_ESCPOS", host: "192.168.1.50", port: 9100, width: 42, cashDrawer: true, autoPrint: true, active: true, lastStatus: "OFFLINE", lastError: "Printer unreachable", lastSeenAt: null, mode: "LIVE" },
        { id: "p2", name: "Sim", role: "KOT", station: "BAR", transport: "SIMULATED", host: null, port: 9100, width: 32, cashDrawer: false, autoPrint: true, active: true, lastStatus: "ONLINE", lastError: null, lastSeenAt: at, mode: "MOCK" },
      ],
      "GET /api/print/jobs": () => [{ id: "j1", kind: "RECEIPT", status: "FAILED", attempts: 1, lastError: "Printer unreachable", printerId: "p1", sourceType: "Order", sourceId: "o1", reason: null, createdAt: at, printedAt: null }],
      "POST /api/print/printers/p1/test": () => ({ status: "FAILED" }),
      "POST /api/print/jobs/j1/retry": () => ({ status: "PRINTED" }),
    };
    renderAs(<PrintersScreen />, ["outlet.manage", "payment.take", "order.view"]);
    const printers = await screen.findByRole("table", { name: "Printers" });
    expect(within(printers).getByText("Front").closest("tr")).toHaveTextContent("192.168.1.50:9100");
    expect(within(printers).getByText("Sim").closest("tr")).toHaveTextContent("MOCK");
    await userEvent.click(within(within(printers).getByText("Front").closest("tr")!).getByRole("button", { name: "Test print" }));
    const jobs = await screen.findByRole("table", { name: "Print jobs" });
    await userEvent.click(within(jobs).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(posts().map((p) => p.path)).toEqual(expect.arrayContaining(["/api/print/printers/p1/test", "/api/print/jobs/j1/retry"])));
  });

  it("cloud-hosted with print stations: the Owner adds the counter PC's Windows printer by its exact name", async () => {
    state.routes = {
      "GET /api/print/printers": () => [],
      "GET /api/print/jobs": () => [],
      "GET /api/print/capabilities": () => ({ windowsPrinters: "print-station" }),
      "POST /api/print/printers": (c) => ({ id: "w9", ...c.body }),
    };
    renderAs(<PrintersScreen />, ["outlet.manage", "payment.take", "order.view"]);
    await userEvent.click(await screen.findByRole("button", { name: /Add printer/ }));
    await userEvent.type(screen.getByLabelText(/^Name/), "Counter Epson");
    await waitFor(() => expect(screen.getByRole("option", { name: "Windows printer at a counter PC (print station)" })).toBeInTheDocument());
    expect(screen.queryByRole("option", { name: /on this computer/ })).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText(/^Connection/), "WINDOWS");
    await userEvent.type(screen.getByLabelText(/^Windows printer name/), "EPSON TM-T88V Receipt");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(posts().find((p) => p.path === "/api/print/printers")?.body).toMatchObject({ transport: "WINDOWS", windowsPrinterName: "EPSON TM-T88V Receipt", cashDrawer: false }));
  });

  it("a hosted restaurant without print stations is not offered Windows printers", async () => {
    state.routes = { "GET /api/print/printers": () => [], "GET /api/print/jobs": () => [], "GET /api/print/capabilities": () => ({ windowsPrinters: "none" }) };
    renderAs(<PrintersScreen />, ["outlet.manage", "payment.take", "order.view"]);
    await userEvent.click(await screen.findByRole("button", { name: /Add printer/ }));
    await waitFor(() => expect(state.calls.some((c) => c.path === "/api/print/capabilities")).toBe(true));
    expect(screen.queryByRole("option", { name: /Windows printer/ })).toBeNull();
  });

  it("RESTORA Desktop: adds a USB printer as a Windows printer for receipts + KOTs; shows 'sent to Windows', never 'printed'", async () => {
    (globalThis as { aharosDesktop?: unknown }).aharosDesktop = {
      printers: vi.fn(async () => [{ name: "EPSON TM-T82III Receipt", displayName: "EPSON TM-T82III Receipt", isDefault: true }]),
      testPrint: vi.fn(async () => ({ ok: true })),
    };
    try {
      state.routes = {
        "GET /api/print/printers": () => [
          { id: "w1", name: "Counter Epson", role: "BOTH", station: null, transport: "WINDOWS", host: null, port: 9100, windowsPrinterName: "EPSON TM-T82III Receipt", width: 48, paperWidthMm: 80, cashDrawer: false, autoPrint: true, autoReceipt: true, active: true, lastStatus: "UNKNOWN", lastError: null, lastSeenAt: at, mode: "LIVE" },
        ],
        "GET /api/print/jobs": () => [
          { id: "j1", kind: "KOT", status: "SPOOLED", attempts: 1, lastError: null, printerId: "w1", sourceType: "Kot", sourceId: "k1", reason: null, createdAt: at, printedAt: null, claimedAt: at, nextAttemptAt: null },
          { id: "j2", kind: "KOT", status: "FAILED", attempts: 1, lastError: "Windows does not list the printer", printerId: "w1", sourceType: "Kot", sourceId: "k2", reason: null, createdAt: at, printedAt: null, claimedAt: at, nextAttemptAt: at },
        ],
        "POST /api/print/printers": (c) => ({ id: "w2", ...c.body }),
      };
      renderAs(<PrintersScreen />, ["outlet.manage", "payment.take", "order.view"]);
      const printers = await screen.findByRole("table", { name: "Printers" });
      const row = within(printers).getByText("Counter Epson").closest("tr")!;
      expect(row).toHaveTextContent("Receipts + KOT · all stations");
      expect(row).toHaveTextContent("Windows: EPSON TM-T82III Receipt · 80 mm");
      expect(row).toHaveTextContent("Receipt prints when paid");
      expect(within(row).queryByRole("button", { name: "Check" })).toBeNull(); // Windows owns its status
      const jobs = await screen.findByRole("table", { name: "Print jobs" });
      expect(jobs).toHaveTextContent("Sent to Windows (paper not confirmed)");
      expect(jobs).not.toHaveTextContent(/\bPrinted\b/);
      expect(jobs).toHaveTextContent("Tries again by itself");

      await userEvent.click(screen.getByRole("button", { name: /Add printer/ }));
      await userEvent.type(screen.getByLabelText(/^Name/), "Kitchen Epson");
      await userEvent.selectOptions(screen.getByLabelText(/^Prints/), "BOTH");
      expect(screen.getByLabelText(/^Connection/)).toHaveValue("WINDOWS");
      await waitFor(() => expect(screen.getByRole("option", { name: "EPSON TM-T82III Receipt" })).toBeInTheDocument());
      await userEvent.selectOptions(screen.getByRole("combobox", { name: /^Windows printer(?!s)/ }), "EPSON TM-T82III Receipt");
      await userEvent.selectOptions(screen.getByLabelText(/^Paper/), "58");
      expect(screen.getByLabelText(/^Characters/)).toHaveValue(32);
      await userEvent.type(screen.getByLabelText(/^Kitchen station/), "KITCHEN");
      expect(screen.queryByLabelText("Cash drawer connected")).toBeNull();
      // Owner, 2026-11-19: a new bill printer prints the bill by itself when it is paid; large KOT print starts off.
      expect(screen.getByLabelText("Print the receipt automatically when the bill is paid")).toBeChecked();
      expect(screen.getByLabelText("Large print on kitchen tickets (double size)")).not.toBeChecked();
      await userEvent.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(posts().find((p) => p.path === "/api/print/printers")?.body).toMatchObject({
        name: "Kitchen Epson", role: "BOTH", station: "KITCHEN", transport: "WINDOWS", windowsPrinterName: "EPSON TM-T82III Receipt", paperWidthMm: 58, width: 32, cashDrawer: false, autoPrint: true, autoReceipt: true, kotDoubleSize: false, host: null,
      }));
    } finally {
      delete (globalThis as { aharosDesktop?: unknown }).aharosDesktop;
    }
  });

  it("receipt to a Windows printer: says it was sent to Windows, not that it printed", async () => {
    state.routes = { "POST /api/print/orders/o8/receipt": () => ({ status: "QUEUED", duplicate: false, lastError: null }) };
    renderAs(<PrinterActions orderId="o8" />, ["order.view"]);
    await userEvent.click(screen.getByRole("button", { name: "Send to printer" }));
    expect(await screen.findByText(/Sent to this computer's Windows printer\. Check the paper/)).toBeInTheDocument();
  });

  it("receipt: the first send dedupes, a reprint needs a reason", async () => {
    let n = 0;
    state.routes = { "POST /api/print/orders/o9/receipt": (c) => (c.body?.reprint ? { status: "PRINTED", duplicate: false, lastError: null } : ++n === 1 ? { status: "PRINTED", duplicate: false, lastError: null } : { status: "PRINTED", duplicate: true, lastError: null }) };
    renderAs(<PrinterActions orderId="o9" />, ["order.view"]);
    await userEvent.click(screen.getByRole("button", { name: "Send to printer" }));
    expect(await screen.findByText("Printed.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Send to printer" }));
    expect(await screen.findByText(/Already sent to the printer/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reprint" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Reprint reason"), "Guest copy");
    await userEvent.click(screen.getByRole("button", { name: "Reprint" }));
    await waitFor(() => expect(posts().at(-1)!.body).toEqual({ reprint: true, reason: "Guest copy" }));
  });
});

/** Must-do (hardware): guided first printer, a test page straight after adding, and what nothing prints. */
describe("printer setup guide", () => {
  const net = { id: "n1", name: "Kitchen LAN", role: "KOT", station: null, transport: "NETWORK_ESCPOS", host: "192.168.1.60", port: 9100, windowsPrinterName: null, width: 42, paperWidthMm: 80, cashDrawer: false, autoPrint: true, autoReceipt: false, active: true, lastStatus: "UNKNOWN", lastError: null, lastSeenAt: null, mode: "LIVE" };

  it("no printer yet: three steps and an add button; a new printer gets a test page and a did-it-print question", async () => {
    let added = false;
    state.routes = {
      "GET /api/print/printers": () => (added ? [net] : []),
      "GET /api/print/jobs": () => [],
      "GET /api/print/capabilities": () => ({ windowsPrinters: "none" }),
      "POST /api/print/printers": (c) => { added = true; return { ...net, ...c.body, id: "n1" }; },
      "POST /api/print/printers/n1/test": () => ({ status: "PRINTED" }),
    };
    renderAs(<PrintersScreen />, ["outlet.manage", "payment.take", "order.view"]);
    const guide = await screen.findByRole("region", { name: "Set up a printer" });
    expect(guide).toHaveTextContent("sends a test page straight away");
    await userEvent.click(within(guide).getByRole("button", { name: /Add your first printer/ }));
    await userEvent.type(screen.getByLabelText(/^Name/), "Kitchen LAN");
    await userEvent.type(screen.getByLabelText(/IP address|Host/), "192.168.1.60");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    const check = await screen.findByRole("region", { name: "Test print for Kitchen LAN" });
    await waitFor(() => expect(posts().some((p) => p.path === "/api/print/printers/n1/test")).toBe(true));
    await userEvent.click(await within(check).findByRole("button", { name: "No" }));
    expect(check).toHaveTextContent("same network, and the port is 9100");
    await userEvent.click(within(check).getByRole("button", { name: "Send the test page again" }));
    await userEvent.click(await within(check).findByRole("button", { name: "Yes, it printed" }));
    expect(check).toHaveTextContent("Kitchen LAN is ready.");
  });

  it("says when no printer takes kitchen tickets or bills", () => {
    expect(printerCoverageGaps([])).toEqual(["kitchen", "bills"]);
    expect(printerCoverageGaps([{ role: "BOTH", active: true }])).toEqual([]);
    expect(printerCoverageGaps([{ role: "KOT", active: true }, { role: "RECEIPT", active: false }])).toEqual(["bills"]);
    expect(printerTroubleshooting({ transport: "WINDOWS" }).join(" ")).toMatch(/Windows lists it/);
    expect(printerTroubleshooting({ transport: "SIMULATED" })[0]).toMatch(/Simulated/);
  });
});

