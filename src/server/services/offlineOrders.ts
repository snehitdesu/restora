/**
 * rc.10 offline billing, slice 2 (docs/rc10-offline-billing-plan.md §3.4): the cloud receives ONE bill that a counter
 * made while the internet was down, and stores it exactly as billed.
 *
 * Rules:
 *  - Exactly once. The operation id (UUID, made on the counter) is recorded in SyncOpReceipt in the same transaction
 *    as the order; sending it again answers ALREADY and changes nothing. The order also carries externalRef
 *    `offline:<counter order id>` (unique per outlet and source), a second guard.
 *  - As billed. The guest has the paper bill, so the cloud never re-prices it. It checks the bill adds up (same totals
 *    code as every bill; a bill that does not add up is refused, not corrected), and writes an Owner review item when a
 *    line differs from today's menu (price, tax rate, item gone).
 *  - Invoice numbers. A paid bill carries the counter's invoice number (CT1/2627/00001). It is accepted only if the
 *    series is this counter's and the number is exactly the next of that series in its financial year; a gap or a
 *    repeat is refused (CONFLICT) and nothing is renumbered.
 *  - Money. A paid bill's cash / UPI payments add up to its total exactly. Offline UPI is the cashier's confirmation of
 *    a payment to the shop's QR (no gateway), recorded like the counter's UPI today.
 *  - Times. The order, payments, invoice and stock movements keep the times of the sale, not of the sync.
 *  - Who. The person signed in on the counter is the actor of the order and the audit rows. A bill made by someone who
 *    has since lost POS access is still accepted (the money was taken) and flagged for the Owner.
 *  - A bill whose business day is already closed is accepted and flagged HIGH: the Owner reopens that day to review.
 *  - A revoked counter's bills made BEFORE it was revoked are accepted; anything made after is refused.
 */
import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { type AccessContext, ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import { buildAccessContext, systemContext } from "@/server/auth/context";
import { can } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { runInTx } from "@/server/services/_workflow";
import { calculateOrderTotals, totalsItemOf } from "@/server/services/orders";
import { issueInvoiceTx } from "@/server/services/invoicing";
import { consumeInventoryForOrder } from "@/server/services/orderConsumption";
import { afterOrderPaidTx } from "@/server/services/growthHooks";
import { raiseAnomaly } from "@/server/services/anomaly";
import { latestDayClose } from "@/server/services/dayLock";
import { hashStationToken } from "@/server/services/printStations";
import { fiscalYearOf, formatInvoiceNumber } from "@/domain/gst";
import { DISCOUNT_REASON_CODES } from "@/domain/discountReasons";
import { D, money, num } from "@/domain/money";

/** A rupee amount with at most 2 decimals (paise). */
const rupees = z.number().finite().nonnegative().max(10_000_000).refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "At most 2 decimals");
const isoTime = z.string().datetime({ offset: true });

const lineSchema = z.object({
  kind: z.enum(["ITEM", "CHARGE"]).default("ITEM"),
  menuItemId: z.string().min(1).max(64).nullable(),
  variantId: z.string().min(1).max(64).nullable().optional(),
  chargeKind: z.string().min(1).max(32).nullable().optional(),
  name: z.string().trim().min(1).max(200),
  qty: z.number().positive().max(10_000),
  unitPrice: rupees,
  discount: rupees.default(0),
  taxPct: z.number().min(0).max(100),
  hsnSac: z.string().max(16).nullable().optional(),
  notes: z.string().max(500).nullable().optional(),
  modifiers: z.array(z.object({ name: z.string().trim().min(1).max(200), optionId: z.string().max(64).nullable().optional(), priceDelta: z.number().finite().min(-100_000).max(100_000) }).strict()).max(30).default([]),
}).strict();

const paymentSchema = z.object({ method: z.enum(["CASH", "UPI", "CARD"]), amount: rupees.refine((v) => v > 0, "A payment is more than zero"), at: isoTime, tendered: rupees.optional() }).strict();

