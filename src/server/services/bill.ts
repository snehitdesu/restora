/**
 * Bill / receipt for an order — a deterministic rendering of the server's
 * order, never stored separately, so a reprint is always identical to the
 * first print and there is nothing to "generate twice".
 *
 * This is a restaurant bill / payment receipt. Once the order is paid it also
 * carries its invoice (services/invoicing.ts): sequential number, seller /
 * buyer GSTIN, CGST/SGST/IGST per rate, HSN/SAC, credit notes. That is
 * GST-READY data; the document is still not presented as a certified GST tax
 * invoice (no e-invoice IRN / digital signature — docs/phase4-finance.md).
 *
 * All amounts come from the persisted, server-calculated order (orders.ts
 * calculateOrderTotals) and its payments/refunds; nothing is taken from a client.
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, NotFoundError, ValidationError, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { D, money, type Decimalish } from "@/domain/money";
import { calculateOrderTotals, totalsItemOf } from "@/server/services/orders";
import { fulfilmentStage, type FulfilmentStage } from "@/domain/orderProgress";
import { getOrderInvoices } from "@/server/services/invoicing";

export type BillPaymentStatus = "UNPAID" | "PARTIALLY_PAID" | "PAID" | "PARTIALLY_REFUNDED" | "REFUNDED" | "CANCELLED";

export type Bill = {
  kind: "BILL" | "RECEIPT";
  billNo: string;
  orderId: string;
  /** The customer token as issued (domain/token.ts), or null before the order is confirmed / for older orders. */
  token?: string | null;
  /** fssaiNo / upiVpa: the outlet's FSSAI licence and UPI id (Owner 2026-11-22), printed when set. */
  restaurant: { name: string; outletName: string; address: string | null; phone: string | null; timezone: string; currency: string; fssaiNo?: string | null; upiVpa?: string | null; training?: boolean };
  /** Who entered the order (first name), for the "Server:" line of a staff print; absent on the guest's own bill. */
  server?: string | null;
  table: string | null;
  channel: string;
  source: string;
  covers: number;
  orderStatus: string;
  fulfilment: FulfilmentStage;
  createdAt: string;
  paidAt: string | null;
  /** The dishes. */
  lines: Array<{ name: string; qty: string; unitPrice: string; modifiers: Array<{ name: string; priceDelta: string }>; discount: string; taxPct: string; lineTotal: string; notes: string | null }>;
  /** The dishes' value (Σ line amounts), before the order discount. */
  subtotal: string;
  discount: string;
  /** Service / packaging / delivery charges (services/orderCharges.ts), after the discount and before tax. */
  charges?: Array<{ kind: string; name: string; amount: string; taxPct: string }>;
  taxes: Array<{ ratePct: string; taxable: string; amount: string }>;
  tax: string;
  total: string;
  /** `share`: "Share 2 of 4" for an equal-share payment (split bill). */
  payments: Array<{ method: string; status: string; amount: string; at: string; share?: string | null; /** Provider / UPI transaction reference. */ ref?: string | null }>;
  refunds: Array<{ amount: string; at: string }>;
  paid: string;
  refunded: string;
  balanceDue: string;
  paymentStatus: BillPaymentStatus;
  /** The order's invoice once issued (paid orders), with its GST breakdown. */
  invoice: BillInvoice | null;
  creditNotes: Array<{ number: string; issuedAt: string; total: string; reason: string | null }>;
};

export type BillInvoice = {
  number: string;
  issuedAt: string;
  supplyType: string;
  sellerGstin: string | null;
  buyerGstin: string | null;
  buyerName: string | null;
  buyerAddress?: string | null;
  placeOfSupply: string | null;
  lines: Array<{ ratePct: string; hsnSac: string | null; taxable: string; cgst: string; sgst: string; igst: string }>;
};

/** TaxInvoice rows as loaded with their lines (services/invoicing.ts). */
type InvoiceRow = { kind: string; number: string; issuedAt: Date; supplyType: string; sellerName?: string; sellerAddress?: string | null; sellerGstin: string | null; buyerGstin: string | null; buyerName: string | null; buyerAddress?: string | null; placeOfSupply: string | null; total: Decimalish; reason: string | null; lines: Array<{ ratePct: Decimalish; hsnSac: string | null; taxableValue: Decimalish; cgst: Decimalish; sgst: Decimalish; igst: Decimalish }> };

