/**
 * "Join us on WhatsApp" (Owner request 2026-11-24). The bill can print a QR code that opens a WhatsApp chat with the
 * restaurant's own number, with "please send me your offers" already typed (receiptTemplate.ts whatsappNumber). When a
 * guest sends it, their own WhatsApp has proven the number is theirs and the message is their yes: staff record it
 * here with the number the message came from, and the guest joins the WhatsApp offers list (consent source
 * GUEST_WHATSAPP), ready for campaigns.
 *
 * Find-or-create by phone: an existing guest keeps their name and record; a new guest is created with the name given
 * (or "WhatsApp guest"). Only WhatsApp marketing consent changes.
 */
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, runInTx } from "@/server/services/_workflow";
import { setConsent } from "@/server/services/consent";
import { normalizePhone } from "@/integrations/messaging";

const joinSchema = z.object({
  phone: z.string().trim().min(1).max(24),
  name: z.string().trim().max(80).optional(),
});

/** The ways one Indian or international mobile number may have been typed into a customer record. */
export function phoneVariants(e164: string): string[] {
  const out = new Set([e164, e164.slice(1)]);
  if (e164.startsWith("+91") && e164.length === 13) out.add(e164.slice(3));
  return [...out];
}

export async function recordWhatsAppJoin(ctx: AccessContext, input: z.input<typeof joinSchema>, db: Client = prisma) {
  assertCan(ctx, "customer.manage");
  const data = joinSchema.parse(input);
  const e164 = normalizePhone(data.phone);
  if (!e164) throw new ValidationError("Enter the mobile number the WhatsApp message came from", { fieldErrors: { phone: ["Not a valid mobile number"] } });
  return runInTx(db, async (tx) => {
    let customer = await tx.customer.findFirst({ where: { organizationId: ctx.organizationId, phone: { in: phoneVariants(e164) } }, select: { id: true, name: true } });
    const created = !customer;
    if (!customer) {
      // Stored the way the counter types an Indian number (10 digits); other countries in full international form.
      const stored = e164.startsWith("+91") && e164.length === 13 ? e164.slice(3) : e164;
      customer = await tx.customer.create({ data: { organizationId: ctx.organizationId, name: data.name || "WhatsApp guest", phone: stored }, select: { id: true, name: true } });
      await writeAudit(tx, ctx, { action: "CREATE", entityType: "Customer", entityId: customer.id, after: { name: customer.name, phone: stored, via: "whatsapp_join" } });
    }
    const before = await tx.customerConsent.findFirst({ where: { organizationId: ctx.organizationId, customerId: customer.id, channel: "WHATSAPP" }, select: { marketing: true } });
    await setConsent(ctx, customer.id, [{ channel: "WHATSAPP", marketing: true }], "GUEST_WHATSAPP", tx);
    return { customerId: customer.id, name: customer.name, created, alreadyAgreed: before?.marketing === true };
  });
}