export const offlineOrderSchema = z.object({
  /** The operation id: one per bill, made on the counter; the exactly-once key. */
  opId: z.string().uuid(),
  /** The counter's own id for the order (externalRef `offline:<orderId>`): its engine's order id. */
  orderId: z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/, "Invalid order id"),
  channel: z.enum(["DINE_IN", "TAKEAWAY"]),
  status: z.enum(["PAID", "CANCELLED"]),
  createdAt: isoTime,
  billedAt: isoTime.optional(),
  paidAt: isoTime.optional(),
  cancelledAt: isoTime.optional(),
  cancelReason: z.string().trim().min(3).max(500).optional(),
  covers: z.number().int().positive().max(500).default(1),
  notes: z.string().max(500).optional(),
  /** The order token as printed on the counter (e.g. "T1-17"). */
  token: z.string().trim().min(1).max(16).optional(),
  /** The kitchen ticket numbers the counter printed (e.g. "T1-0004"), kept for the audit trail. */
  kotNumbers: z.array(z.string().trim().min(1).max(16)).max(50).default([]),
  actor: z.object({ userId: z.string().min(1).max(64), name: z.string().trim().min(1).max(120) }).strict(),
  items: z.array(lineSchema).min(1).max(300),
  discount: z.object({ amount: rupees, reason: z.enum(DISCOUNT_REASON_CODES), note: z.string().trim().max(300).optional() }).strict().optional(),
  totals: z.object({ subtotal: rupees, tax: rupees, total: rupees }).strict(),
  payments: z.array(paymentSchema).max(10).default([]),
  invoiceNumber: z.string().trim().min(1).max(16).optional(),
}).strict();
export type OfflineOrderInput = z.input<typeof offlineOrderSchema>;

export type OfflineOutcome = "APPLIED" | "ALREADY";
export type OfflineResult = { outcome: OfflineOutcome; orderId: string; invoiceNumber: string | null; reviewItems: number };

/** The counter presenting the station token, revoked or not (a revoked counter's earlier bills are still taken). */
export type CounterScope = { stationId: string; organizationId: string; outletId: string; name: string; series: string | null; revokedAt: Date | null };

export async function authenticateCounter(token: string, db: PrismaClient = prisma): Promise<CounterScope | null> {
  if (token.length !== 64 || !/^[0-9a-f]+$/.test(token)) return null;
  // tenant-scope: the token hash is the credential; it identifies exactly one station, which carries its organization.
  const s = await db.printStation.findFirst({ where: { tokenHash: hashStationToken(token) }, select: { id: true, organizationId: true, outletId: true, name: true, offlineSeries: true, revokedAt: true } });
  return s ? { stationId: s.id, organizationId: s.organizationId, outletId: s.outletId, name: s.name, series: s.offlineSeries, revokedAt: s.revokedAt } : null;
}

const ACTION = "OFFLINE_ORDER";
const sequenceKind = (series: string) => `INVOICE:${series}`;

/** "CT1/2627/00012" → { series, fiscalYear "2026-27", seq 12 }, or null. */
export function parseCounterInvoice(number: string): { series: string; fiscalYear: string; seq: number } | null {
  const m = /^([A-Z0-9]{1,4})\/(\d{2})(\d{2})\/(\d{5,})$/.exec(number);
  if (!m) return null;
  const start = 2000 + Number(m[2]);
  if ((start + 1) % 100 !== Number(m[3])) return null;
  return { series: m[1], fiscalYear: `${start}-${m[3]}`, seq: Number(m[4]) };
}

/** Receive one offline bill from a counter. Exactly once; see the rules at the top of this file. */
export async function receiveOfflineOrder(counter: CounterScope, input: unknown, db: PrismaClient = prisma): Promise<OfflineResult> {
  const d = offlineOrderSchema.parse(input);
  const createdAt = new Date(d.createdAt);
  if (counter.revokedAt && createdAt >= counter.revokedAt) throw new ConflictError(`Counter "${counter.name}" was revoked; bills made after that are not accepted`);
  if (createdAt.getTime() > Date.now() + 5 * 60_000) throw new ValidationError("The bill's time is in the future; check the counter's clock");
  checkShape(d);

  try {
    return await receiveTx(counter, d, db);
  } catch (e) {
    // The same bill sent twice at once: the loser hits a unique key; running again finds the winner's receipt.
    if ((e as { code?: string })?.code === "P2002") return receiveTx(counter, d, db);
    throw e;
  }
}