/** The relations buildBill needs (getOrder-shaped). */
export type BillOrder = {
  id: string;
  invoiceNo: string | null;
  token?: string | null;
  status: string;
  channel: string;
  source: string;
  covers: number;
  createdAt: Date;
  paidAt: Date | null;
  subtotal: Decimalish;
  discount: Decimalish;
  tax: Decimalish;
  total: Decimalish;
  table: { code: string } | null;
  items: Array<{ name: string; qty: Decimalish; unitPrice: Decimalish; discount: Decimalish; taxPct: Decimalish; lineTotal: Decimalish; notes: string | null; kind?: string | null; chargeKind?: string | null; modifiers: Array<{ name: string; priceDelta: Decimalish }> }>;
  payments: Array<{ method: string; status: string; amount: Decimalish; createdAt: Date; verifiedAt: Date | null; shareIndex?: number | null; shareCount?: number | null; tendered?: Decimalish | null; providerRef?: string | null; refunds: Array<{ amount: Decimalish; createdAt: Date }> }>;
  kots: Array<{ status: string }>;
};

export type BillVenue = { organization: { name: string; legalName: string | null }; outlet: { name: string; address: string | null; phone: string | null; timezone: string; currency: string; fssaiNo?: string | null; upiVpa?: string | null; isTraining?: boolean } };

const m2 = (v: Decimalish) => money(v).toFixed(2);

/** "Share 2 of 4" for an equal-share payment, null for any other. */
export const shareLabel = (p: { shareIndex?: number | null; shareCount?: number | null }) => (p.shareIndex && p.shareCount ? `Share ${p.shareIndex} of ${p.shareCount}` : null);

/** Short human reference for an order (also used by the POS and KDS). */
export const orderRef = (id: string) => id.slice(-6).toUpperCase();

/**
 * Tax per rate, taxable value after the order discount (orders.calculateOrderTotals
 * — the same breakdown the invoice freezes). Orders priced under an earlier rule
 * keep their persisted tax: any rounding residue goes on the largest rate so the
 * breakdown always sums to the order's tax.
 */
function taxBreakdown(order: BillOrder) {
  const totals = calculateOrderTotals(order.items.map(totalsItemOf), order.discount);
  const rows = totals.byRate.filter((r) => !r.ratePct.isZero()).map((r) => ({ rate: r.ratePct, taxable: r.taxable, amount: r.tax }));
  const residue = money(order.tax).minus(rows.reduce((a, r) => a.plus(r.amount), D(0)));
  if (!residue.isZero() && rows.length) {
    const largest = rows.reduce((a, r) => (r.amount.gt(a.amount) ? r : a));
    largest.amount = largest.amount.plus(residue);
  }
  return rows.map((r) => ({ ratePct: r.rate.toString(), taxable: r.taxable.toFixed(2), amount: r.amount.toFixed(2) }));
}

