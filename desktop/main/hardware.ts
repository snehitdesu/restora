/**
 * Hardware abstraction (main process only). The renderer reaches it through a
 * few validated IPC calls; it never gets device or filesystem access.
 *
 * Printers (receipt / KOT / kitchen) implement PrinterDriver:
 *  - "system": renders the job's HTML in a hidden, script-less window and prints
 *    it silently to a named OS printer through Chromium's printing stack — the
 *    Windows print spooler or macOS CUPS (any installed thermal printer driver).
 *    No platform-specific API is called directly.
 *  - "mock":   development/no-hardware driver. Writes the job to print-spool/ and
 *    reports `simulated: true` — it never claims that paper came out.
 * ESC/POS raw printing (cash-drawer kick, cutter) is the planned "escpos" driver.
 */
import { BrowserWindow, type WebContents } from "electron";
import fs from "node:fs";
import path from "node:path";

export type PrintJob = { kind: "receipt" | "kot" | "test"; title: string; html: string };
export type PrintResult =
  | { ok: true; driver: "mock" | "system"; simulated: boolean; deviceName?: string; spoolFile?: string }
  /** retryable: nothing reached the printer queue (safe to print again without a duplicate). */
  | { ok: false; driver: "mock" | "system"; error: string; retryable: boolean };

export interface PrinterDriver {
  readonly name: "mock" | "system";
  print(job: PrintJob): Promise<PrintResult>;
}

export class MockPrinterDriver implements PrinterDriver {
  readonly name = "mock" as const;
  constructor(private readonly spoolDir: string) {}
  async print(job: PrintJob): Promise<PrintResult> {
    fs.mkdirSync(this.spoolDir, { recursive: true });
    const file = path.join(this.spoolDir, `${Date.now()}-${job.kind}.html`);
    fs.writeFileSync(file, job.html, "utf8");
    return { ok: true, driver: "mock", simulated: true, spoolFile: path.basename(file) };
  }
}

/**
 * Print options for a thermal ticket (receipt / KOT from the print queue): the paper size the printer's driver is set
 * to (an Epson TM driver: its roll, e.g. 80 × 297 mm or 58 mm), and margins = the printer's printable area, which the
 * ticket page (src/integrations/printer/html.ts) is sized to fill. Electron 44 WebContentsPrintOptions.
 * `color: false`: a thermal printer prints black only; sending the page in monochrome lets the driver threshold the
 * text to solid black instead of dithering grey anti-aliased edges, which is what makes a ticket print faint.
 */
export function ticketPrintOptions(deviceName: string): Electron.WebContentsPrintOptions {
  return { silent: true, deviceName, printBackground: false, color: false, usePrinterDefaultPageSize: true, margins: { marginType: "printableArea" } };
}

export const PRINT_ANSWER_TIMEOUT_MS = 60_000;

export class SystemPrinterDriver implements PrinterDriver {
  readonly name = "system" as const;
  constructor(private readonly deviceName: string, private readonly layout: "page" | "ticket" = "page") {}
  async print(job: PrintJob): Promise<PrintResult> {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false, partition: "aharos-print" },
    });
    try {
      try {
        await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(job.html)}`);
      } catch (e) {
        return { ok: false, driver: "system", error: `The page could not be prepared: ${(e as Error).message}`, retryable: true };
      }
      const options = this.layout === "ticket" ? ticketPrintOptions(this.deviceName) : { silent: true, deviceName: this.deviceName, printBackground: false };
      return await new Promise<PrintResult>((resolve) => {
        // Chromium answers once the job is handed to Windows' spooler (or refused). No answer: it may still print.
        const timer = setTimeout(() => resolve({ ok: false, driver: "system", error: "Windows did not answer within 60 s; the ticket may still print. Check the paper", retryable: false }), PRINT_ANSWER_TIMEOUT_MS);
        win.webContents.print(options, (success, failureReason) => {
          clearTimeout(timer);
          resolve(success ? { ok: true, driver: "system", simulated: false, deviceName: this.deviceName } : { ok: false, driver: "system", error: failureReason || "Print failed", retryable: true });
        });
      });
    } finally {
      win.destroy();
    }
  }
}

export type PrinterInfo = { name: string; displayName: string; isDefault: boolean };

export async function listPrinters(wc: WebContents): Promise<PrinterInfo[]> {
  const printers = await wc.getPrintersAsync();
  return printers.map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: Boolean((p as { isDefault?: boolean }).isDefault) }));
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/**
 * The Windows-printer test page. It follows the paper the printer's driver reports (58 or 80 mm roll, or A4) instead
 * of a fixed 72 mm, which overflowed a 58 mm roll; the full-width frame shows whether the whole width is used.
 */
export function testPage(version: string, now = new Date()): PrintJob {
  return {
    kind: "test",
    title: "RESTORA test print",
    html:
      `<!doctype html><meta charset="utf-8"><style>@page{margin:2mm 3mm}body{margin:0;font:12px monospace}` +
      `.frame{border:1px solid #000;padding:4px;width:100%;box-sizing:border-box}h3{margin:0 0 4px}p{margin:2px 0}</style>` +
      `<body><div class="frame"><h3>RESTORA</h3><p>Printer test</p><p>${escapeHtml(now.toLocaleString())}</p><p>v${escapeHtml(version)}</p>` +
      `<p>Both side lines of this frame should be on the paper.</p></div></body>`,
  };
}
