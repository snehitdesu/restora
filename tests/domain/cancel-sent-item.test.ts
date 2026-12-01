/**
 * Remove an item that was sent to the kitchen but not started (owner decision 2026-11-28, orders.cancelSentItem):
 * a reason is required; allowed while the tickets are New or Accepted, never once cooking starts; a manager does it
 * directly, the till needs a manager's PIN approval for exactly that item; totals follow; the audit row names who asked
 * and who approved; a VOID slip for just that item prints; nothing is removed twice or across restaurants.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { hashToken } from "@/server/auth/session";
import { createOrder, addOrderItem, submitOrder, cancelSentItem, SentItemApprovalError } from "@/server/services/orders";
import { updateKOTStatus } from "@/server/services/kot";
import { autoPrintKots } from "@/server/services/printing";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { NotFoundError, ValidationError, ForbiddenError } from "@/server/db/scope";
import { makeEnv, type Env } from "./growthSupport";

let env: Env;
let approverId: string;

/** An order with the given lines, sent to the kitchen. */
async function sent(lines: Array<{ name: string; qty: number; unitPrice: number }>) {
  const o = await createOrder(env.owner, { outletId: env.outletA });
  const items: string[] = [];
  for (const l of lines) items.push(((await addOrderItem(env.owner, o.id, l)) as { id: string }).id);
  await submitOrder(env.owner, o.id);
  const kots = await prisma.kot.findMany({ where: { orderId: o.id }, include: { items: true } });
  return { id: o.id, items, kots };
}
const approvalFor = async (requesterId: string, itemId: string, over: Partial<{ scope: string; approver: string }> = {}) => {
  const token = `tok-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  await prisma.pinApproval.create({ data: { organizationId: env.orgId, outletId: env.outletA, terminalId: "terminal-test", approverId: over.approver ?? approverId, requesterId, scope: over.scope ?? "order.cancel_sent", targetId: itemId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 60_000) } });
  return token;
};

beforeAll(async () => {
  env = await makeEnv("Csi");
  const u = await prisma.user.create({ data: { organizationId: env.orgId, email: `mgr-csi-${Date.now().toString(36)}@example.test`, name: "Manager Approver", passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: env.orgId, userId: u.id, outletId: env.outletA, role: "MANAGER" } });
  approverId = u.id;
  await prisma.printer.create({ data: { organizationId: env.orgId, outletId: env.outletA, name: "Kitchen", role: "KOT", transport: "SIMULATED", autoPrint: true } });
});
afterAll(async () => { await prisma.$disconnect(); });

describe("remove a sent item before cooking", () => {
  it("a manager removes one item: its kitchen line is cancelled, the ticket and the other item stay, the total follows", async () => {
    const o = await sent([{ name: "Thali", qty: 1, unitPrice: 200 }, { name: "Lassi", qty: 1, unitPrice: 100 }]);
    const before = Number((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total);
    await cancelSentItem(env.manager, o.items[1], { reason: "Guest changed their mind" });
    expect(await prisma.orderItem.findUnique({ where: { id: o.items[1] } })).toBeNull();
    const lines = await prisma.kotItem.findMany({ where: { kot: { orderId: o.id } } });
    expect(lines.filter((l) => l.status === "CANCELLED").map((l) => l.name)).toEqual(["Lassi"]);
    expect(lines.filter((l) => l.status !== "CANCELLED").map((l) => l.name)).toEqual(["Thali"]);
    expect((await prisma.kot.findMany({ where: { orderId: o.id } })).every((k) => k.status !== "CANCELLED")).toBe(true);
    const after = Number((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total);
    expect(after).toBeLessThan(before);
    expect(after).toBeGreaterThan(0);
  });

  it("a ticket left with no live item is cancelled, and the audit row says who and why", async () => {
    const o = await sent([{ name: "Soup", qty: 1, unitPrice: 80 }]);
    await cancelSentItem(env.manager, o.items[0], { reason: "Wrong table" });
    expect((await prisma.kot.findMany({ where: { orderId: o.id } })).map((k) => k.status)).toEqual(["CANCELLED"]);
    const audit = await prisma.auditLog.findFirst({ where: { organizationId: env.orgId, entityType: "OrderItem", entityId: o.items[0], action: "VOID" } });
    expect(JSON.parse(audit!.after!)).toMatchObject({ removedBeforeCooking: true, reason: "Wrong table", approvedById: env.manager.userId, ticketsCancelled: [o.kots[0].number] });
  });

  it("works while the ticket is Accepted, and is refused once cooking has started", async () => {
    const a = await sent([{ name: "Dosa", qty: 1, unitPrice: 90 }, { name: "Vada", qty: 1, unitPrice: 40 }]);
    await updateKOTStatus(env.kitchen, a.kots[0].id, "ACCEPTED");
    await expect(cancelSentItem(env.manager, a.items[1], { reason: "Not needed" })).resolves.toBeTruthy();
    const b = await sent([{ name: "Biryani", qty: 1, unitPrice: 250 }]);
    await updateKOTStatus(env.kitchen, b.kots[0].id, "ACCEPTED");
    await updateKOTStatus(env.kitchen, b.kots[0].id, "PREPARING");
    await expect(cancelSentItem(env.manager, b.items[0], { reason: "Not needed" })).rejects.toThrow(/already started/);
    expect(await prisma.orderItem.findUnique({ where: { id: b.items[0] } })).not.toBeNull();
  });

  it("needs a real reason", async () => {
    const o = await sent([{ name: "Tea", qty: 1, unitPrice: 20 }]);
    await expect(cancelSentItem(env.manager, o.items[0], { reason: "x" })).rejects.toBeInstanceOf(ZodError);
    await expect(cancelSentItem(env.manager, o.items[0], { reason: "  " })).rejects.toBeInstanceOf(ZodError);
  });

  it("refuses an item that was never sent, a closed bill, and another restaurant's item", async () => {
    const o = await createOrder(env.owner, { outletId: env.outletA });
    const draft = ((await addOrderItem(env.owner, o.id, { name: "Draft", qty: 1, unitPrice: 10 })) as { id: string }).id;
    await expect(cancelSentItem(env.manager, draft, { reason: "Not sent yet" })).rejects.toThrow(/never sent/);
    const closed = await sent([{ name: "Paid dish", qty: 1, unitPrice: 60 }]);
    await prisma.order.update({ where: { id: closed.id }, data: { status: "PAID" } });
    await expect(cancelSentItem(env.manager, closed.items[0], { reason: "Too late" })).rejects.toBeInstanceOf(ValidationError);
    const live = await sent([{ name: "Other", qty: 1, unitPrice: 60 }]);
    await expect(cancelSentItem(env.foreign, live.items[0], { reason: "Not mine" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("a retry finds the item gone and removes nothing twice", async () => {
    const o = await sent([{ name: "Once", qty: 1, unitPrice: 70 }, { name: "Twice", qty: 1, unitPrice: 30 }]);
    await cancelSentItem(env.manager, o.items[0], { reason: "Mistake" });
    await expect(cancelSentItem(env.manager, o.items[0], { reason: "Mistake" })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("who may do it", () => {
  it("the person at the till cannot do it alone: the answer says a manager's PIN approval is needed", async () => {
    const o = await sent([{ name: "Wrap", qty: 1, unitPrice: 120 }]);
    const err = await cancelSentItem(env.cashier, o.items[0], { reason: "Guest left" }).catch((e) => e);
    expect(err).toBeInstanceOf(SentItemApprovalError);
    expect(err).toBeInstanceOf(ForbiddenError);
    expect(err.details).toEqual({ code: "APPROVAL_REQUIRED", approvalScope: "order.cancel_sent", targetId: o.items[0] });
    expect(await prisma.orderItem.findUnique({ where: { id: o.items[0] } })).not.toBeNull();
  });

  it("with a manager's PIN approval for exactly that item the till can do it, audited under both names; the approval works once", async () => {
    const o = await sent([{ name: "Roll", qty: 1, unitPrice: 110 }, { name: "Chai", qty: 1, unitPrice: 30 }]);
    const token = await approvalFor(env.cashier.userId, o.items[0]);
    await cancelSentItem(env.cashier, o.items[0], { reason: "Guest left" }, undefined, { approvalToken: token });
    const audit = await prisma.auditLog.findFirst({ where: { organizationId: env.orgId, entityType: "OrderItem", entityId: o.items[0], action: "VOID" } });
    expect(JSON.parse(audit!.after!)).toMatchObject({ requestedById: env.cashier.userId, approvedById: approverId });
    expect(JSON.parse(audit!.after!).pinApprovalId).toBeTruthy();
    // the same approval cannot remove another item
    await expect(cancelSentItem(env.cashier, o.items[1], { reason: "Again" }, undefined, { approvalToken: token })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("an approval for another item, another scope or another person does not work", async () => {
    const o = await sent([{ name: "Idli", qty: 1, unitPrice: 50 }, { name: "Pongal", qty: 1, unitPrice: 60 }]);
    await expect(cancelSentItem(env.cashier, o.items[0], { reason: "Not needed" }, undefined, { approvalToken: await approvalFor(env.cashier.userId, o.items[1]) })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(cancelSentItem(env.cashier, o.items[0], { reason: "Not needed" }, undefined, { approvalToken: await approvalFor(env.cashier.userId, o.items[0], { scope: "order.discount" }) })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(cancelSentItem(env.cashier, o.items[0], { reason: "Not needed" }, undefined, { approvalToken: await approvalFor("someone-else", o.items[0]) })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await prisma.orderItem.findUnique({ where: { id: o.items[0] } })).not.toBeNull();
  });
});

describe("the kitchen paper", () => {
  it("prints a VOID slip listing just the cancelled item, once", async () => {
    const o = await sent([{ name: "Paneer Tikka", qty: 1, unitPrice: 260 }, { name: "Naan", qty: 2, unitPrice: 50 }]);
    await autoPrintKots(env.owner, o.id);
    await cancelSentItem(env.manager, o.items[1], { reason: "Changed order" });
    await settleAfterCommit();
    const slips = await prisma.printJob.findMany({ where: { organizationId: env.orgId, sourceType: "KotVoid", sourceId: o.kots[0].id, dedupeKey: { startsWith: `kotline:${o.kots[0].id}:` } } });
    expect(slips).toHaveLength(1);
    expect(slips[0].content).toContain("Naan");
    expect(slips[0].content).not.toContain("Paneer Tikka");
  });
});
