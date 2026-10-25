// @vitest-environment jsdom
/**
 * Printers screen, RESTORA Desktop: the printers installed in Windows (an Epson TM on USB with its driver) are listed
 * with a silent test print through the desktop bridge; outside the desktop app the panel is absent.
 */
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WindowsPrintersPanel } from "@/features/backoffice/integrations";

afterEach(() => {
  cleanup();
  delete (globalThis as { aharosDesktop?: unknown }).aharosDesktop;
});

const bridge = (testPrint: (name?: string) => Promise<unknown>) => {
  (globalThis as { aharosDesktop?: unknown }).aharosDesktop = {
    printers: vi.fn(async () => [
      { name: "EPSON TM-T82III Receipt", displayName: "EPSON TM-T82III Receipt", isDefault: true },
      { name: "Microsoft Print to PDF", displayName: "Microsoft Print to PDF", isDefault: false },
    ]),
    testPrint: vi.fn(testPrint),
  };
  return (globalThis as unknown as { aharosDesktop: { testPrint: ReturnType<typeof vi.fn> } }).aharosDesktop;
};

describe("Windows printers on the Printers screen", () => {
  it("is absent outside RESTORA Desktop", () => {
    const { container } = render(<WindowsPrintersPanel />);
    expect(container).toBeEmptyDOMElement();
  });

  it("lists the Windows printers, marks the default and test-prints the chosen one", async () => {
    const b = bridge(async () => ({ ok: true, driver: "system", simulated: false, deviceName: "EPSON TM-T82III Receipt" }));
    render(<WindowsPrintersPanel />);
    expect(await screen.findByText("EPSON TM-T82III Receipt")).toBeInTheDocument();
    expect(screen.getByText("Windows default")).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole("button", { name: "Test print" })[0]);
    expect(b.testPrint).toHaveBeenCalledWith("EPSON TM-T82III Receipt");
    expect(await screen.findByText(/Sent to Windows\. Check the paper/)).toBeInTheDocument();
  });

  it("shows a failed test print plainly (printer off, out of paper, driver error)", async () => {
    bridge(async () => ({ ok: false, driver: "system", error: "Print job failed" }));
    render(<WindowsPrintersPanel />);
    await userEvent.click((await screen.findAllByRole("button", { name: "Test print" }))[0]);
    await waitFor(() => expect(screen.getByText("Failed: Print job failed")).toBeInTheDocument());
  });
});
