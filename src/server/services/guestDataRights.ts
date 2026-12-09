/**
 * A guest's data rights (must-do; India's DPDP Act: access, correction, erasure). Correction is the ordinary customer
 * edit; this file adds the other two, for the Owner only (customer.export):
 *  - export: everything RESTORA holds about one guest, as one JSON document;
 *  - erase: the guest's personal details are removed for good. Bills and tax invoices stay (tax law requires them to
 *    be kept), still counted in reports, but no longer tied to a named person: the profile row is kept as
 *    "Erased guest" so every order, booking and invoice keeps a valid link. Addresses, consents and loyalty go; the
 *    guest's booking contact details and feedback comments are cleared. The audit row records that an erasure
 *    happened and why, never what was erased.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { runInTx } from "@/server/services/_workflow";
import { writeAudit } from "@/server/audit/log";
import { num } from "@/domain/money";

export const ERASED_NAME = "Erased guest";

async function loadCustomer(db: Pick<PrismaClient, "customer">, ctx: AccessContext, id: string) {
  const c = await db.customer.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!c) throw new NotFoundError("Customer not found");
  return c;
}

export async function exportGuestData(db: PrismaClient, ctx: AccessContext, customerId: string) {
  assertCan(ctx, "customer.export");
  const org = ctx.organizationId;
  const c = await loadCustomer(db, ctx, customerId);
  const [addresses, consents, loyalty, loyaltyTxns, reservations, feedback, orders] = await Promise.all([
    db.customerAddress.findMany({ where: { organizationId: org, customerId } }),
    db.customerConsent.findMany({ where: { organizationId: org, customerId } }),
    db.loyaltyAccount.findFirst({ where: { organizationId: org, customerId } }),
    db.loyaltyTransaction.findMany({ where: { organizationId: org, customerId }, orderBy: { createdAt: "asc" } }),
    db.reservation.findMany({ where: { organizationId: org, customerId }, select: { reservedAt: true, partySize: true, status: true, notes: true, guestName: true, guestPhone: true, createdAt: true }, orderBy: { reservedAt: "asc" } }),
    db.feedback.findMany({ where: { organizationId: org, customerId }, select: { rating: true, comment: true, createdAt: true }, orderBy: { createdAt: "asc" } }),
    db.order.findMany({ where: { organizationId: org, customerId }, select: { createdAt: true, invoiceNo: true, channel: true, status: true, total: true }, orderBy: { createdAt: "asc" } }),
  ]);
  return {
    exportedAt: new Date().toISOString(),
    guest: { name: c.name, phone: c.phone, email: c.email, birthday: c.birthday, anniversary: c.anniversary, notes: c.notes, preferences: c.preferences, createdAt: c.createdAt },
    addresses, consents, loyalty, loyaltyTransactions: loyaltyTxns, reservations, feedback,
    orders: orders.map((o) => ({ ...o, total: num(o.total) })),
  };
}

const eraseSchema = z.object({ reason: z.string().trim().min(3, "Say why (for example: the guest asked on 30 Nov by phone)").max(200), confirmName: z.string().trim() }).strict();

export async function eraseGuest(ctx: AccessContext, customerId: string, input: z.input<typeof eraseSchema>, db: PrismaClient = prisma) {
  assertCan(ctx, "customer.export");
  const d = eraseSchema.parse(input);
  const org = ctx.organizationId;
  return runInTx(db, async (tx) => {
    const c = await loadCustomer(tx, ctx, customerId);
    if (c.name === ERASED_NAME && !c.phone && !c.email) throw new ValidationError("This guest's details were already erased");
    if (d.confirmName.toLowerCase() !== c.name.trim().toLowerCase()) throw new ValidationError("Type the guest's name exactly to confirm");
    // tenant-scope: the customer was loaded with the organization just above
    await tx.customer.update({ where: { id: c.id }, data: { name: ERASED_NAME, phone: null, email: null, birthday: null, anniversary: null, notes: null, preferences: null } });
    await tx.customerAddress.deleteMany({ where: { organizationId: org, customerId } });
    await tx.customerConsent.deleteMany({ where: { organizationId: org, customerId } });
    await tx.loyaltyTransaction.deleteMany({ where: { organizationId: org, customerId } });
    await tx.loyaltyAccount.deleteMany({ where: { organizationId: org, customerId } });
    await tx.reservation.updateMany({ where: { organizationId: org, customerId }, data: { guestName: null, guestPhone: null, notes: null } });
    await tx.feedback.updateMany({ where: { organizationId: org, customerId }, data: { comment: null } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Customer", entityId: c.id, after: { erased: true, reason: d.reason } });
    return { erased: true as const };
  });
}