export function buildBill(order: BillOrder, venue: BillVenue, invoices: InvoiceRow[] = []): Bill {
  const inv = invoices.find((i) => i.kind === "INVOICE") ?? null;
  // Collected money: SUCCESS + PARTIAL (partially refunded) at full amount —
  // the payment service's outstanding-balance rule; refunds are listed apart.
  const held = order.payments.filter((p) => p.status === "SUCCESS" || p.status === "PARTIAL");
  const settled = order.payments.filter((p) => p.status === "SUCCESS" || p.status === "PARTIAL" || p.status === "REFUNDED");
  const paid = settled.reduce((a, p) => a.plus(D(p.amount)), D(0));
  const refunds = settled.flatMap((p) => p.refunds);
  const refunded = refunds.reduce((a, r) => a.plus(D(r.amount)), D(0));
  const closed = ["CANCELLED", "REFUNDED"].includes(order.status);
  const balance = closed ? D(0) : D(order.total).minus(held.reduce((a, p) => a.plus(D(p.amount)), D(0)));

  let paymentStatus: BillPaymentStatus;
  if (order.status === "CANCELLED") paymentStatus = "CANCELLED";
  else if (order.status === "REFUNDED") paymentStatus = "REFUNDED";
  else if (order.status === "PAID") paymentStatus = refunded.gt(0) ? "PARTIALLY_REFUNDED" : "PAID";
  else paymentStatus = paid.gt(0) ? "PARTIALLY_PAID" : "UNPAID";

  return {
    kind: order.status === "PAID" || order.status === "REFUNDED" ? "RECEIPT" : "BILL",
    billNo: inv?.number ?? order.invoiceNo ?? orderRef(order.id),
    orderId: order.id,
    token: order.token ?? null,
    // An issued invoice is reproduced as issued: its seller name and address are the invoice's own snapshot
    // (invoicing.ts), so a reprint after the restaurant changes its legal name or address still matches the GSTIN
    // and the tax document that was handed over. Before an invoice exists the bill shows the current details.
    restaurant: {
      name: inv?.sellerName ?? (venue.organization.legalName || venue.organization.name),
      outletName: venue.outlet.name,
      address: inv && inv.sellerName !== undefined ? (inv.sellerAddress ?? null) : venue.outlet.address,
      phone: venue.outlet.phone,
      timezone: venue.outlet.timezone,
      currency: venue.outlet.currency,
      fssaiNo: venue.outlet.fssaiNo ?? null,
      upiVpa: venue.outlet.upiVpa ?? null,
      ...(venue.outlet.isTraining ? { training: true } : {}),
    },
    table: order.table?.code ?? null,
    channel: order.channel,
    source: order.source,
    covers: order.covers,
    orderStatus: order.status,
    fulfilment: fulfilmentStage(order),
    createdAt: order.createdAt.toISOString(),
    paidAt: order.paidAt?.toISOString() ?? null,
    lines: order.items.filter((it) => it.kind !== "CHARGE").map((it) => ({
      name: it.name,
      qty: D(it.qty).toString(),
      unitPrice: m2(it.unitPrice),
      modifiers: it.modifiers.map((m) => ({ name: m.name, priceDelta: m2(m.priceDelta) })),
      discount: m2(it.discount),
      taxPct: D(it.taxPct).toString(),
      lineTotal: m2(it.lineTotal),
      notes: it.notes,
    })),
    // The dishes' value: the order's subtotal also holds the charges, shown apart below the discount.
    subtotal: m2(order.items.filter((it) => it.kind === "CHARGE").reduce((a, it) => a.minus(D(it.lineTotal)), D(order.subtotal))),
    discount: m2(order.discount),
    charges: order.items.filter((it) => it.kind === "CHARGE").map((it) => ({ kind: it.chargeKind ?? "", name: it.name, amount: m2(it.lineTotal), taxPct: D(it.taxPct).toString() })),
    taxes: taxBreakdown(order),
    tax: m2(order.tax),
    total: m2(order.total),
    payments: settled.map((p) => ({ method: p.method, status: p.status, amount: m2(p.amount), at: (p.verifiedAt ?? p.createdAt).toISOString(), share: shareLabel(p), ref: p.providerRef ?? null })),
    refunds: refunds.map((r) => ({ amount: m2(r.amount), at: r.createdAt.toISOString() })).sort((a, b) => a.at.localeCompare(b.at)),
    paid: m2(paid),
    refunded: m2(refunded),
    balanceDue: m2(balance.lt(0) ? 0 : balance),
    paymentStatus,
    invoice: inv && {
      number: inv.number,
      issuedAt: inv.issuedAt.toISOString(),
      supplyType: inv.supplyType,
      sellerGstin: inv.sellerGstin,
      buyerGstin: inv.buyerGstin,
      buyerName: inv.buyerName,
      buyerAddress: inv.buyerAddress ?? null,
      placeOfSupply: inv.placeOfSupply,
      lines: inv.lines.map((l) => ({ ratePct: D(l.ratePct).toString(), hsnSac: l.hsnSac, taxable: m2(l.taxableValue), cgst: m2(l.cgst), sgst: m2(l.sgst), igst: m2(l.igst) })),
    },
    creditNotes: invoices.filter((i) => i.kind === "CREDIT_NOTE").map((c) => ({ number: c.number, issuedAt: c.issuedAt.toISOString(), total: m2(c.total), reason: c.reason })),
  };
}

export const billOrderInclude = {
  table: { select: { code: true } },
  items: { include: { modifiers: true }, orderBy: { createdAt: "asc" } },
  payments: { include: { refunds: true }, orderBy: { createdAt: "asc" } },
  kots: { select: { status: true } },
} as const;

