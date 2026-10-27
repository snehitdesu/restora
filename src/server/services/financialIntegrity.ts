/**
 * Financial invariants of orders, payments and refunds, checked on the stored rows (both engines, exact decimals).
 *
 * The services enforce these when money moves (payment.ts, orders.ts); this is the independent check that the
 * stored state still agrees: after a restore, in an ops drill, or at the end of a test. Each rule is the payment
 * service's own rule, so a legitimate state never reads as a fault:
 *
 *   overpaid            collected (SUCCESS + PARTIAL at full amount) > order total. A REFUNDED payment holds
 *                       nothing: a part refunded before settlement frees its share of the balance (payment.ts).
 *   refund_exceeds      Σ refunds of a payment > its amount.
 *   refund_status       the payment's status disagrees with its refunds: REFUNDED needs Σ = amount, PARTIAL needs
 *                       0 < Σ < amount, SUCCESS / PENDING / FAILED need no refund at all.
 *   paid_not_covered    a PAID order (total > 0) whose payments, refunded or not, do not reach its total. A refunded
 *                       share keeps a split bill PAID (the others stood), so REFUNDED counts here. Manual sales
 *                       carry no payment rows (the money is declared at day close) and are not checked.
 *   refunded_not_empty  a REFUNDED order whose payments still hold money.
 *   closed_holding      a CANCELLED order whose payments still hold money (cancelOrder refuses that).
 *   invoice_duplicate   an order with more than one tax invoice (credit notes are separate rows, not counted).
 *   invoice_missing     a PAID or REFUNDED order (total > 0) without its tax invoice. Manual sales and orders the
 *                       aggregator invoices are not invoiced here. Orders settled before invoicing existed have none
 *                       either, so a restored history may grade this one as a warning.
 *   nonpositive_amount  a payment or refund of zero or less.
 *   gateway_refund_unlinked  a gateway refund request marked SUCCEEDED whose Refund row is missing from its payment
 *                       (the books must hold every refund the gateway made).
 *   gateway_refund_overheld  Σ refunds + the amounts still held by unanswered gateway refund requests (PENDING /
 *                       UNKNOWN) > the payment: refundAtGateway reserves before it asks, so this never happens.
 *
 * Read only. Rows are added in JavaScript, never summed by the database (SQLite sums DECIMAL as floating point).
 */
import type { PrismaClient } from "@prisma/client";
import { D } from "@/domain/money";
import { EXTERNALLY_INVOICED } from "@/server/services/invoicing";

export type FinancialViolationKind =
  | "overpaid"
  | "refund_exceeds"
  | "refund_status"
  | "paid_not_covered"
  | "refunded_not_empty"
  | "closed_holding"
  | "invoice_duplicate"
  | "invoice_missing"
  | "nonpositive_amount"
  | "gateway_refund_unlinked"
  | "gateway_refund_overheld";

export type FinancialViolation = { kind: FinancialViolationKind; orderId: string; paymentId?: string; detail: string };

/** Orders are read in pages of this many (a restaurant's whole history fits in memory a page at a time). */
const PAGE = 500;

/**
 * Every violation in one organization, or in the given orders only. An empty list means the money on every order
 * checked agrees with its payments, refunds and invoices.
 */
export async function findFinancialViolations(db: PrismaClient, scope: { organizationId: string; orderIds?: string[] }): Promise<FinancialViolation[]> {
  const out: FinancialViolation[] = [];
  let cursor: string | undefined;
  for (;;) {
    const orders = await db.order.findMany({
      where: { organizationId: scope.organizationId, ...(scope.orderIds ? { id: { in: scope.orderIds } } : {}) },
      select: {
        id: true, status: true, total: true, source: true,
        payments: { select: { id: true, status: true, amount: true, refunds: { select: { id: true, amount: true } } } },
      },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
    });
    const invoiced = await db.taxInvoice.groupBy({ by: ["orderId"], where: { organizationId: scope.organizationId, kind: "INVOICE", orderId: { in: orders.map((o) => o.id) } }, _count: { _all: true } });
    const invoices = new Map(invoiced.map((g) => [g.orderId, g._count._all]));
    const requests = await db.gatewayRefund.findMany({ where: { organizationId: scope.organizationId, paymentId: { in: orders.flatMap((o) => o.payments.map((p) => p.id)) } }, select: { paymentId: true, status: true, amount: true, refundId: true } });
    for (const o of orders) out.push(...orderViolations(o, invoices.get(o.id) ?? 0, requests));
    if (orders.length < PAGE) return out;
    cursor = orders[orders.length - 1].id;
  }
}

