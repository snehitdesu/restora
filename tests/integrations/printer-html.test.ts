/**
 * The page a Windows printer receives (src/integrations/printer/html.ts): same lines as the ESC/POS ticket, sized so
 * one line of `chars` characters fills the printable width of a 58 or 80 mm roll, inert (no scripts, nothing external).
 */
import { describe, it, expect } from "vitest";
import { docToHtml, PRINTABLE_MM } from "@/integrations/printer/html";
import { kotDoc, plain, receiptDoc } from "@/integrations/printer/escpos";
import type { Bill } from "@/server/services/bill";

const kot = (width: number) =>
  kotDoc({ number: 7, station: "KITCHEN", table: "T4", channel: "DINE_IN", orderRef: "AB12CD", createdAt: "25/10/26, 1:05 pm", items: [{ name: "Masala Dosa <extra crisp> & \"ghee\"", qty: 2, modifiers: ["No onion"], notes: "allergy: peanuts" }] }, width, {});

const fontMm = (html: string) => Number(/font-size:([\d.]+)mm/.exec(html)![1]);

describe("ticket page for a Windows printer", () => {
  it("80 mm / 48 characters: one full line fills the 72 mm printable width", () => {
    const html = docToHtml(kot(48), { paperWidthMm: 80, chars: 48, title: "KOT" });
    expect(html).toContain("width:72mm");
    expect(fontMm(html) * 0.6 * 48).toBeCloseTo(PRINTABLE_MM[80], 2);
    expect(html).toContain('data-paper="80" data-chars="48"');
  });

  it("58 mm / 32 characters: fits 48 mm; every line of the ticket is at most 32 characters", () => {
    const doc = kot(32);
    const html = docToHtml(doc, { paperWidthMm: 58, chars: 32, title: "KOT" });
    expect(html).toContain("width:48mm");
    expect(fontMm(html) * 0.6 * 32).toBeCloseTo(PRINTABLE_MM[58], 2);
    // Every line is laid out to the column count; double-size lines take two columns per character, so they are
    // word-wrapped at half the columns, never cut off. The page still wraps anything longer.
    for (const l of doc.filter((l) => !l.raw)) expect((l.text ?? "").length * (l.big ? 2 : 1)).toBeLessThanOrEqual(32);
    expect(html).toMatch(/\.l\{white-space:pre-wrap;overflow-wrap:anywhere\}/);
    expect(plain(doc)).toContain(">> ALLERGY: PEANUTS"); // Owner sample 2026-11-22: notes as ">> NOTE"
  });

  it("escapes item names and notes; carries the same text as the ESC/POS ticket", () => {
    const doc = kot(48);
    const html = docToHtml(doc, { paperWidthMm: 80, chars: 48, title: "KOT <7>" });
    expect(html).not.toContain("<extra crisp>");
    // The double-size item line is word-wrapped at half the columns (escpos.ts bigLines): the name spans two lines.
    expect(html).toContain("&lt;extra");
    expect(html).toContain("crisp&gt;");
    expect(html).toContain("&amp;");
    expect(html).toContain("ALLERGY: PEANUTS");
    expect(html).toContain("<title>KOT &lt;7&gt;</title>");
    for (const line of plain(doc).split("\n").filter((l) => l.trim() && !/[&<>"']/.test(l))) expect(html).toContain(line.trim());
  });

  it("is inert: CSP default-src 'none', no script, no external resource, no page margin of its own", () => {
    const html = docToHtml(kot(48), { paperWidthMm: 80, chars: 48, title: "KOT" });
    expect(html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'"`);
    expect(html).not.toMatch(/<script|src=|href=|url\(|@import/i);
    expect(html).toContain("@page{margin:0}");
  });

  it("unknown widths fall back to 80 mm; characters per line are clamped", () => {
    const html = docToHtml(kot(48), { paperWidthMm: 76, chars: 500, title: "KOT" });
    expect(html).toContain('data-paper="80" data-chars="64"');
  });

  it("a receipt renders its total; raw ESC/POS commands (cut, drawer kick) never reach the page", () => {
    const bill: Bill = {
      kind: "RECEIPT", billNo: "AB12CD", orderId: "o1", restaurant: { name: "Coders' Cafe", outletName: "Main", address: "Hyderabad", phone: null, timezone: "Asia/Kolkata", currency: "INR" },
      table: "T4", channel: "DINE_IN", source: "POS", covers: 2, orderStatus: "PAID", fulfilment: "SERVED" as Bill["fulfilment"], createdAt: "2026-10-25T07:00:00Z", paidAt: "2026-10-25T07:30:00Z",
      lines: [{ name: "Chai", qty: "1", unitPrice: "40", modifiers: [], discount: "0", taxPct: "5", lineTotal: "40", notes: null }],
      subtotal: "40", discount: "0", taxes: [{ ratePct: "5", taxable: "40", amount: "2" }], tax: "2", total: "42",
      payments: [{ method: "CASH", status: "SUCCESS", amount: "42", at: "2026-10-25T07:30:00Z" }], refunds: [], paid: "42", refunded: "0", balanceDue: "0",
      paymentStatus: "PAID" as Bill["paymentStatus"], invoice: null, creditNotes: [],
    };
    const doc = receiptDoc(bill, 32, { at: { date: "19/11/2026", time: "08:40 PM" } });
    for (const l of doc.filter((l) => !l.raw && !l.big)) expect((l.text ?? "").length).toBeLessThanOrEqual(32);
    const html = docToHtml([...doc, { raw: [0x1b, 0x70, 0, 25, 250] }], { paperWidthMm: 58, chars: 32, title: "Receipt" });
    expect(html).toContain("TOTAL");
    expect(html).toContain("Mode: Cash"); // Owner sample 2026-11-22: the payment box
    expect(html).not.toContain("\u001b");
  });
});

/**
 * Faint kitchen tickets: Courier New at ~7 pt is a thin-stroke face and a thermal driver dithers its grey
 * anti-aliased edges, so a KOT printed light. Kitchen pages (`dark`) are bold throughout with thickened strokes in
 * pure black; receipts and bills keep their page exactly.
 */
describe("dark kitchen-ticket page", () => {
  // .i: the white-on-black banner / TOKEN box keeps its letters unstroked (a black stroke would eat white glyphs).
  const darkCss = "body{font-weight:bold;-webkit-text-stroke:0.25px #000;print-color-adjust:exact;-webkit-print-color-adjust:exact}.i{-webkit-text-stroke:0}";

  it("a KOT page with dark set carries the dark style and keeps the width maths (font size unchanged)", () => {
    const plainPage = docToHtml(kot(48), { paperWidthMm: 80, chars: 48, title: "kot" });
    const darkPage = docToHtml(kot(48), { paperWidthMm: 80, chars: 48, title: "kot", dark: true });
    expect(darkPage).toContain(darkCss);
    expect(plainPage).not.toContain("text-stroke");
    const size = (h: string) => /font-size:([\d.]+)mm/.exec(h)![1];
    expect(size(darkPage)).toBe(size(plainPage));
    expect(darkPage.replace(darkCss, "")).toBe(plainPage);
  });

  it("every line of a kitchen ticket is bold (no normal-weight line left to print grey)", () => {
    const doc = kotDoc({ number: 9, token: "T3", station: "KITCHEN", table: "T4", channel: "DINE_IN", orderRef: "AB12CD", createdAt: "25/10/26, 1:05 pm", round: 2, earlierKots: [8], items: [{ name: "Idli", qty: 2, modifiers: ["Extra sambar"], notes: "soft" }, { name: "Vada", qty: 1, modifiers: [], notes: null }] }, 48, { reprint: true, reprintedAt: "25/10/26, 1:20 pm" });
    for (const l of doc.filter((x) => !x.raw)) expect(l.bold, `"${l.text}"`).toBe(true);
  });
});
