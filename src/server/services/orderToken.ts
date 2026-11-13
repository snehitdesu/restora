/**
 * Issue the customer token of an order (domain/token.ts) in the caller's transaction.
 *
 * An order gets its token once, when it is confirmed: when it is first sent to the kitchen (kot.createKOTsForOrder,
 * the single place kitchen tickets are made: POS, captain, guest QR, prepaid release, aggregator) or, for an order
 * with nothing for the kitchen, when it is settled (payment.settleOrderTx). A held bill (saved, not sent) has no
 * token yet. Later rounds, moves, merges, splits, payments and reprints keep it; cancelling an order retires its
 * token (the counter never goes back).
 *
 * The business date is taken when the token is issued, from the outlet's business-day calendar (the same one day
 * close, finance and reports use), and stored on the order: it never changes afterwards.
 */
import type { Tx } from "@/server/services/_workflow";
import { nextCounter } from "@/server/services/counters";
import { formatToken, tokenBusinessDate } from "@/domain/token";
import { outletDayCalendar } from "@/server/services/businessDay";

export type OrderToken = { token: string; tokenNo: number; tokenDate: string };

export async function assignOrderTokenTx(tx: Tx, orderId: string, at: Date = new Date()): Promise<OrderToken | null> {
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { organizationId: true, outletId: true, token: true, tokenNo: true, tokenDate: true } });
  if (!order) return null;
  if (order.tokenNo != null && order.token && order.tokenDate) return { token: order.token, tokenNo: order.tokenNo, tokenDate: order.tokenDate };
  const outlet = await tx.outlet.findUniqueOrThrow({ where: { id: order.outletId }, select: { tokenPrefix: true } });
  const tokenDate = tokenBusinessDate(at, await outletDayCalendar(tx, order.outletId));
  const tokenNo = await nextCounter(tx, order.organizationId, order.outletId, "ORDER_TOKEN", tokenDate);
  const token = formatToken(outlet.tokenPrefix, tokenNo);
  // Compare-and-set: only an order without a token takes this one.
  const set = await tx.order.updateMany({ where: { id: orderId, tokenNo: null }, data: { tokenNo, tokenDate, token } });
  if (set.count === 1) return { token, tokenNo, tokenDate };
  const now = await tx.order.findUniqueOrThrow({ where: { id: orderId }, select: { token: true, tokenNo: true, tokenDate: true } });
  return now.token && now.tokenNo != null && now.tokenDate ? { token: now.token, tokenNo: now.tokenNo, tokenDate: now.tokenDate } : null;
}
