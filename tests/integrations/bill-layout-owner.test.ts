/**
 * The bill in the Owner's sample format (2026-11-22): PROFORMA BILL with a UPI "Scan to pay" QR, and the paid
 * TAX INVOICE / RECEIPT with the TOKEN box, FSSAI, server and the payment box. Pure: no database.
 */
import { describe, it, expect } from "vitest";
import type { Bill } from "@/server/services/bill";
import { bytes, plain, qrBytes, receiptDoc, upiPayLink, type Doc } from "@/integrations/printer/escpos";
import { docToHtml } from "@/integrations/printer/html";
import { fixtureBill, FIXTURE_WIDTHS } from "../support/printFixtures";

const AT = { date: "21/11/2026", time: "08:14 PM" };
const withOutlet = (b: Bill, extra: Partial<Bill["restaurant"]> = {}, over: Partial<Bill> = {}): Bill => ({ ...b, restaurant: { ...b.restaurant, ...extra }, ...over });
const fits = (doc: Doc, width: number) => {
  for (const l of doc.filter((x) => !x.raw && !x.qr)) expect((l.text ?? "").length * (l.big ? 2 : 1), `"${l.text}" on ${width}`).toBeLessThanOrEqual(width);
};

describe("PROFORMA BILL (amount still due)", () => {
  it("title, FSSAI, server, ITEM QTY RATE AMOUNT, GRAND TOTAL large, and a UPI QR for the exact amount due", () => {
    const bill = withOutlet(fixtureBill("BILL"), { fssaiNo: "10124001000452", upiVpa: "spiceroute@okaxis" }, { server: "Rahul" });
    for (const w of FIXTURE_WIDTHS) {
      const doc = receiptDoc(bill, w, { at: AT });
      fits(doc, w);
      const t = plain(doc);
      expect(doc[0]).toMatchObject({ text: "PROFORMA BILL", big: true, bold: true, center: true });
      for (const s of ["FSSAI: 10124001000452", "Server: Rahul", "SCAN TO PAY", "UPI: spiceroute@okaxis"]) expect(t).toContain(s);
      // 80 mm: ITEM QTY RATE AMOUNT; a 58 mm roll drops RATE so names stay readable (unchanged rule).
      expect(t).toMatch(w >= 40 ? /^ITEM\s+QTY\s+RATE\s+AMOUNT$/m : /^ITEM\s+QTY\s+AMOUNT$/m);
      // Large when "GRAND TOTAL 2063.25" fits at double size (half the columns); else a normal bold line, never cut off.
      const fitsBig = "GRAND TOTAL".length + "2063.25".length + 1 <= Math.floor(w / 2);
      const total = doc.find((l) => (l.text ?? "").startsWith("GRAND TOTAL"))!;
      expect(total.bold).toBe(true);
      expect(Boolean(total.big)).toBe(fitsBig);
      const qr = doc.find((l) => l.qr)!;
      expect(qr.qr).toBe(upiPayLink("spiceroute@okaxis", bill.restaurant.name, "2063.25", "Bill AB12CD"));
      expect(qr.qr).toContain("am=2063.25");
      expect(qr.qr).toContain("cu=INR");
      // Everything is bold: no thin line on the thermal roll.
      for (const l of doc.filter((x) => !x.qr)) expect(l.bold, `"${l.text}"`).toBe(true);
    }
  });

  it("no UPI id at the outlet: no QR and no 'scan to pay'", () => {
    const t = plain(receiptDoc(fixtureBill("BILL"), 42, { at: AT }));
    expect(t).not.toContain("SCAN TO PAY");
    expect(receiptDoc(fixtureBill("BILL"), 42, { at: AT }).some((l) => l.qr)).toBe(false);
  });

  it("a part-paid bill asks only for the balance", () => {
    const bill = withOutlet(fixtureBill("BILL"), { upiVpa: "spiceroute@okaxis" }, { paid: "1000.00", balanceDue: "1063.25", payments: [{ method: "CASH", status: "SUCCESS", amount: "1000.00", at: "2026-10-25T07:20:00Z" }] });
    const doc = receiptDoc(bill, 42, { at: AT });
    expect(doc.find((l) => l.qr)!.qr).toContain("am=1063.25");
    expect(plain(doc)).toMatch(/^Balance due\s+1063\.25$/m);
  });

  it("a 10% discount is labelled with its percentage; an odd one is not", () => {
    const ten = withOutlet(fixtureBill("BILL"), {}, { subtotal: "860.00", discount: "86.00" });
    expect(plain(receiptDoc(ten, 42, { at: AT }))).toMatch(/^Discount \(10%\)\s+-86\.00$/m);
    expect(plain(receiptDoc(fixtureBill("BILL"), 42, { at: AT }))).toMatch(/^Discount\s+-10\.00$/m);
  });
});