/** Checks that need no database: the bill is internally consistent. */
function checkShape(d: z.infer<typeof offlineOrderSchema>) {
  const items = d.items.map((l) => totalsItemOf({ qty: l.qty, unitPrice: l.unitPrice, discount: l.discount, taxPct: l.taxPct, kind: l.kind, modifiers: l.modifiers }));
  const t = calculateOrderTotals(items, d.discount?.amount ?? 0);
  const same = (a: unknown, b: number) => money(D(a as number)).eq(money(D(b)));
  if (!same(t.subtotal, d.totals.subtotal) || !same(t.tax, d.totals.tax) || !same(t.total, d.totals.total)) {
    throw new ValidationError(`The bill does not add up: the lines give ${num(t.total)}, the bill says ${d.totals.total}. It was not saved.`);
  }
  for (const l of d.items) {
    if (l.kind === "ITEM" && !l.menuItemId) throw new ValidationError(`${l.name}: a dish needs its menu item`);
    if (l.kind === "CHARGE" && !l.chargeKind) throw new ValidationError(`${l.name}: a charge line needs its kind`);
  }
  if (d.status === "PAID") {
    if (!d.paidAt) throw new ValidationError("A paid bill needs its payment time");
    if (!d.invoiceNumber) throw new ValidationError("A paid bill needs the invoice number printed on it");
    const paid = d.payments.reduce((a, p) => a.plus(D(p.amount)), D(0));
    if (!money(paid).eq(money(D(d.totals.total)))) throw new ValidationError(`The payments (${num(paid)}) do not equal the bill (${d.totals.total})`);
  } else {
    if (d.payments.length) throw new ValidationError("A cancelled offline bill has no payments (refunds are online only)");
    if (d.invoiceNumber) throw new ValidationError("A cancelled offline bill has no invoice number");
    if (!d.cancelReason) throw new ValidationError("Say why the bill was cancelled");
  }
}

