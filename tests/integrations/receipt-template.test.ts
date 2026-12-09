/**
 * V6 increment 8: bill and receipt templates, pure (no database). docs/v6/RECEIPT_TEMPLATE_SPECIFICATION.md §5.
 * The database side (versions, invoice snapshot, permissions) is in tests/db/receipt-template.test.ts.
 */
import { createHash } from "node:crypto";
import { describe, it, expect } from "vitest";
import { bytes, plain, receiptDoc, type Doc } from "@/integrations/printer/escpos";
import { a4ReceiptHtml } from "@/integrations/printer/a4";
import { docToHtml } from "@/integrations/printer/html";
import { DEFAULT_RECEIPT_TEMPLATE, parseReceiptTemplate, readStoredTemplate, stripControl, type ReceiptTemplateConfig } from "@/domain/receiptTemplate";
import type { Bill } from "@/server/services/bill";
import { fixtureBill, FIXTURE_TIME, FIXTURE_WIDTHS } from "../support/printFixtures";

const h = (b: Buffer) => createHash("sha256").update(b).digest("hex");
/** Every money figure on the bill, in order (plain "123.45" figures in the Owner format). */
const amounts = (d: Doc) => plain(d).split("\n").flatMap((l) => l.match(/-?\d+\.\d{2}\b/g) ?? []);
/** Lines with consecutive identical rules collapsed (hiding a block also drops its separator). */
const collapseRules = (ls: string[]) => ls.filter((l, i) => !(/^-+$/.test(l) && ls[i - 1] === l));

/** A GST tax invoice on the fixture bill (INTRA: CGST + SGST). */
function invoiceBill(): Bill {
  const b = fixtureBill("RECEIPT");
  return {
    ...b,
    invoice: {
      number: "HYD/2026-27/000123", issuedAt: "2026-10-25T07:30:00Z", supplyType: "INTRA", sellerGstin: "36ABCDE1234F1Z1",
      buyerGstin: null, buyerName: null, placeOfSupply: null,
      lines: [{ ratePct: "5", hsnSac: null, taxable: "1965", cgst: "49.13", sgst: "49.12", igst: "0" }],
    },
  } satisfies Bill;
}

const HIDE_ALL: ReceiptTemplateConfig = parseReceiptTemplate({ showAddress: false, showPhone: false, showToken: false, showTable: false, showModifiers: false, showNotes: false, paymentLines: false, footerLines: [] });

describe("template configuration (§3)", () => {
  it("the default is today's receipt; blank lines are dropped; control characters are refused", () => {
    expect(DEFAULT_RECEIPT_TEMPLATE).toMatchObject({ headerLines: [], footerLines: ["Thank you! Visit again."], showAddress: true, showToken: true });
    expect(parseReceiptTemplate({ headerLines: ["  Pure veg  ", ""] }).headerLines).toEqual(["Pure veg"]);
    expect(() => parseReceiptTemplate({ headerLines: ["Open drawer\u001bp\u0000"] })).toThrow();
    expect(() => parseReceiptTemplate({ footerLines: ["x".repeat(65)] })).toThrow();
    expect(() => parseReceiptTemplate({ headerLines: ["a", "b", "c", "d", "e"] })).toThrow();
    expect(() => parseReceiptTemplate({ html: "<script>" })).toThrow(); // strict: unknown keys refused
    expect(readStoredTemplate("{not json")).toBe(DEFAULT_RECEIPT_TEMPLATE);
    expect(readStoredTemplate(JSON.stringify({ footerLines: ["\u001b"] }))).toBe(DEFAULT_RECEIPT_TEMPLATE);
    expect(stripControl("A\u001bB\u009bC")).toBe("ABC");
  });
});