describe("TAX INVOICE / RECEIPT (paid)", () => {
  it("the TOKEN box (white on black, large), FSSAI, NET PAID large and the payment box with the transaction ref", () => {
    const paid = fixtureBill("RECEIPT");
    const bill = withOutlet(paid, { fssaiNo: "10124001000452", upiVpa: "spiceroute@okaxis" }, { server: "Rahul", payments: [{ ...paid.payments[0], method: "UPI", ref: "632319847512" }] });
    for (const w of FIXTURE_WIDTHS) {
      const doc = receiptDoc(bill, w, { at: AT });
      fits(doc, w);
      const t = plain(doc);
      expect(doc.find((l) => l.invert)).toMatchObject({ text: " TOKEN T7 ", big: true, center: true });
      // Long lines wrap on a 58 mm roll (never cut): compare with whitespace collapsed.
      for (const s of ["FSSAI: 10124001000452", "Server: Rahul", "PAYMENT DETAILS:", "Mode: UPI | Txn Ref: 632319847512", "Status: PAID"]) expect(t.replace(/\s+/g, " ")).toContain(s);
      expect(t).toMatch(/^GRAND TOTAL\s+2063\.25$/m);
      expect(doc.find((l) => (l.text ?? "").startsWith("NET PAID"))).toMatchObject({ bold: true });
      // A paid receipt never asks to be paid again.
      expect(t).not.toContain("SCAN TO PAY");
      expect(doc.some((l) => l.qr)).toBe(false);
      expect(t).not.toContain("PROFORMA");
    }
  });
});

describe("rendering the new elements", () => {
  it("ESC/POS: the QR is printed by the printer itself (GS ( k, model 2), reverse printing is switched off at the end", () => {
    const bill = withOutlet(fixtureBill("BILL"), { upiVpa: "spiceroute@okaxis" });
    const b = bytes(receiptDoc(bill, 42, { at: AT }));
    const link = upiPayLink("spiceroute@okaxis", bill.restaurant.name, "2063.25", "Bill AB12CD");
    expect(b.indexOf(Buffer.from(qrBytes(link)))).toBeGreaterThan(0);
    expect([...b].every((x) => x < 0x80 || false)).toBe(true);
    const paid = bytes(receiptDoc(fixtureBill("RECEIPT"), 42, { at: AT }));
    expect(paid.indexOf(Buffer.from([0x1d, 0x42, 0x01]))).toBeGreaterThan(0);
    expect(paid.lastIndexOf(Buffer.from([0x1d, 0x42, 0x00]))).toBeLessThan(paid.indexOf(Buffer.from([0x1d, 0x56, 0x42, 0x00])));
  });

  it("qrBytes stores the payload length in the GS ( k header (pL pH = len + 3)", () => {
    const q = qrBytes("upi://pay?pa=a@b");
    const store = q.findIndex((x, i) => x === 0x1d && q[i + 5] === 0x31 && q[i + 6] === 0x50);
    expect(q[store + 3] + q[store + 4] * 256).toBe("upi://pay?pa=a@b".length + 3);
  });

  it("Windows page: the QR is an inline SVG (no external resource), the token box is a black band, the font is Lucida Console first", () => {
    const bill = withOutlet(fixtureBill("BILL"), { upiVpa: "spiceroute@okaxis" });
    const html = docToHtml(receiptDoc(bill, 42, { at: AT }), { paperWidthMm: 80, chars: 42, title: "Bill" });
    expect(html).toContain('<div class="q"><svg xmlns="http://www.w3.org/2000/svg"');
    expect(html).not.toMatch(/<img|src=|href=/);
    expect(html).toContain(`font-family:"Lucida Console","Courier New"`);
    const paid = docToHtml(receiptDoc(fixtureBill("RECEIPT"), 42, { at: AT }), { paperWidthMm: 80, chars: 42, title: "Receipt" });
    expect(paid).toContain('<span class="i"> TOKEN T7 </span>');
    expect(paid).toContain(".i{background:#000;color:#fff");
  });

  it("upiPayLink: NPCI intent with payee, name, two-decimal amount, rupees and the bill as note (URL-encoded)", () => {
    expect(upiPayLink(" cafe@okaxis ", "Spice Route & Co", "813", "Bill 1042")).toBe("upi://pay?pa=cafe%40okaxis&pn=Spice%20Route%20%26%20Co&am=813.00&cu=INR&tn=Bill%201042");
  });
});