async function receiveTx(counter: CounterScope, d: z.infer<typeof offlineOrderSchema>, db: PrismaClient): Promise<OfflineResult> {
  return runInTx(db, async (tx) => {
    const org = counter.organizationId;
    const prior = await tx.syncOpReceipt.findUnique({ where: { organizationId_opId: { organizationId: org, opId: d.opId } } });
    if (prior) {
      if (prior.action !== ACTION) throw new ConflictError("This operation id was used for something else");
      const o = await tx.order.findFirst({ where: { id: prior.orderId, organizationId: org }, select: { id: true, invoiceNo: true } });
      return { outcome: "ALREADY", orderId: prior.orderId, invoiceNumber: o?.invoiceNo ?? null, reviewItems: 0 };
    }
    const externalRef = `offline:${d.orderId}`;
    const dup = await tx.order.findFirst({ where: { organizationId: org, outletId: counter.outletId, source: "POS", externalRef }, select: { id: true } });
    if (dup) throw new ConflictError("This counter order was already received under another operation id");

    const outlet = await tx.outlet.findFirst({ where: { id: counter.outletId, organizationId: org }, select: { id: true, timezone: true } });
    if (!outlet) throw new NotFoundError("Outlet not found");
    const createdAt = new Date(d.createdAt);
    const paidAt = d.paidAt ? new Date(d.paidAt) : null;
    const review: string[] = [];
    // The bill's time comes from the counter: one that arrives after its counter was revoked is taken (the money was
    // probably taken) but always reviewed (docs/rc10-offline-billing-plan.md §3.6).
    if (counter.revokedAt) review.push(`counter ${counter.name} was revoked at ${counter.revokedAt.toISOString()} before this bill arrived; check its time`);

    // Who: the signed-in person, if they still may sell here; otherwise the bill is kept and flagged.
    const sys = systemContext(org, [outlet.id]);
    let actorCtx: AccessContext = { ...sys, userId: d.actor.userId };
    const user = await tx.user.findFirst({ where: { id: d.actor.userId, organizationId: org }, select: { id: true } });
    if (!user) throw new ValidationError("The person on the bill is not part of this restaurant");
    try {
      const c = await buildAccessContext(tx as unknown as PrismaClient, d.actor.userId);
      if (c.organizationId === org && can(c, "order.create", outlet.id) && can(c, "payment.take", outlet.id)) actorCtx = c;
      else review.push(`${d.actor.name} no longer has POS access at this outlet`);
    } catch {
      review.push(`${d.actor.name} no longer has POS access at this outlet`);
    }

    // Invoice: exactly the next number of this counter's series.
    let counterInvoice: { series: string; fiscalYear: string; seq: number; at: Date } | undefined;
    if (d.status === "PAID") {
      const inv = parseCounterInvoice(d.invoiceNumber!);
      if (!inv) throw new ValidationError(`Invoice number ${d.invoiceNumber} is not in the form CT1/2627/00001`);
      if (!counter.series || inv.series !== counter.series) throw new ConflictError(`Invoice ${d.invoiceNumber} is not in this counter's series${counter.series ? ` (${counter.series})` : ""}`);
      const expectedFy = fiscalYearOf(isoDay(paidAt!, outlet.timezone));
      if (inv.fiscalYear !== expectedFy) throw new ConflictError(`Invoice ${d.invoiceNumber} is for ${inv.fiscalYear}, but the bill was paid in ${expectedFy}`);
      const kind = sequenceKind(inv.series);
      const seq = await tx.invoiceSequence.findFirst({ where: { organizationId: org, outletId: outlet.id, fiscalYear: inv.fiscalYear, kind } });
      const next = (seq?.lastNumber ?? 0) + 1;
      if (inv.seq !== next) {
        throw new ConflictError(`Invoice ${d.invoiceNumber} is out of order: the next number of ${inv.series} is ${formatInvoiceNumber(inv.series, inv.fiscalYear, next)}`);
      }
      if (seq) await tx.invoiceSequence.updateMany({ where: { id: seq.id, organizationId: org }, data: { lastNumber: next } });
      else await tx.invoiceSequence.create({ data: { organizationId: org, outletId: outlet.id, fiscalYear: inv.fiscalYear, kind, lastNumber: next } });
      counterInvoice = { ...inv, at: paidAt! };
    }

    // Differences from today's menu: kept as billed, listed for the Owner.
    const menuIds = [...new Set(d.items.filter((l) => l.kind === "ITEM").map((l) => l.menuItemId!))];
    const menu = await tx.menuItem.findMany({
      where: { organizationId: org, id: { in: menuIds } },
      select: { id: true, name: true, price: true, taxPct: true, station: true, outletOverrides: { where: { outletId: outlet.id }, select: { price: true, active: true } } },
    });
    const byId = new Map(menu.map((m) => [m.id, m]));
    for (const l of d.items.filter((x) => x.kind === "ITEM")) {
      const m = byId.get(l.menuItemId!);
      if (!m) { review.push(`${l.name}: no longer on the menu`); continue; }
      const price = D(m.outletOverrides[0]?.price ?? m.price);
      if (!money(price).eq(money(D(l.unitPrice)))) review.push(`${l.name}: billed at ₹${l.unitPrice}, menu price now ₹${num(price)}`);
      if (!D(m.taxPct).eq(D(l.taxPct))) review.push(`${l.name}: billed with ${l.taxPct}% tax, menu now ${num(D(m.taxPct))}%`);
    }

    const order = await tx.order.create({
      data: {
        organizationId: org, outletId: outlet.id, channel: d.channel, source: "POS", externalRef,
        status: d.status, subtotal: money(D(d.totals.subtotal)), discount: money(D(d.discount?.amount ?? 0)), tax: money(D(d.totals.tax)), total: money(D(d.totals.total)),
        covers: d.covers, notes: [`Billed offline at counter ${counter.name}`, d.notes].filter(Boolean).join(" · "),
        token: d.token ?? null, tokenDate: d.token ? isoDay(createdAt, outlet.timezone) : null,
        createdById: d.actor.userId, createdAt, billedAt: d.billedAt ? new Date(d.billedAt) : paidAt, paidAt,
        stockConsumed: false,
        items: {
          create: d.items.map((l) => {
            const m = l.menuItemId ? byId.get(l.menuItemId) : undefined;
            const perUnit = D(l.unitPrice).plus(l.modifiers.reduce((a, x) => a.plus(D(x.priceDelta)), D(0)));
            return {
              organizationId: org, outletId: outlet.id, kind: l.kind, chargeKind: l.chargeKind ?? null,
              menuItemId: m ? m.id : null, variantId: m ? l.variantId ?? null : null, name: l.name,
              qty: D(l.qty), unitPrice: money(D(l.unitPrice)), discount: money(D(l.discount)), taxPct: D(l.taxPct), hsnSac: l.hsnSac ?? null,
              lineTotal: money(perUnit.times(D(l.qty)).minus(D(l.discount))), notes: l.notes ?? null, ...(m?.station ? { station: m.station } : {}), createdAt,
              modifiers: { create: l.modifiers.map((x) => ({ name: x.name, optionId: x.optionId ?? null, priceDelta: D(x.priceDelta) })) },
            };
          }),
        },
      },
    });

    for (const p of d.payments) {
      await tx.payment.create({
        data: { organizationId: org, outletId: outlet.id, orderId: order.id, method: p.method, status: "SUCCESS", amount: money(D(p.amount)), tendered: p.tendered !== undefined ? money(D(p.tendered)) : null, actorId: d.actor.userId, verifiedAt: new Date(p.at), createdAt: new Date(p.at) },
      });
    }
    if (d.discount && d.discount.amount > 0) {
      // The discount report reads these audit rows (services/discountReport.ts): reason, who, how much.
      await writeAudit(tx, actorCtx, { action: "UPDATE", entityType: "Order", entityId: order.id, outletId: outlet.id, before: { discount: 0 }, after: { discount: d.discount.amount, reason: d.discount.reason, note: d.discount.note ?? null, offline: true } });
    }

    let invoiceNumber: string | null = null;
    if (d.status === "PAID") {
      const invoice = await issueInvoiceTx(tx, actorCtx, order.id, { counter: counterInvoice });
      invoiceNumber = invoice?.number ?? null;
      await consumeInventoryForOrder(tx, actorCtx, order.id, { at: paidAt! });
      await afterOrderPaidTx(tx, actorCtx, order.id);
    }

    const day = await latestDayClose(tx, sys, outlet.id, createdAt);
    if (day.close?.status === "CLOSED") review.push(`business day ${day.day.date} was already closed when this bill arrived: reopen it to review`);

    await writeAudit(tx, actorCtx, {
      action: "CREATE", entityType: "Order", entityId: order.id, outletId: outlet.id,
      after: { source: "POS", offline: true, counter: counter.name, status: d.status, total: d.totals.total, invoiceNumber, token: d.token ?? null, kotNumbers: d.kotNumbers, cancelReason: d.cancelReason ?? null, actorName: d.actor.name },
    });
    if (review.length) {
      const high = review.some((r) => r.includes("already closed") || r.includes("was revoked"));
      await raiseAnomaly(tx, sys, {
        type: "OFFLINE_BILL_REVIEW", severity: high ? "HIGH" : "MEDIUM", outletId: outlet.id, entityType: "Order", entityId: order.id,
        message: `Offline bill ${invoiceNumber ?? `(cancelled, ${d.token ?? d.orderId.slice(0, 8)})`} from counter ${counter.name}, kept as billed: ${review.join("; ")}.`,
      });
    }
    await tx.syncOpReceipt.create({ data: { organizationId: org, outletId: outlet.id, opId: d.opId, action: ACTION, orderId: order.id, outcome: "APPLIED", actorId: d.actor.userId, actorLabel: d.actor.name } });
    await tx.printStation.updateMany({ where: { id: counter.stationId, organizationId: org }, data: { offlineLastSyncAt: new Date() } });
    return { outcome: "APPLIED", orderId: order.id, invoiceNumber, reviewItems: review.length };
  });
}

function isoDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}


// ---------------- counter status (slice 3): what the day close reads ----------------

export const counterStatusSchema = z.object({
  /** Offline bills on the counter not yet accepted by the cloud. */
  pending: z.number().int().min(0).max(100_000),
  /** When the counter lost the connection, if it has offline bills of that outage still to send; null once caught up. */
  offlineSince: isoTime.nullable(),
}).strict();

/** A counter reports in (every minute while online, and right after it catches up). Also counts as "seen". */
export async function reportCounterStatus(counter: CounterScope, input: unknown, db: PrismaClient = prisma) {
  const d = counterStatusSchema.parse(input);
  const since = d.offlineSince ? new Date(d.offlineSince) : null;
  if (since && since.getTime() > Date.now() + 5 * 60_000) throw new ValidationError("offlineSince is in the future; check the counter's clock");
  // tenant-scope: by the counter's own station id, from a token that was just authenticated.
  await db.printStation.updateMany({ where: { id: counter.stationId }, data: { lastSeenAt: new Date(), offlinePending: d.pending, offlineSince: since } });
  return { recorded: true };
}

// ---------------- a refused bill must not stop the series (Owner) ----------------

const skipSchema = z.object({
  number: z.string().trim().min(1).max(16),
  reason: z.string().trim().min(10, "Say why this invoice number is recorded as cancelled (at least 10 characters)").max(500),
}).strict();

