/**
 * Split-bill and equal-share helpers for the counter POS. Display only: the server decides (orderOps.splitOrder moves
 * the lines and prices both bills; payment.createPayment works out each equal share). These give the cashier the same
 * figures before they confirm.
 */
import type { OrderDTO, PaymentDTO } from "@/features/pos/types";
import { estimateTotals, type EstimateLine } from "@/features/pos/estimate";
import { toNumber } from "@/lib/format";

export type KitchenState = "NOT_SENT" | "IN_KITCHEN" | "READY" | "SERVED" | "VOIDED";

export const KITCHEN_LABEL: Record<KitchenState, string> = { NOT_SENT: "Not sent", IN_KITCHEN: "In kitchen", READY: "Ready", SERVED: "Served", VOIDED: "Voided by kitchen" };

/** Where a line is in the kitchen, from the tickets it was fired on (a line on several tickets shows the least advanced). */
export function kitchenState(order: Pick<OrderDTO, "kots">, orderItemId: string): KitchenState {
  const tickets = (order.kots ?? []).filter((k) => k.items?.some((i) => i.orderItemId === orderItemId));
  if (!tickets.length) return "NOT_SENT";
  if (tickets.every((k) => k.status === "CANCELLED")) return "VOIDED";
  const live = tickets.filter((k) => k.status !== "CANCELLED");
  if (live.every((k) => k.status === "SERVED")) return "SERVED";
  if (live.every((k) => k.status === "READY" || k.status === "SERVED")) return "READY";
  return "IN_KITCHEN";
}

const HOLDS = new Set(["PENDING", "SUCCESS", "PARTIAL"]);

/** Why this bill cannot be split or merged away right now (the server refuses the same), or null. */
export function reshapeBlocker(order: Pick<OrderDTO, "status" | "payments">): string | null {
  if (["PAID", "CANCELLED", "REFUNDED"].includes(order.status)) return `This order is ${order.status.toLowerCase()}`;
  if ((order.payments ?? []).some((p) => HOLDS.has(p.status))) return "This bill already has a payment on it. Settle or refund it first; to share the rest, use Equal shares.";
  return null;
}

type Totals = ReturnType<typeof estimateTotals>;
export type SplitPreview = { kept: Totals; moved: Totals; movedLines: number; error: string | null };

const round2 = (x: number) => Math.round((x + Math.sign(x) * Number.EPSILON) * 100) / 100;

/**
 * Both bills after moving `moves[itemId]` units of each line to a new bill, priced as the server does: a part of a line
 * takes its share of the line's own discount, and the order discount is shared by the value each bill carries.
 */
export function previewSplit(order: Pick<OrderDTO, "items" | "discount">, moves: Record<string, number>): SplitPreview {
  const kept: EstimateLine[] = [];
  const moved: EstimateLine[] = [];
  let movedLines = 0;
  let error: string | null = null;
  for (const it of order.items) {
    const qty = toNumber(it.qty);
    const take = Math.max(0, Math.min(qty, moves[it.id] ?? 0));
    const line = { unitPrice: toNumber(it.unitPrice), modifiersPerUnit: it.modifiers.reduce((a, m) => a + toNumber(m.priceDelta), 0), taxPct: toNumber(it.taxPct ?? 0) };
    const discount = toNumber(it.discount ?? 0);
    const movedDiscount = take === qty ? discount : round2((discount * take) / qty);
    if (take > 0) {
      movedLines++;
      moved.push({ ...line, qty: take, discount: movedDiscount });
    }
    if (take < qty) kept.push({ ...line, qty: qty - take, discount: round2(discount - movedDiscount) });
  }
  if (movedLines === 0) error = "Choose what goes on the new bill";
  else if (kept.length === 0) error = "Leave at least one item on this bill (to move the whole order, move it to another table)";
  const value = (ls: EstimateLine[]) => estimateTotals(ls).subtotal;
  const [k, m] = [value(kept), value(moved)];
  const discount = toNumber(order.discount);
  const movedShare = discount > 0 && k + m > 0 ? round2((discount * m) / (k + m)) : 0;
  return { kept: estimateTotals(kept, round2(discount - movedShare)), moved: estimateTotals(moved, movedShare), movedLines, error };
}

/** Collected (SUCCESS / partly refunded) equal-share payments, in share order. */
export function paidShares(payments: PaymentDTO[] = []) {
  return payments.filter((p) => (p.status === "SUCCESS" || p.status === "PARTIAL") && p.shareIndex && p.shareCount).sort((a, b) => (a.shareIndex ?? 0) - (b.shareIndex ?? 0));
}

/** Counter payments started but never confirmed (a restart or lost answer mid-payment): confirm or decline them first. */
export function unconfirmedCounterPayments(payments: PaymentDTO[] = []) {
  return payments.filter((p) => p.status === "PENDING" && !p.provider && p.method !== "ONLINE");
}

export const shareLabel = (p: Pick<PaymentDTO, "shareIndex" | "shareCount">) => (p.shareIndex && p.shareCount ? `Share ${p.shareIndex} of ${p.shareCount}` : null);
