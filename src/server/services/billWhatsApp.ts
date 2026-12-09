/**
 * The bill on WhatsApp (Owner request 2026-11-24). From the bill screen, staff open a WhatsApp chat with the guest
 * with the bill already written (the same lines the bill printer prints, in WhatsApp's monospace block), and press
 * Send on the restaurant's own WhatsApp. Free, no provider; the guest gets the restaurant's number in their chats.
 *
 * To the number on the guest's record, unless the guest opted out of WhatsApp messages; or to a number the guest gives
 * at the counter (asking for it is their consent). RESTORA only builds the link: nothing is sent from the server, and
 * the full number is never stored.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { type AccessContext, ForbiddenError, NotFoundError, ValidationError, assertOutletAccess } from "@/server/db/scope";
import { can } from "@/server/auth/rbac";
import { getOrderBill } from "@/server/services/bill";
import { mayMessage } from "@/server/services/consent";
import { whatsAppLink } from "@/server/services/campaignHandSend";
import { maskPhone, normalizePhone } from "@/integrations/messaging";

const input = z.object({ to: z.string().trim().min(1).max(24).optional() }).strict();

/** The bill as a WhatsApp message: a greeting, then the printed bill in a monospace block (``` ... ```). */
export function billWhatsAppText(restaurant: string, billLines: string): string {
  return `Thank you for visiting ${restaurant}! Your bill:\n\`\`\`\n${billLines.replace(/`/g, "'")}\n\`\`\``;
}

/**
 * The QR codes on paper (Scan to pay, Join us on WhatsApp) mean nothing inside the chat: each QR and its caption lines,
 * up to the next rule, are left out.
 */
export function withoutQrBlocks<T extends { qr?: string; text?: string }>(lines: T[]): T[] {
  const out: T[] = [];
  let skipping = false;
  for (const l of lines) {
    if (l.qr) { skipping = true; continue; }
    if (skipping && /^-+$/.test(l.text ?? "")) skipping = false;
    if (!skipping) out.push(l);
  }
  return out;
}

export async function billWhatsAppLink(db: PrismaClient, ctx: AccessContext, orderId: string, raw: unknown) {
  const { to } = input.parse(raw ?? {});
  const order = await db.order.findFirst({ where: { id: orderId, organizationId: ctx.organizationId }, select: { outletId: true, customerId: true, customer: { select: { phone: true } } } });
  if (!order) throw new NotFoundError("Order not found");
  assertOutletAccess(ctx, order.outletId);
  if (!can(ctx, "order.view", order.outletId)) throw new ForbiddenError("Missing permission to send this bill");
  const phone = normalizePhone(to ?? order.customer?.phone);
  if (!phone) throw new ValidationError(to ? "Enter the guest's WhatsApp number, e.g. +91 98765 43210" : "The guest has no mobile number: enter one");
  if (!to && order.customerId && !(await mayMessage(db, ctx.organizationId, order.customerId, "WHATSAPP", "TRANSACTIONAL"))) {
    throw new ValidationError("The guest opted out of WhatsApp messages");
  }
  const bill = await getOrderBill(db, ctx, orderId);
  const { thermalBillDoc } = await import("@/server/services/printing");
  const { plain } = await import("@/integrations/printer/escpos");
  const { lines } = await thermalBillDoc(db, ctx, bill, order.outletId);
  const text = plain(withoutQrBlocks(lines)).replace(/\n{3,}/g, "\n\n").trim();
  return { link: whatsAppLink(phone, billWhatsAppText(bill.restaurant.name, text)), target: maskPhone(phone) };
}
