/**
 * Must-do (legal, DPDP): the Owner downloads everything held about one guest, or erases the guest's personal details;
 * bills and tax invoices stay (tax law) and still count, but no longer name the guest.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { eraseGuest, exportGuestData, ERASED_NAME } from "@/server/services/guestDataRights";
import { ForbiddenError, ValidationError } from "@/server/db/scope";
import { makeEnv, type Env } from "./growthSupport";

let env: Env, guest: string, orderId: string;

beforeAll(async () => {
  env = await makeEnv("Gdr");
  guest = (await prisma.customer.create({ data: { organizationId: env.orgId, name: "Asha Rao", phone: "9876543210", email: "asha@example.com", notes: "likes window seat" } })).id;
  await prisma.customerAddress.create({ data: { organizationId: env.orgId, customerId: guest, line1: "1 MG Road", city: "Guntur" } as never }).catch(() => undefined);
  await prisma.feedback.create({ data: { organizationId: env.orgId, outletId: env.outletA, customerId: guest, rating: 5, comment: "Lovely dosa" } as never });
  const dosa = (await createMenuItem(env.owner, { name: `Dosa ${Date.now()}`, price: 100 })).id;
  orderId = (await placeOrder(env.owner, { outletId: env.outletA, channel: "TAKEAWAY", submit: true, customerId: guest, items: [{ menuItemId: dosa, qty: 1 }] })).id;
});

describe("a guest's data rights", () => {
  it("the Owner downloads what is held about the guest", async () => {
    const d = await exportGuestData(prisma, env.owner, guest);
    expect(d.guest).toMatchObject({ name: "Asha Rao", phone: "9876543210", email: "asha@example.com" });
    expect(d.orders).toHaveLength(1);
    expect(d.feedback[0]).toMatchObject({ rating: 5, comment: "Lovely dosa" });
  });

  it("only the Owner may download or erase", async () => {
    await expect(exportGuestData(prisma, env.manager, guest)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(eraseGuest(env.manager, guest, { reason: "asked", confirmName: "Asha Rao" })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("erasing needs a reason and the guest's exact name", async () => {
    await expect(eraseGuest(env.owner, guest, { reason: "", confirmName: "Asha Rao" })).rejects.toBeInstanceOf(ZodError);
    await expect(eraseGuest(env.owner, guest, { reason: "asked by phone", confirmName: "Asha" })).rejects.toBeInstanceOf(ValidationError);
  });

  it("erases the personal details for good; the bill stays and still points at the (now anonymous) record", async () => {
    await eraseGuest(env.owner, guest, { reason: "asked by phone on 30 Nov", confirmName: "asha rao" });
    const c = await prisma.customer.findUniqueOrThrow({ where: { id: guest } });
    expect(c).toMatchObject({ name: ERASED_NAME, phone: null, email: null, notes: null });
    expect(await prisma.customerAddress.count({ where: { customerId: guest } })).toBe(0);
    expect((await prisma.feedback.findFirstOrThrow({ where: { customerId: guest } })).comment).toBeNull();
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).customerId).toBe(guest);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: guest, entityType: "Customer" }, orderBy: { createdAt: "desc" } });
    expect(audit.after).toContain("asked by phone on 30 Nov");
    expect(audit.after).not.toContain("9876543210");
    await expect(eraseGuest(env.owner, guest, { reason: "again", confirmName: ERASED_NAME })).rejects.toThrow(/already erased/);
  });
});
