/**
 * Roadmap G-11: item-level completion on the KDS.
 *
 *  - while a ticket is being prepared, each dish is ticked done (or unticked); the ticket stays in progress until the last
 *    live dish is done, then becomes READY exactly as a whole-ticket "Ready" would (stamp, "Order ready" alert);
 *  - before the ticket is started or once it is ready, ticking is refused (the whole-ticket actions apply);
 *  - a dish cancelled on its own is never ticked, never counted, and never revived by a later ticket move (regression:
 *    every ticket move used to rewrite every line of the ticket, the cancelled one included);
 *  - only the kitchen's permission ticks; another restaurant's ticket, or a dish of another ticket, is not found.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { createOrder, addOrderItem, submitOrder, cancelSentItem } from "@/server/services/orders";
import { setKotItemDone, updateKOTStatus } from "@/server/services/kot";
import { makeEnv, type Env } from "./growthSupport";

let env: Env;
beforeAll(async () => { env = await makeEnv("Tick"); });
afterAll(async () => { await prisma.$disconnect(); });

/** An order of the given dishes sent to the kitchen (one ticket); returns the ticket with its lines by name. */
async function sent(names: string[]) {
  const o = await createOrder(env.owner, { outletId: env.outletA });
  const orderItems: Record<string, string> = {};
  for (const name of names) orderItems[name] = ((await addOrderItem(env.owner, o.id, { name, qty: 1, unitPrice: 100 })) as { id: string }).id;
  await submitOrder(env.owner, o.id);
  const kot = await prisma.kot.findFirstOrThrow({ where: { orderId: o.id }, include: { items: true } });
  const line = (name: string) => kot.items.find((i) => i.name === name)!.id;
  return { orderId: o.id, kot, line, orderItems };
}
const cook = async (kotId: string, ctx: AccessContext = env.kitchen) => {
  await updateKOTStatus(ctx, kotId, "ACCEPTED");
  await updateKOTStatus(ctx, kotId, "PREPARING");
};
const statusOf = (kotItemId: string) => prisma.kotItem.findUniqueOrThrow({ where: { id: kotItemId } }).then((i) => i.status);

describe("ticking dishes", () => {
  it("each dish is ticked or unticked while cooking; the last one makes the ticket ready, with its alert", async () => {
    const t = await sent(["Dosa", "Idli", "Vada"]);
    await cook(t.kot.id);
    expect(await setKotItemDone(env.kitchen, t.kot.id, t.line("Dosa"), true)).toMatchObject({ itemStatus: "READY", ticketStatus: "PREPARING", remaining: 2 });
    expect(await setKotItemDone(env.kitchen, t.kot.id, t.line("Idli"), true)).toMatchObject({ ticketStatus: "PREPARING", remaining: 1 });
    // Changed their mind: back to not done, and ticking it twice is harmless.
    expect(await setKotItemDone(env.kitchen, t.kot.id, t.line("Idli"), false)).toMatchObject({ itemStatus: "PREPARING", remaining: 2 });
    await setKotItemDone(env.kitchen, t.kot.id, t.line("Idli"), true);
    await setKotItemDone(env.kitchen, t.kot.id, t.line("Idli"), true);
    expect(await statusOf(t.line("Vada"))).toBe("PREPARING");
    const last = await setKotItemDone(env.kitchen, t.kot.id, t.line("Vada"), true);
    expect(last).toMatchObject({ ticketStatus: "READY", remaining: 0 });
    const kot = await prisma.kot.findUniqueOrThrow({ where: { id: t.kot.id }, include: { items: true } });
    expect(kot.readyAt).not.toBeNull();
    expect(kot.items.every((i) => i.status === "READY")).toBe(true);
    expect(await prisma.notification.count({ where: { organizationId: env.orgId, type: "ORDER_READY", body: { contains: `order #${t.orderId.slice(-6).toUpperCase()}` } } })).toBe(1);
    // Each tick is on the audit trail.
    expect(await prisma.auditLog.count({ where: { organizationId: env.orgId, entityType: "KotItem", entityId: t.line("Idli") } })).toBe(3);
  });

  it("before cooking starts and once the ticket is ready, ticking is refused", async () => {
    const t = await sent(["Tea"]);
    await expect(setKotItemDone(env.kitchen, t.kot.id, t.line("Tea"), true)).rejects.toBeInstanceOf(ValidationError);
    await updateKOTStatus(env.kitchen, t.kot.id, "ACCEPTED");
    await expect(setKotItemDone(env.kitchen, t.kot.id, t.line("Tea"), true)).rejects.toThrow(/being prepared \(it is accepted\)/);
    await updateKOTStatus(env.kitchen, t.kot.id, "PREPARING");
    await updateKOTStatus(env.kitchen, t.kot.id, "READY");
    await expect(setKotItemDone(env.kitchen, t.kot.id, t.line("Tea"), false)).rejects.toBeInstanceOf(ValidationError);
  });

  it("a dish cancelled before cooking stays cancelled when the ticket moves, is not ticked and does not hold the ticket back", async () => {
    const t = await sent(["Thali", "Lassi"]);
    await cancelSentItem(env.manager, t.orderItems.Lassi, { reason: "Guest changed their mind" });
    expect(await statusOf(t.line("Lassi"))).toBe("CANCELLED");
    await cook(t.kot.id);
    expect(await statusOf(t.line("Lassi"))).toBe("CANCELLED"); // was revived as PREPARING before the fix
    await expect(setKotItemDone(env.kitchen, t.kot.id, t.line("Lassi"), true)).rejects.toThrow(/Lassi was cancelled/);
    expect(await setKotItemDone(env.kitchen, t.kot.id, t.line("Thali"), true)).toMatchObject({ ticketStatus: "READY", remaining: 0 });
    expect(await statusOf(t.line("Lassi"))).toBe("CANCELLED");
  });

  it("only the kitchen ticks; another restaurant's ticket and a dish of another ticket are not found", async () => {
    const t = await sent(["Poha", "Upma"]);
    await cook(t.kot.id);
    await expect(setKotItemDone(env.cashier, t.kot.id, t.line("Poha"), true)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setKotItemDone(env.foreign, t.kot.id, t.line("Poha"), true)).rejects.toBeInstanceOf(NotFoundError);
    const other = await sent(["Chai"]);
    await expect(setKotItemDone(env.kitchen, t.kot.id, other.line("Chai"), true)).rejects.toBeInstanceOf(NotFoundError);
    expect(await statusOf(t.line("Poha"))).toBe("PREPARING");
  });
});