describe("rendering (§5)", () => {
  it("1. the default template is byte-identical to no template at 32 / 42 / 48", () => {
    for (const w of FIXTURE_WIDTHS) {
      for (const kind of ["RECEIPT", "BILL"] as const) {
        const before = h(bytes(receiptDoc(fixtureBill(kind), w, { at: { date: "19/11/2026", time: "08:40 PM" } })));
        expect(h(bytes(receiptDoc(fixtureBill(kind), w, { at: { date: "19/11/2026", time: "08:40 PM" }, template: DEFAULT_RECEIPT_TEMPLATE })))).toBe(before);
      }
      const inv = h(bytes(receiptDoc(invoiceBill(), w, { at: { date: "19/11/2026", time: "08:40 PM" } })));
      expect(h(bytes(receiptDoc(invoiceBill(), w, { at: { date: "19/11/2026", time: "08:40 PM" }, template: DEFAULT_RECEIPT_TEMPLATE })))).toBe(inv);
    }
  });

  it("2. each option removes only its own lines; every amount is the same with any combination", () => {
    const base = receiptDoc(fixtureBill("RECEIPT"), 42, { at: { date: "19/11/2026", time: "08:40 PM" } });
    const t = (c: Record<string, unknown>) => plain(receiptDoc(fixtureBill("RECEIPT"), 42, { at: { date: "19/11/2026", time: "08:40 PM" }, template: parseReceiptTemplate(c) }));
    expect(t({ showPhone: false })).not.toContain("Ph: +91");
    expect(t({})).toContain("Ph: +91 90000 00000");
    expect(t({ showAddress: false })).not.toContain("Plot 7");
    expect(t({ showToken: false })).not.toContain("TOKEN T7");
    expect(t({})).toContain("Table: T4");
    expect(t({ showTable: false })).not.toContain("Table: T4");
    expect(t({ showTable: false })).toContain("Time: 08:40 PM"); // the time stays
    expect(t({ showModifiers: false })).not.toContain("+ Spice: Medium");
    expect(t({ showNotes: false })).not.toContain("less oil");
    expect(t({})).toContain("Mode: Cash"); // Owner sample 2026-11-22: the payment box
    expect(t({ paymentLines: false })).not.toContain("Mode: Cash");
    expect(t({ paymentLines: false })).not.toContain("PAYMENT DETAILS");
    expect(t({ footerLines: [] })).not.toContain("Thank you!");
    expect(t({ headerLines: ["Pure vegetarian", "FSSAI 13624010000123"], footerLines: ["Visit again", "Follow @coders.cafe"] })).toMatch(/Pure vegetarian[\s\S]*FSSAI 13624010000123[\s\S]*Visit again[\s\S]*Follow @coders\.cafe/);
    const want = amounts(base);
    for (const c of [{ showModifiers: false, showNotes: false }, { showToken: false, showTable: false, showPhone: false }, { headerLines: ["A"], footerLines: ["B"] }]) {
      expect(amounts(receiptDoc(fixtureBill("RECEIPT"), 42, { at: { date: "19/11/2026", time: "08:40 PM" }, template: parseReceiptTemplate(c) }))).toEqual(want);
    }
    // Hiding payment lines removes only the payment box (Owner sample 2026-11-22: its dashed border, PAYMENT DETAILS,
    // the Mode lines and the Status line), nothing else.
    const lines = (d: Doc) => plain(d).split("\n");
    const payBox = (l: string) => /^(- )+-$/.test(l) || l === "PAYMENT DETAILS:" || l.startsWith("Mode: ") || l.startsWith("Status: ");
    const noPay = receiptDoc(fixtureBill("RECEIPT"), 42, { at: { date: "19/11/2026", time: "08:40 PM" }, template: parseReceiptTemplate({ paymentLines: false }) });
    expect(collapseRules(lines(noPay))).toEqual(collapseRules(lines(base).filter((l) => !payBox(l))));
  });

  it("3. a tax invoice keeps its statutory content when the template hides everything it can", () => {
    const t = plain(receiptDoc(invoiceBill(), 42, { at: { date: "19/11/2026", time: "08:40 PM" }, template: HIDE_ALL }));
    for (const s of ["Coders' Cafe & Kitchen Private Limited", "TAX INVOICE", "GSTIN: 36ABCDE1234F1Z1", "Plot 7, Road 12", "Invoice No: HYD/2026-27/000123", "CGST (2.5%)", "SGST (2.5%)", "TOTAL", "2063.25", "Date: 19/11/2026", "Time: 08:40 PM", "Butter Naan"]) expect(t.replace(/\s+/g, " ")).toContain(s);
    // Optional content is gone.
    expect(t).not.toContain("TOKEN T7");
    expect(t).not.toContain("Thank you!");
  });

  it("4. user text is printable ASCII on paper and escaped in HTML (preview and A4)", () => {
    const tpl = parseReceiptTemplate({ headerLines: ["<b>Chef's</b> & café"], footerLines: ['"Ciao" <img src=x>'] });
    const doc = receiptDoc(fixtureBill("RECEIPT"), 42, { at: { date: "19/11/2026", time: "08:40 PM" }, template: tpl });
    for (const b of bytes(doc).subarray(2)) expect(b === 0x0a || b === 0x1b || b === 0x1d || (b >= 0x20 && b <= 0x7e) || b < 0x20).toBe(true);
    const html = docToHtml(doc, { paperWidthMm: 80, chars: 42, title: "Receipt" });
    expect(html).not.toContain("<b>Chef");
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;b&gt;Chef&#39;s&lt;/b&gt; &amp; cafe");
    const a4 = a4ReceiptHtml(fixtureBill("RECEIPT"), { at: { date: "19/11/2026", time: "08:40 PM" }, template: tpl });
    expect(a4).not.toContain("<img");
    expect(a4).toContain("&lt;img src=x&gt;");
  });

  it("7. 58 / 80: every line fits; A4 carries every line of the bill and the total", () => {
    const tpl = parseReceiptTemplate({ headerLines: ["Pure vegetarian since 1987 - family recipes"], footerLines: ["Thank you for dining with us, see you again soon"] });
    for (const w of FIXTURE_WIDTHS) {
      for (const l of receiptDoc(invoiceBill(), w, { at: { date: "19/11/2026", time: "08:40 PM" }, template: tpl })) expect((l.text ?? "").length * (l.big ? 2 : 1), `${w}: ${l.text}`).toBeLessThanOrEqual(w);
    }
    const a4 = a4ReceiptHtml(invoiceBill(), { at: { date: "19/11/2026", time: "08:40 PM" }, template: tpl });
    expect(a4).toContain("@page{size:A4");
    const a4Text = a4.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    for (const s of ["Butter Naan", "HYD/2026-27/000123", "2063.25", "Pure vegetarian since 1987"]) expect(a4Text).toContain(s);
    // A long name wraps inside the ITEM column: its words, in order, with only the line's QTY / PRICE / AMOUNT between.
    const long = "Paneer Butter Masala (Full) with Extraordinarily Long Name".split(" ").map((w) => w.replace(/[()]/g, (c) => `[${c}]`));
    expect(a4Text).toMatch(new RegExp(long.join(String.raw`(?:\s+[\d.]+)*\s+`)));
    expect(a4).toContain("Content-Security-Policy");
  });
});