export async function loadBillVenue(db: PrismaClient, organizationId: string, outletId: string): Promise<BillVenue> {
  const [organization, outlet] = await Promise.all([
    db.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { name: true, legalName: true } }),
    db.outlet.findUniqueOrThrow({ where: { id: outletId }, select: { name: true, address: true, phone: true, timezone: true, currency: true, fssaiNo: true, upiVpa: true, isTraining: true } }),
  ]);
  return { organization, outlet };
}

/** Staff view of an order's bill (view / print / reprint). Same rules as getOrder. */
export async function getOrderBill(db: PrismaClient, ctx: AccessContext, orderId: string): Promise<Bill> {
  const order = await db.order.findUnique({ where: { id: orderId }, include: billOrderInclude });
  if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
  assertOutletAccess(ctx, order.outletId);
  assertCan(ctx, "order.view", order.outletId);
  const bill = buildBill(order, await loadBillVenue(db, order.organizationId, order.outletId), await getOrderInvoices(db, order.id));
  // "Server: Rahul" on staff prints (Owner sample, 2026-11-22): whoever entered the order, first name, same organization.
  const server = order.createdById ? (await db.user.findFirst({ where: { id: order.createdById, organizationId: ctx.organizationId }, select: { name: true } }))?.name : null;
  // Attached only when known, so a guest's own order reads the same to staff as to the guest.
  return server ? { ...bill, server: server.trim().split(/\s+/)[0].slice(0, 16) } : bill;
}

/**
 * Acknowledgment of ONE payment towards a bill (a share or a part payment): what was received, how, and what is still
 * due. It is not the bill, not a receipt for the whole order and never a tax invoice: it carries no invoice number of
 * its own and says so on paper. The order's own bill / receipt (buildBill) stays the only document with the invoice,
 * issued once when the order is paid in full (invoicing.ts). Rendered from the stored payment and order, like the bill:
 * a reprint shows the same payment (the balance line is the order's balance at the time of printing).
 */
export type PaymentAck = {
  kind: "PAYMENT_ACK";
  orderId: string;
  orderRef: string;
  token?: string | null;
  restaurant: Bill["restaurant"];
  table: string | null;
  channel: string;
  payment: { method: string; status: string; amount: string; tendered: string | null; change: string | null; share: string | null; at: string };
  billTotal: string;
  paid: string;
  refunded: string;
  balanceDue: string;
  /** The whole bill is paid (by this payment or a later one): its receipt carries the invoice. */
  settled: boolean;
  invoiceNumber: string | null;
  orderStatus: string;
};

export async function getPaymentAck(db: PrismaClient, ctx: AccessContext, paymentId: string): Promise<PaymentAck> {
  const payment = await db.payment.findUnique({ where: { id: paymentId } });
  if (!payment || payment.organizationId !== ctx.organizationId) throw new NotFoundError("Payment not found");
  const bill = await getOrderBill(db, ctx, payment.orderId); // org / outlet / order.view checks
  if (!["SUCCESS", "PARTIAL", "REFUNDED"].includes(payment.status)) throw new ValidationError(payment.status === "PENDING" ? "This payment is not confirmed yet" : "This payment was not received");
  const tendered = payment.tendered === null ? null : money(payment.tendered);
  return {
    kind: "PAYMENT_ACK",
    orderId: bill.orderId,
    orderRef: orderRef(bill.orderId),
    token: bill.token,
    restaurant: bill.restaurant,
    table: bill.table,
    channel: bill.channel,
    payment: {
      method: payment.method,
      status: payment.status,
      amount: m2(payment.amount),
      tendered: tendered && tendered.toFixed(2),
      change: tendered && tendered.gt(D(payment.amount)) ? m2(tendered.minus(D(payment.amount))) : null,
      share: shareLabel(payment),
      at: (payment.verifiedAt ?? payment.createdAt).toISOString(),
    },
    billTotal: bill.total,
    paid: bill.paid,
    refunded: bill.refunded,
    balanceDue: bill.balanceDue,
    settled: bill.orderStatus === "PAID" || bill.orderStatus === "REFUNDED",
    invoiceNumber: bill.invoice?.number ?? null,
    orderStatus: bill.orderStatus,
  };
}
