/**
 * Bill and receipt template configuration (V6 increment 8; docs/v6/RECEIPT_TEMPLATE_SPECIFICATION.md). Pure: no I/O.
 *
 * A template is a small structured object, never markup: it chooses which optional lines a customer document shows and
 * adds a few lines of the restaurant's own text. It can never change an amount, and it cannot hide the statutory
 * content of a tax invoice (the renderer prints that whatever the template says). The default configuration reproduces
 * the receipt exactly as it was before templates existed.
 */
import { z } from "zod";

export const RECEIPT_FORMATS = ["58", "80", "A4"] as const;
export type ReceiptFormat = (typeof RECEIPT_FORMATS)[number];

/** Control characters (C0, DEL, C1): an ESC or GS in a header line could cut paper or open the drawer (SEC-V6-04). */
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

const line = (max: number) =>
  z
    .string()
    .max(max * 4) // generous before trimming; the trimmed value is checked below
    .transform((s) => s.trim())
    .refine((s) => s.length <= max, `At most ${max} characters`)
    .refine((s) => !CONTROL.test(s), "Control characters are not allowed");

export const receiptTemplateSchema = z
  .object({
    headerLines: z.array(line(48)).max(4).default([]),
    showAddress: z.boolean().default(true),
    showPhone: z.boolean().default(true),
    showToken: z.boolean().default(true),
    showTable: z.boolean().default(true),
    showModifiers: z.boolean().default(true),
    showNotes: z.boolean().default(true),
    paymentLines: z.boolean().default(true),
    footerLines: z.array(line(64)).max(4).default(["Thank you! Visit again."]),
    /**
     * "Join us on WhatsApp" (Owner request 2026-11-24): the restaurant's own WhatsApp number. When set, the bill prints a
     * QR code that opens a chat with this number, "please send me your offers" already typed (services/whatsappJoin.ts).
     * Empty: no QR. Printed only on a bill that does not already carry the UPI "Scan to pay" QR.
     */
    whatsappNumber: z
      .string()
      .max(40)
      .transform((s) => s.replace(/[\s()-]/g, ""))
      .refine((s) => s === "" || whatsAppDigits(s) !== null,"Enter the WhatsApp number with its country code, e.g. +91 98765 43210")
      .default(""),
    whatsappCaption: line(32).default("SCAN FOR OFFERS ON WHATSAPP"),
  })
  .strict();

export type ReceiptTemplateConfig = z.output<typeof receiptTemplateSchema>;
export type ReceiptTemplateInput = z.input<typeof receiptTemplateSchema>;

/** The configuration that prints today's receipt, byte for byte. */
export const DEFAULT_RECEIPT_TEMPLATE: ReceiptTemplateConfig = Object.freeze(receiptTemplateSchema.parse({})) as ReceiptTemplateConfig;

/** Parse stored or submitted configuration; blank lines are dropped. Throws ZodError on invalid input. */
export function parseReceiptTemplate(input: unknown): ReceiptTemplateConfig {
  const c = receiptTemplateSchema.parse(input ?? {});
  return { ...c, headerLines: c.headerLines.filter(Boolean), footerLines: c.footerLines.filter(Boolean) };
}

/** Stored JSON -> configuration; anything unreadable falls back to the default (never to a broken receipt). */
export function readStoredTemplate(json: string | null | undefined): ReceiptTemplateConfig {
  if (!json) return DEFAULT_RECEIPT_TEMPLATE;
  try {
    return parseReceiptTemplate(JSON.parse(json));
  } catch {
    return DEFAULT_RECEIPT_TEMPLATE;
  }
}

/** The number in wa.me form: digits with the country code (a 10-digit Indian mobile gets 91). Null when unusable. */
export function whatsAppDigits(number: string): string | null {
  const d = number.replace(/[^0-9+]/g, "");
  if (/^\+[1-9][0-9]{9,14}$/.test(d)) return d.slice(1);
  if (/^[6-9][0-9]{9}$/.test(d)) return `91${d}`;
  if (/^91[6-9][0-9]{9}$/.test(d)) return d;
  return null;
}

/** The QR's link: a chat with the restaurant's WhatsApp, the guest's request already typed (they press Send). */
export function whatsAppJoinLink(number: string, restaurant: string, billNo?: string | null): string | null {
  const digits = whatsAppDigits(number);
  if (!digits) return null;
  const text = `Hi ${restaurant}! Please send me your offers on WhatsApp.${billNo ? ` (Bill ${billNo})` : ""}`;
  return `https://wa.me/${digits}?text=${encodeURIComponent(text)}`;
}

/** Defence in depth for the ESC/POS path: control characters never reach the printer even if validation was skipped. */
export const stripControl = (s: string) => s.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