/**
 * The counter sends paid bills in invoice order and stops at one the cloud refuses (§3.4), so the next numbers cannot
 * arrive. The Owner records that number as cancelled, with a reason: the series moves on, the gap is documented in the
 * audit log, and the counter can send the rest. Only the exact next number of the counter's series can be recorded.
 */
export async function skipCounterInvoiceNumber(ctx: AccessContext, stationId: string, input: unknown, db: PrismaClient = prisma) {
  const d = skipSchema.parse(input);
  if (!can(ctx, "org.manage")) throw new ConflictError("Only the Owner can record an invoice number as cancelled");
  return runInTx(db, async (tx) => {
    // tenant-scope: by the station's id and the caller's organization together.
    const st = await tx.printStation.findFirst({ where: { id: stationId, organizationId: ctx.organizationId }, select: { id: true, name: true, outletId: true, offlineSeries: true } });
    if (!st) throw new NotFoundError("Print station not found");
    if (!ctx.isOrgWide && !ctx.outletIds.includes(st.outletId)) throw new NotFoundError("Print station not found");
    const inv = parseCounterInvoice(d.number);
    if (!inv || !st.offlineSeries || inv.series !== st.offlineSeries) throw new ValidationError(`${d.number} is not in counter ${st.name}'s series${st.offlineSeries ? ` (${st.offlineSeries})` : ""}`);
    const kind = sequenceKind(inv.series);
    const seq = await tx.invoiceSequence.findFirst({ where: { organizationId: ctx.organizationId, outletId: st.outletId, fiscalYear: inv.fiscalYear, kind } });
    const next = (seq?.lastNumber ?? 0) + 1;
    if (inv.seq !== next) throw new ConflictError(`Only the next number can be recorded as cancelled: ${formatInvoiceNumber(inv.series, inv.fiscalYear, next)}`);
    if (seq) await tx.invoiceSequence.updateMany({ where: { id: seq.id, organizationId: ctx.organizationId }, data: { lastNumber: next } });
    else await tx.invoiceSequence.create({ data: { organizationId: ctx.organizationId, outletId: st.outletId, fiscalYear: inv.fiscalYear, kind, lastNumber: next } });
    await writeAudit(tx, ctx, { action: "VOID", entityType: "CounterInvoiceNumber", entityId: d.number, outletId: st.outletId, after: { number: d.number, counter: st.name, reason: d.reason } });
    return { number: d.number, cancelled: true };
  });
}
