/**
 * "Join us on WhatsApp" QR on the bill (Owner request 2026-11-24): the template's whatsappNumber prints a QR that opens a
 * chat with the restaurant's WhatsApp, the guest's request already typed. Pure: no database.
 */
import { describe, it, expect } from "vitest";
import type { Bill } from "@/server/services/bill";
import { bytes, plain, receiptDoc, type Doc } from "@/integrations/printer/escpos";
import { docToHtml } from "@/integrations/printer/html";
import { DEFAULT_RECEIPT_TEMPLATE, parseReceiptTemplate, whatsAppDigits, whatsAppJoinLink } from "@/domain/receiptTemplate";
import { fixtureBill, FIXTURE_WIDTHS } from "../support/printFixtures";

const AT = { date: "24/11/2026", time: "08:14 PM" };
const withOutlet = (b: Bill, extra: Partial<Bill["restaurant"]> = {}, over: Partial<Bill> = {}): Bill => ({ ...b, restaurant: { ...b.restaurant, ...extra }, ...over });
const qrs = (d: Doc) => d.filter((l) => l.qr).map((l) => l.qr!);
const JOIN = parseReceiptTemplate({ whatsappNumber: "+91 98765 43210" });

describe("template setting", () => {
  it("is off by default; the number is validated and normalised; the caption is limited", () => {
    expect(DEFAULT_RECEIPT_TEMPLATE.whatsappNumber).toBe("");
    expect(JOIN.whatsappNumber).toBe("+919876543210");
    expect(parseReceiptTemplate({ whatsappNumber: "98765 43210" }).whatsappNumber).toBe("9876543210");
    expect(() => parseReceiptTemplate({ whatsappNumber: "12345" })).toThrow(/country code/);
    expect(() => parseReceiptTemplate({ whatsappNumber: "call me" })).toThrow();
    expect(() => parseReceiptTemplate({ whatsappCaption: "x".repeat(33) })).toThrow();
    expect(() => parseReceiptTemplate({ whatsappCaption: "Scan\u001bnow" })).toThrow();
  });

  it("wa.me form: country code, no plus; Indian 10-digit numbers get 91", () => {
    expect(whatsAppDigits("+919876543210")).toBe("919876543210");
    expect(whatsAppDigits("9876543210")).toBe("919876543210");
    expect(whatsAppDigits("919876543210")).toBe("919876543210");
    expect(whatsAppDigits("+14155550123")).toBe("14155550123");
    expect(whatsAppDigits("12345")).toBeNull();
    const link = whatsAppJoinLink("9876543210", "Coders' Cafe", "1042")!;
    expect(link.startsWith("https://wa.me/919876543210?text=")).toBe(true);
    expect(decodeURIComponent(link.split("text=")[1])).toBe("Hi Coders' Cafe! Please send me your offers on WhatsApp. (Bill 1042)");
  });
});

describe("printing", () => {
  it("the paid receipt prints the QR and the caption before the footer, at every width", () => {
    for (const w of FIXTURE_WIDTHS) {
      const doc = receiptDoc(fixtureBill("RECEIPT"), w, { at: AT, template: JOIN });
      const [qr] = qrs(doc);
      expect(qr).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
      expect(decodeURIComponent(qr.split("text=")[1])).toContain(`(Bill ${fixtureBill("RECEIPT").billNo})`);
      const t = plain(doc);
      expect(t).toContain("SCAN FOR OFFERS ON WHATSAPP");
      expect(t.indexOf("SCAN FOR OFFERS ON WHATSAPP")).toBeLessThan(t.indexOf("Thank you! Visit again."));
      expect(bytes(doc).length).toBeGreaterThan(0);
      expect(docToHtml(doc, { paperWidthMm: 80, chars: w, title: "t" })).toContain("<svg");
    }
  });

  it("no number, no QR: the bill is unchanged", () => {
    expect(qrs(receiptDoc(fixtureBill("RECEIPT"), 42, { at: AT, template: DEFAULT_RECEIPT_TEMPLATE }))).toEqual([]);
  });

  it("one QR per bill: a proforma that prints Scan to pay does not also print the WhatsApp QR", () => {
    const due = withOutlet(fixtureBill("BILL"), { upiVpa: "spiceroute@okaxis" });
    const doc = receiptDoc(due, 42, { at: AT, template: JOIN });
    expect(qrs(doc)).toHaveLength(1);
    expect(qrs(doc)[0]).toMatch(/^upi:/);
    expect(plain(doc)).not.toContain("WHATSAPP");
    // Without a UPI id the proforma carries the WhatsApp QR instead.
    expect(qrs(receiptDoc(fixtureBill("BILL"), 42, { at: AT, template: JOIN }))[0]).toMatch(/^https:\/\/wa\.me\//);
  });

  it("the caption is the restaurant's own words", () => {
    const doc = receiptDoc(fixtureBill("RECEIPT"), 32, { at: AT, template: parseReceiptTemplate({ whatsappNumber: "9876543210", whatsappCaption: "Offers on WhatsApp" }) });
    expect(plain(doc)).toContain("Offers on WhatsApp");
  });
});