type Row = {
  id: string; status: string; total: unknown; source: string;
  payments: Array<{ id: string; status: string; amount: unknown; refunds: Array<{ id: string; amount: unknown }> }>;
};
type GatewayRequest = { paymentId: string; status: string; amount: unknown; refundId: string | null };

function orderViolations(o: Row, invoices: number, requests: GatewayRequest[] = []): FinancialViolation[] {
  const v: FinancialViolation[] = [];
  const add = (kind: FinancialViolationKind, detail: string, paymentId?: string) => v.push({ kind, orderId: o.id, ...(paymentId ? { paymentId } : {}), detail });
  const total = D(o.total as string);
  let collected = D(0); // SUCCESS + PARTIAL at full amount: the balance rule
  let received = D(0); // also REFUNDED: everything that was ever taken
  let held = D(0); // what the guest's money on the order is now (net of refunds)
  for (const p of o.payments) {
    const amount = D(p.amount as string);
    const refunded = p.refunds.reduce((a, r) => a.plus(D(r.amount as string)), D(0));
    if (amount.lte(0)) add("nonpositive_amount", `payment amount ${amount.toFixed(2)}`, p.id);
    for (const r of p.refunds) if (D(r.amount as string).lte(0)) add("nonpositive_amount", `refund amount ${D(r.amount as string).toFixed(2)}`, p.id);
    if (refunded.gt(amount)) add("refund_exceeds", `refunds ${refunded.toFixed(2)} > payment ${amount.toFixed(2)}`, p.id);
    const mine = requests.filter((r) => r.paymentId === p.id);
    for (const r of mine) if (r.status === "SUCCEEDED" && !p.refunds.some((x) => x.id === r.refundId)) add("gateway_refund_unlinked", `gateway refund of ${D(r.amount as string).toFixed(2)} succeeded without its refund row`, p.id);
    const reserved = mine.filter((r) => r.status === "PENDING" || r.status === "UNKNOWN").reduce((a, r) => a.plus(D(r.amount as string)), D(0));
    if (reserved.gt(0) && refunded.plus(reserved).gt(amount)) add("gateway_refund_overheld", `refunds ${refunded.toFixed(2)} + unanswered gateway refunds ${reserved.toFixed(2)} > payment ${amount.toFixed(2)}`, p.id);
    const statusOk =
      p.status === "REFUNDED" ? refunded.eq(amount)
      : p.status === "PARTIAL" ? refunded.gt(0) && refunded.lt(amount)
      : refunded.eq(0);
    if (!statusOk) add("refund_status", `${p.status} with refunds ${refunded.toFixed(2)} of ${amount.toFixed(2)}`, p.id);
    if (p.status === "SUCCESS" || p.status === "PARTIAL") {
      collected = collected.plus(amount);
      held = held.plus(amount.minus(refunded));
    }
    if (p.status === "SUCCESS" || p.status === "PARTIAL" || p.status === "REFUNDED") received = received.plus(amount);
  }
  if (collected.gt(total)) add("overpaid", `collected ${collected.toFixed(2)} > total ${total.toFixed(2)}`);
  const manual = o.source === "MANUAL";
  if (o.status === "PAID" && !manual && total.gt(0) && received.lt(total)) add("paid_not_covered", `PAID with ${received.toFixed(2)} received of ${total.toFixed(2)}`);
  if (o.status === "REFUNDED" && held.gt(0)) add("refunded_not_empty", `REFUNDED while payments hold ${held.toFixed(2)}`);
  if (o.status === "CANCELLED" && held.gt(0)) add("closed_holding", `CANCELLED while payments hold ${held.toFixed(2)}`);
  if (invoices > 1) add("invoice_duplicate", `${invoices} tax invoices`);
  const invoicedHere = !manual && !EXTERNALLY_INVOICED.has(o.source);
  if ((o.status === "PAID" || o.status === "REFUNDED") && invoicedHere && total.gt(0) && invoices === 0) add("invoice_missing", "no tax invoice");
  return v;
}
