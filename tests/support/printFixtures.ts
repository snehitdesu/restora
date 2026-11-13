/**
 * Customer documents used to prove that kitchen-ticket work (V6 3b / 3c) leaves receipts, bills and payment
 * acknowledgments byte-identical (tests/integrations/kot-print.test.ts). Deliberately awkward: long names, modifiers,
 * notes, a rupee sign, accents and a Devanagari name (which customer documents drop, unlike kitchen tickets).
 */
import type { Bill, PaymentAck } from "@/server/services/bill";

const restaurant: Bill["restaurant"] = { name: "Coders' Cafe & Kitchen Private Limited", outletName: "Banjara Hills Road Number Twelve", address: "Plot 7, Road 12, Hyderabad", phone: "+91 90000 00000", timezone: "Asia/Kolkata", currency: "INR" };

export function fixtureBill(kind: Bill["kind"]): Bill {
  return {
    kind, billNo: "AB12CD", orderId: "o1", token: "T7", restaurant,
    table: "T4", channel: "DINE_IN", source: "POS", covers: 2, orderStatus: kind === "RECEIPT" ? "PAID" : "SERVED", fulfilment: "SERVED" as Bill["fulfilment"],
    createdAt: "2026-10-25T07:00:00Z", paidAt: kind === "RECEIPT" ? "2026-10-25T07:30:00Z" : null,
    lines: [
      { name: "Paneer Butter Masala (Full) with Extraordinarily Long Name", qty: "5", unitPrice: "260", modifiers: [{ name: "Spice: Medium", priceDelta: "0" }, { name: "Add-ons: Extra butter", priceDelta: "20" }], discount: "0", taxPct: "5", lineTotal: "1400", notes: "less oil, no cream — café style" },
      { name: "Butter Naan", qty: "3", unitPrice: "45", modifiers: [], discount: "0", taxPct: "5", lineTotal: "135", notes: null },
      { name: "पनीर टिक्का", qty: "1.5", unitPrice: "300", modifiers: [], discount: "10", taxPct: "5", lineTotal: "440", notes: null },
    ],
    subtotal: "1975", discount: "10", taxes: [{ ratePct: "5", taxable: "1965", amount: "98.25" }], tax: "98.25", total: "2063.25",
    payments: kind === "RECEIPT" ? [{ method: "CASH", status: "SUCCESS", amount: "2063.25", at: "2026-10-25T07:30:00Z" }] : [],
    refunds: [], paid: kind === "RECEIPT" ? "2063.25" : "0", refunded: "0", balanceDue: kind === "RECEIPT" ? "0" : "2063.25",
    paymentStatus: (kind === "RECEIPT" ? "PAID" : "UNPAID") as Bill["paymentStatus"], invoice: null, creditNotes: [],
  } as Bill;
}

export function fixtureAck(): PaymentAck {
  return {
    kind: "PAYMENT_ACK", orderId: "o1", orderRef: "AB12CD", token: "T7", restaurant, table: "T4", channel: "DINE_IN",
    payment: { method: "UPI", status: "SUCCESS", amount: "1000", tendered: null, change: null, share: "1 of 2", at: "2026-10-25T07:20:00Z" },
    billTotal: "2063.25", paid: "1000", refunded: "0", balanceDue: "1063.25", settled: false, invoiceNumber: null, orderStatus: "SERVED",
  };
}

export const FIXTURE_TIME = "25/10/26, 1:00 pm";
export const FIXTURE_WIDTHS = [32, 42, 48] as const;
