/**
 * Optional kitchen display (Owner request 2026-11-22). Per outlet: Outlet.kdsEnabled.
 *
 * On (default): unchanged. The kitchen moves tickets on the display; the last ticket SERVED or CANCELLED on a paid
 * order frees its token (orderToken.releaseIfCompleteTx).
 *
 * Off ("printed kitchen tickets only"): tickets are still created and printed: the cooks work from paper, voids still
 * print a VOID slip, and the POS still shows which items were sent. Nobody moves them on a screen, so the system
 * closes them when the order is paid (payment.settleOrderTx calls closeTicketsWithoutKdsTx just before the token
 * release). Without that, a paid order would hold its cyclic token forever, sit in "paid, not yet served" lists and
 * keep the kitchen counts up. Closed tickets get SERVED with servedAt, but no readyAt: nobody marked them ready, so
 * they never enter the prep-time report as fake samples. One audit row per order names the tickets closed.
 *
 * Switching the display off also closes the open tickets of orders that are already paid (closeStaleTicketsTx), so
 * the switch never leaves tokens held. Unpaid orders keep their open tickets until they are paid.
 */
import type { Prisma } from "@prisma/client";
import type { AccessContext } from "@/server/db/scope";
import { writeAudit } from "@/server/audit/log";
import { releaseIfCompleteTx } from "@/server/services/orderToken";
import { signalKitchen } from "@/server/services/kitchenEvents";

type Tx = Prisma.TransactionClient;

const OPEN_TICKET = { notIn: ["SERVED", "CANCELLED"] };

/** Does this outlet use a kitchen display screen? Unknown outlet = true (the unchanged behaviour). */
export async function outletUsesKdsTx(tx: Tx, organizationId: string, outletId: string): Promise<boolean> {
  const o = await tx.outlet.findFirst({ where: { id: outletId, organizationId }, select: { kdsEnabled: true } });
  return o?.kdsEnabled ?? true;
}

/**
 * Close the order's open kitchen tickets (SERVED) when its outlet has no kitchen display. No-op when the outlet uses
 * the display, or when nothing is open. Returns the ticket numbers closed. Call inside the settling transaction,
 * before the token release.
 */
export async function closeTicketsWithoutKdsTx(tx: Tx, ctx: AccessContext, orderId: string, via: "paid" | "kitchen display turned off" = "paid"): Promise<number[]> {
  const order = await tx.order.findUnique({ where: { id: orderId, organizationId: ctx.organizationId }, select: { outletId: true } });
  if (!order || (await outletUsesKdsTx(tx, ctx.organizationId, order.outletId))) return [];
  const open = await tx.kot.findMany({ where: { organizationId: ctx.organizationId, orderId, status: OPEN_TICKET }, select: { id: true, number: true, servedAt: true } });
  if (open.length === 0) return [];
  const now = new Date();
  for (const k of open) {
    // Compare-and-set on "still open", like updateKOTStatus: a ticket someone closed meanwhile is left as it is.
    await tx.kot.updateMany({ where: { id: k.id, organizationId: ctx.organizationId, status: OPEN_TICKET }, data: { status: "SERVED", ...(k.servedAt === null ? { servedAt: now } : {}) } });
    await tx.kotItem.updateMany({ where: { kotId: k.id, status: OPEN_TICKET }, data: { status: "SERVED" } });
  }
  signalKitchen(order.outletId); // roadmap G-13: open boards drop the closed tickets
  const numbers = open.map((k) => k.number).sort((a, b) => a - b);
  await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, after: { kotsClosed: numbers, via, reason: "no kitchen display at this outlet" } });
  return numbers;
}

/**
 * The display was just turned off: close the open tickets of orders that are already paid, and free their tokens.
 * Returns how many orders were tidied. Unpaid orders keep their tickets open until they are paid.
 */
export async function closeStaleTicketsTx(tx: Tx, ctx: AccessContext, outletId: string): Promise<number> {
  const paid = await tx.order.findMany({
    where: { organizationId: ctx.organizationId, outletId, status: "PAID", kots: { some: { status: OPEN_TICKET } } },
    select: { id: true },
    take: 1000,
  });
  for (const o of paid) {
    await closeTicketsWithoutKdsTx(tx, ctx, o.id, "kitchen display turned off");
    await releaseIfCompleteTx(tx, ctx, o.id);
  }
  return paid.length;
}
