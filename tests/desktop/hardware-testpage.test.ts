/**
 * The Windows-printer test page (desktop/main/hardware.ts) follows the paper the driver reports instead of a fixed
 * 72 mm (which overflowed a 58 mm roll), uses small page margins, and escapes what it prints.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("electron", () => ({ BrowserWindow: class {} }));
const { testPage } = await import("../../desktop/main/hardware");

describe("Windows test page", () => {
  it("is fluid with small margins and a full-width frame", () => {
    const job = testPage("1.0.0-rc.2", new Date("2026-10-25T10:00:00Z"));
    expect(job.kind).toBe("test");
    expect(job.html).not.toMatch(/width:\s*72mm/);
    expect(job.html).toContain("@page{margin:2mm 3mm}");
    expect(job.html).toMatch(/\.frame\{[^}]*width:100%/);
    expect(job.html).toContain("v1.0.0-rc.2");
  });
  it("escapes the version it prints", () => {
    expect(testPage("<b>x</b>").html).toContain("v&lt;b&gt;x&lt;/b&gt;");
  });
});

describe("ticket print options", () => {
  it("send the page in monochrome so the thermal driver prints solid black (no dithered grey)", async () => {
    const { ticketPrintOptions } = await import("../../desktop/main/hardware");
    expect(ticketPrintOptions("EPSON TM-T82")).toEqual({ silent: true, deviceName: "EPSON TM-T82", printBackground: false, color: false, usePrinterDefaultPageSize: true, margins: { marginType: "printableArea" } });
  });
});
