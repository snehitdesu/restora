/**
 * Order / POS domain service (business logic; no UI).
 *
 * Order lifecycle is governed by ORDER_TRANSITIONS. Totals are computed by a
 * pure function so they can be unit-tested independently of the database.
 * Inventory is NOT consumed here — consumption happens once, on payment
 * success or POS settlement, via orderConsumption.consumeInventoryForOrder.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import {
  OrderChannel,
  OrderSource,
  OrderStatus,
  ORDER_TRANSITIONS,
  canTransition,
} from "@/constants/enums";
import { prisma } from "@/server/db/client";
import { lockInTx, runInTx } from "@/server/services/_workflow";
import { upsertCustomerByPhone } from "@/server/services/crm";
import { createHash, randomUUID } from "node:crypto";
import { type AccessContext, assertOutletAccess, ValidationError, NotFoundError, ConflictError, ForbiddenError } from "@/server/db/scope";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { assertCan, can } from "@/server/auth/rbac";
import { consumePinApprovalTx } from "@/server/auth/staffPin";
import { repriceAppliedCoupon } from "@/server/services/couponPricing";
import { writeAudit } from "@/server/audit/log";
import { releaseOrderTokenTx } from "@/server/services/orderToken";
import { discountGuardTx } from "@/server/services/orderDiscountPolicy";
import { discountKind, type DiscountReasonCode } from "@/domain/discountReasons";
import { D, dMul, dDiv, money, moneyAmount } from "@/domain/money";
import { priceMenuSelection } from "@/server/services/menu";
import { createKOTsForOrder } from "@/server/services/kot";
import { withKeyedLock } from "@/server/services/keyedLock";
import { runAfterCommit, isRootClient } from "@/server/services/afterCommit";
import { explodeOrderLine } from "@/server/services/orderConsumption";
import { createWastage, postWastage } from "@/server/services/wastage";
import { assertKitchenReleasableTx, isGuestQrOrder, isHeldForReviewTx } from "@/server/services/kitchenGate";
// Function-level cycle with payment.ts (it imports releaseTableTx): both are used only at call time.
import { settleOrderTx } from "@/server/services/payment";
import { idempotentCreate, requestHashOf as roundHashOf } from "@/server/services/idempotency";
import { createNotificationTx } from "@/server/services/notifications";
import { WALKIN_NOTE_PREFIX } from "@/server/services/reservations";
// Function-level cycle with orderCharges.ts (its setOrderCharge re-prices through recomputeTotals): call time only.
import { syncChargeLinesTx } from "@/server/services/orderCharges";
import { assertMayBillOffline } from "@/server/services/offlineEngine";
import { signalKitchen } from "@/server/services/kitchenEvents";

type Tx = Prisma.TransactionClient;
type Client = PrismaClient | Tx;

// Transactions: shared runInTx (Serializable + bounded retry) from _workflow.ts.

// ------------------------------------------------------------
// Pure totals calculation
// ------------------------------------------------------------

export type TotalsItem = {
  qty: Prisma.Decimal | number | string;
  unitPrice: Prisma.Decimal | number | string;
  discount?: Prisma.Decimal | number | string;
  taxPct: Prisma.Decimal | number | string;
  /** Sum of modifier price deltas for ONE unit (charged per unit, i.e. × qty). */
  modifiersPerUnit?: Prisma.Decimal | number | string;
  /** A service / packaging / delivery charge line (services/orderCharges.ts): it takes no share of the order discount. */
  charge?: boolean;
};

/** An order line as the pricing reads it (every caller maps its rows the same way). */
export const totalsItemOf = (it: { qty: Prisma.Decimal.Value; unitPrice: Prisma.Decimal.Value; discount: Prisma.Decimal.Value; taxPct: Prisma.Decimal.Value; kind?: string | null; modifiers?: Array<{ priceDelta: Prisma.Decimal.Value }> }): TotalsItem => ({
  qty: D(it.qty),
  unitPrice: D(it.unitPrice),
  discount: D(it.discount),
  taxPct: D(it.taxPct),
  modifiersPerUnit: (it.modifiers ?? []).reduce((a, m) => a.plus(D(m.priceDelta)), D(0)),
  charge: it.kind === "CHARGE",
});

/** Taxable value and tax per rate (the order's tax breakdown). */
export type RateTax = { ratePct: Prisma.Decimal; taxable: Prisma.Decimal; tax: Prisma.Decimal };
export type Totals = { subtotal: Prisma.Decimal; tax: Prisma.Decimal; discount: Prisma.Decimal; total: Prisma.Decimal; byRate: RateTax[] };

/**
 * Apportion an order-level discount over line nets: each line gets
 * round₂(discount × net / Σnet); the rounding remainder goes to the largest
 * line (the first one on ties) so the shares sum to the discount exactly.
 * The single implementation shared by pricing, invoices and item analytics.
 */
export function apportionOrderDiscount(nets: Prisma.Decimal[], discount: Prisma.Decimal | number | string): Prisma.Decimal[] {
  const disc = D(discount);
  const subtotal = nets.reduce((a, n) => a.plus(n), D(0));
  const shares = nets.map(() => D(0));
  if (disc.gt(0) && subtotal.gt(0)) {
    let largest = 0;
    nets.forEach((n, i) => { if (n.gt(nets[largest])) largest = i; });
    let given = D(0);
    nets.forEach((n, i) => {
      if (i === largest) return;
      shares[i] = money(disc.times(n).div(subtotal));
      given = given.plus(shares[i]);
    });
    shares[largest] = disc.minus(given);
  }
  return shares;
}

/**
 * Order totals — tax AFTER discount (GST is levied on the discounted value):
 *
 *   line net      = qty × (unitPrice + modifiersPerUnit) − line discount
 *   order discount is apportioned to the dish lines (never a charge line) in proportion to their net,
 *                   each share rounded to the paisa, the rounding remainder on
 *                   the largest line (so the shares add up to the discount exactly)
 *   taxable       = line net − its share of the order discount
 *   tax per rate  = round₂(Σ taxable at that rate × rate %)
 *   tax           = Σ tax per rate          (what an invoice shows per rate)
 *   total         = round₂(Σ net − discount + tax)
 *
 * The same function prices orders, bills and invoices, so they always agree.
 */
export function calculateOrderTotals(items: TotalsItem[], orderDiscount: Prisma.Decimal | number | string = 0): Totals {
  const nets = items.map((it) => {
    const net = dMul(it.qty, D(it.unitPrice).plus(D(it.modifiersPerUnit ?? 0))).minus(D(it.discount ?? 0));
    if (net.lt(0)) throw new ValidationError("Line discount exceeds line value");
    return net;
  });
  const subtotal = nets.reduce((a, n) => a.plus(n), D(0));
  const disc = D(orderDiscount);
  if (disc.lt(0)) throw new ValidationError("Discount cannot be negative");
  // The discount is on the dishes: a service, packaging or delivery charge takes no share of it.
  const dishIdx = items.map((it, i) => (it.charge ? -1 : i)).filter((i) => i >= 0);
  const dishSubtotal = dishIdx.reduce((a, i) => a.plus(nets[i]), D(0));
  if (disc.gt(dishSubtotal)) throw new ValidationError("Order discount exceeds subtotal");

  const dishShares = apportionOrderDiscount(dishIdx.map((i) => nets[i]), disc);
  const shares = nets.map(() => D(0));
  dishIdx.forEach((i, k) => { shares[i] = dishShares[k]; });

  const groups = new Map<string, { ratePct: Prisma.Decimal; taxable: Prisma.Decimal }>();
  items.forEach((it, i) => {
    const taxable = Prisma.Decimal.max(nets[i].minus(shares[i]), D(0));
    const key = D(it.taxPct).toString();
    const g = groups.get(key) ?? { ratePct: D(it.taxPct), taxable: D(0) };
    g.taxable = g.taxable.plus(taxable);
    groups.set(key, g);
  });
  const byRate = [...groups.values()]
    .map((g) => ({ ratePct: g.ratePct, taxable: money(g.taxable), tax: money(dMul(g.taxable, dDiv(g.ratePct, 100))) }))
    .sort((a, b) => a.ratePct.cmp(b.ratePct));
  const tax = byRate.reduce((a, r) => a.plus(r.tax), D(0));
  const total = subtotal.minus(disc).plus(tax);
  return { subtotal: money(subtotal), tax: money(tax), discount: money(disc), total: money(total), byRate };
}

/**
 * Free a table when one of its orders closes (paid / cancelled) — but only if
 * no OTHER order is still running at it (several QR guest orders, or a captain
 * order next to a guest's, can share a table). Marking it AVAILABLE regardless
 * made the table picker and the floor screens offer an occupied table.
 */
export async function releaseTableTx(tx: Tx, tableId: string, closingOrderId: string) {
  // tenant-scope: the table and the closing order were loaded and checked by the caller
  const others = await tx.order.count({ where: { tableId, id: { not: closingOrderId }, status: { notIn: ["PAID", "CANCELLED", "REFUNDED"] } } });
  // tenant-scope: the table and the closing order were loaded and checked by the caller
  if (others === 0) await tx.restaurantTable.update({ where: { id: tableId }, data: { status: "AVAILABLE" } });
}

/** Statuses in which an order's lines, discount and total are frozen. */
const CLOSED_STATUSES = ["PAID", "CANCELLED", "REFUNDED"];

/**
 * Money the order currently holds: SUCCESS + PARTIAL payments less their
 * refunds. (The payment service's outstanding-balance rule counts PARTIAL at
 * full amount; for "may this order be cancelled / repriced" the refunds matter.)
 */
async function heldTx(tx: Tx, orderId: string) {
  // tenant-scope: payments of the order the caller loaded and checked
  const payments = await tx.payment.findMany({ where: { orderId, status: { in: ["SUCCESS", "PARTIAL"] } }, include: { refunds: { select: { amount: true } } } });
  const gross = payments.reduce((a, p) => a.plus(D(p.amount)), D(0));
  const net = payments.reduce((a, p) => a.plus(D(p.amount)).minus(p.refunds.reduce((r, x) => r.plus(D(x.amount)), D(0))), D(0));
  return { gross, net };
}

/** A repricing (discount, quantity) may never take the total below what the guest already paid. */
export async function assertTotalCoversPaymentsTx(tx: Tx, orderId: string, total: Prisma.Decimal) {
  const { gross } = await heldTx(tx, orderId);
  if (D(total).lt(gross)) throw new ValidationError(`The new total ${money(total).toString()} is below the ${money(gross).toString()} already paid; refund first`);
}

/** Recompute and persist an order's totals from its current items. */
export async function recomputeTotals(tx: Tx, orderId: string) {
  let order = await tx.order.findUnique({ where: { id: orderId }, include: { items: { include: { modifiers: true } } } });
  if (!order) throw new NotFoundError("Order not found");
  // An applied coupon follows the dishes: a percentage coupon is worth more after items are added, and one whose
  // minimum is no longer met is released. The manual share of the discount is untouched. Charges are not in its base.
  const dishes = order.items.filter((it) => it.kind !== "CHARGE").map(totalsItemOf);
  let orderDiscount: Prisma.Decimal | number | string = order.discount;
  const dishSubtotal = calculateOrderTotals(dishes, 0).subtotal;
  const repriced = await repriceAppliedCoupon(tx, order, dishSubtotal);
  if (repriced) {
    orderDiscount = repriced.discount;
    // tenant-scope: the order the caller loaded and checked
    if (!D(order.discount).eq(repriced.discount)) await tx.order.update({ where: { id: orderId }, data: { discount: repriced.discount } });
  }
  // Charges follow the dishes while the bill is open (services/orderCharges.ts); a closed bill keeps what it was paid on.
  if (!CLOSED_STATUSES.includes(order.status) && (await syncChargeLinesTx(tx, order, dishSubtotal.minus(D(orderDiscount))))) {
    // tenant-scope: the same order, re-read after its charge lines changed (recomputeTotals runs after the caller's check)
    order = (await tx.order.findUnique({ where: { id: orderId }, include: { items: { include: { modifiers: true } } } }))!;
  }
  const items: TotalsItem[] = order.items.map(totalsItemOf);
  const totals = calculateOrderTotals(items, orderDiscount);
  // keep persisted lineTotal in sync (only lines whose value changed are written:
  // rewriting every line of a long-running order on each round cost a write per
  // line and widened the conflict surface of concurrent rounds)
  for (const it of order.items) {
    const modTotal = it.modifiers.reduce((a, m) => a.plus(D(m.priceDelta)), D(0));
    const net = money(dMul(it.qty, D(it.unitPrice).plus(modTotal)).minus(D(it.discount)));
    // tenant-scope: a line of the order the caller loaded and checked
    if (!net.eq(D(it.lineTotal))) await tx.orderItem.update({ where: { id: it.id }, data: { lineTotal: net } });
  }
  // tenant-scope: the order the caller loaded and checked
  return tx.order.update({
    where: { id: orderId },
    data: { subtotal: totals.subtotal, tax: totals.tax, total: totals.total },
  });
}

// ------------------------------------------------------------
// Commands
// ------------------------------------------------------------

const createOrderSchema = z.object({
  outletId: z.string().min(1),
  channel: OrderChannel.zod.default("DINE_IN"),
  source: OrderSource.zod.default("POS"),
  tableId: z.string().optional(),
  customerId: z.string().optional(),
  externalRef: z.string().optional(),
  covers: z.number().int().positive().default(1),
  notes: z.string().optional(),
  /** Save the bill at the counter without sending it to the kitchen (the POS's hold list); `holdLabel` names it. */
  hold: z.boolean().optional(),
  holdLabel: z.string().trim().max(60).optional(),
  /** Idempotency-Key: a retry with the same key + request returns the original order. */
  idempotencyKey: z.string().trim().min(8).max(100).regex(/^[\w.:-]+$/, "Invalid idempotency key").optional(),
});
export type CreateOrderInput = z.input<typeof createOrderSchema>;

/** Stable hash of the order-creation request (everything but the key itself). */
function requestHashOf(data: { idempotencyKey?: string } & Record<string, unknown>): string {
  const { idempotencyKey: _k, ...rest } = data;
  void _k;
  const canonical = JSON.stringify(Object.keys(rest).sort().map((k) => [k, (rest as Record<string, unknown>)[k] ?? null]));
  return createHash("sha256").update(canonical).digest("hex");
}

/** Resolve a replay: same actor, outlet and request -> original order; anything else -> 409. */
function replayOrConflict(existing: { createdById: string | null; outletId: string; requestHash: string | null }, ctx: AccessContext, outletId: string, hash: string) {
  const actor = ctx.userId === "system" ? null : ctx.userId;
  if (existing.createdById !== actor || existing.outletId !== outletId || existing.requestHash !== hash) {
    throw new ConflictError("Idempotency key was already used for a different request");
  }
}

export type CreateOrderResult = Awaited<ReturnType<Tx["order"]["create"]>> & { replayed?: boolean };

export async function createOrder(ctx: AccessContext, input: CreateOrderInput, db: Client = prisma): Promise<CreateOrderResult> {
  const data = createOrderSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "order.create", data.outletId);
  const hash = data.idempotencyKey ? requestHashOf(data as never) : null;
  const findPrior = () => db.order.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: data.idempotencyKey! } } });
  if (data.idempotencyKey) {
    const prior = await findPrior();
    if (prior) {
      replayOrConflict(prior, ctx, data.outletId, hash!);
      return { ...prior, replayed: true };
    }
  }
  try {
    return await createOrderTx(ctx, data, hash, db);
  } catch (e) {
    // Lost a concurrent race on the same key: the winner's order is the result.
    if (data.idempotencyKey && (e as { code?: string })?.code === "P2002") {
      const prior = await findPrior();
      if (prior) {
        replayOrConflict(prior, ctx, data.outletId, hash!);
        return { ...prior, replayed: true };
      }
    }
    throw e;
  }
}

/**
 * Isolation for creating a NEW order (alone or with its lines and KOTs):
 * READ COMMITTED on PostgreSQL, deliberately. Every row this transaction writes
 * is new and invisible to other transactions until commit (the order, its
 * lines, modifiers, KOTs, KOT items, audit rows); the only pre-existing row it
 * writes is the table's display status (a blind last-writer-wins UPDATE, no
 * invariant). Everything else it reads is reference data (outlet, table,
 * customer, menu prices / sold-out flags, stations) that it never writes, so a
 * concurrent change is indistinguishable from that change committing just
 * after this order — the same outcome SERIALIZABLE would allow. Guarantees that
 * matter are enforced by the database at any isolation level: the idempotency
 * key by the unique (organizationId, idempotencyKey) index (the loser gets
 * P2002 and replays the winner), KOT numbers by a sequence. SERIALIZABLE only
 * added SSI false positives here (docs/production-infrastructure.md
 * §Transaction isolation). Changes to an EXISTING order (items, discounts,
 * rounds, bill, cancel) and settlement stay SERIALIZABLE.
 */
const NEW_ORDER_TX = { isolation: "readCommitted" } as const;

/**
 * A change to an EXISTING order: SERIALIZABLE (lost-update protection on the
 * order, its lines and totals), queued in-process per order so two captains /
 * a captain and a cashier editing the same order run one after the other
 * instead of aborting each other (keyedLock.ts).
 */
const orderTx = <T>(db: Client, orderId: string, fn: (tx: Tx) => Promise<T>) => runInTx(db, fn, { lockKey: `order:${orderId}` });

/**
 * Kitchen sends at one outlet queue in this process before their transaction (V6, PostgreSQL SSI residual of increment
 * 3): concurrent round-sends of DIFFERENT orders share no rows, yet PostgreSQL's page-level SSI locks flagged them as
 * pivots (88 serialization failures in one 6-file run; a 20-way burst occasionally used up all 8 retries = a 503 at the
 * till). Settlements already queue the same way (`settle:<outlet>`). Order of locks: outlet, then order; nothing takes
 * them the other way. Nested calls (inside a caller's transaction) do not queue again.
 */
async function kitchenSend<T>(db: Client, orderId: string, fn: () => Promise<T>): Promise<T> {
  if (!("$transaction" in db)) return fn();
  // tenant-scope: lock key only; the transaction checks the order's organization before anything is read or written.
  const head = await db.order.findUnique({ where: { id: orderId }, select: { outletId: true } });
  return head ? withKeyedLock(`kitchen-send:${head.outletId}`, fn) : fn();
}
/** orderTx for a change to one line (the line's order is looked up first; a missing line is the caller's 404). */
const lineTx = async <T>(db: Client, orderItemId: string, fn: (tx: Tx) => Promise<T>) => {
  // tenant-scope: only finds which order's lock to take; the caller checks the line's organization inside the transaction
  const head = await db.orderItem.findUnique({ where: { id: orderItemId }, select: { orderId: true } });
  return head ? orderTx(db, head.orderId, fn) : runInTx(db, fn);
};

function createOrderTx(ctx: AccessContext, data: z.infer<typeof createOrderSchema>, hash: string | null, db: Client) {
  return runInTx(db, async (tx) => {
    await assertOutletInOrg(tx, ctx, data.outletId); // outlet must belong to the caller's org (org-wide tenant guard)
    if (data.tableId) {
      const table = await tx.restaurantTable.findUnique({ where: { id: data.tableId } });
      if (!table || table.organizationId !== ctx.organizationId || table.outletId !== data.outletId) throw new ValidationError("Table not in this outlet");
    }
    if (data.customerId) {
      const customer = await tx.customer.findUnique({ where: { id: data.customerId }, select: { organizationId: true } });
      if (!customer || customer.organizationId !== ctx.organizationId) throw new NotFoundError("Customer not found");
    }
    // A party seated from a booking: its special-occasion / allergy note travels with the order, so it is printed on the
    // kitchen ticket ("Order note: ...") and the captain does not have to pass it on by word of mouth.
    let notes = data.notes;
    if (data.tableId) {
      const seated = await tx.reservation.findFirst({ where: { organizationId: ctx.organizationId, outletId: data.outletId, tableId: data.tableId, status: "SEATED", notes: { not: null } }, orderBy: { reservedAt: "desc" }, select: { notes: true } });
      const note = seated?.notes?.trim();
      if (note && !note.startsWith(WALKIN_NOTE_PREFIX)) notes = [data.notes, `Booking note: ${note}`].filter(Boolean).join(" · ");
    }
    const order = await tx.order.create({
      data: {
        organizationId: ctx.organizationId,
        outletId: data.outletId,
        channel: data.channel,
        source: data.source,
        tableId: data.tableId,
        customerId: data.customerId,
        externalRef: data.externalRef,
        covers: data.covers,
        notes,
        holdLabel: data.holdLabel || null,
        heldAt: data.hold || data.holdLabel ? new Date() : null,
        idempotencyKey: data.idempotencyKey,
        requestHash: hash,
        status: "OPEN",
        createdById: ctx.userId === "system" ? null : ctx.userId,
      },
    });
    if (data.tableId) await tx.restaurantTable.update({ where: { organizationId: ctx.organizationId, id: data.tableId }, data: { status: "OCCUPIED" } });
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Order", entityId: order.id, outletId: data.outletId });
    return order;
  }, NEW_ORDER_TX);
}

const addItemSchema = z.object({
  menuItemId: z.string().optional(),
  variantId: z.string().optional(),
  modifierOptionIds: z.array(z.string()).max(20).optional(),
  posItemCode: z.string().optional(),
  name: z.string().optional(),
  qty: z.number().positive().default(1),
  unitPrice: z.number().nonnegative().optional(),
  taxPct: z.number().nonnegative().optional(),
  station: z.string().optional(),
  notes: z.string().optional(),
  modifiers: z.array(z.object({ name: z.string(), priceDelta: z.number().default(0) })).max(20).optional(),
});
export type AddItemInput = z.input<typeof addItemSchema>;

/**
 * Add one line. Batch callers inside one transaction (placeOrder, addOrderRound) pass the order they already
 * loaded and `recompute: false`, then recompute the totals once: on a remote database every statement is a
 * round trip, and re-reading the order and re-totalling it per line cost several per line.
 */
export function addOrderItem(
  ctx: AccessContext,
  orderId: string,
  input: AddItemInput,
  db: Client = prisma,
  opts: { order?: { id: string; organizationId: string; outletId: string; status: string }; recompute?: boolean } = {},
) {
  const data = addItemSchema.parse(input);
  return orderTx(db, orderId, async (tx) => {
    const order = opts.order?.id === orderId ? opts.order : await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
    assertOutletAccess(ctx, order.outletId);
    assertCan(ctx, "order.modify", order.outletId);
    if (!["OPEN", "SENT", "PREPARING"].includes(order.status)) {
      throw new ValidationError(`Cannot add items to a ${order.status} order`);
    }

    // Menu items are priced by the menu (variant + configured modifier options);
    // client-supplied prices are only accepted for open (non-menu) items.
    let name: string;
    let unitPrice: Prisma.Decimal;
    let taxPct: Prisma.Decimal;
    let station: string;
    let variantId: string | undefined;
    let modifiers: Array<{ name: string; priceDelta: Prisma.Decimal; optionId?: string }>;
    if (data.menuItemId) {
      if (data.unitPrice !== undefined || data.taxPct !== undefined || data.modifiers?.length) {
        throw new ValidationError("Menu items are priced by the menu; use variantId/modifierOptionIds, or a discount");
      }
      const priced = await priceMenuSelection(tx, ctx, { menuItemId: data.menuItemId, variantId: data.variantId, modifierOptionIds: data.modifierOptionIds, outletId: order.outletId });
      ({ name, unitPrice, taxPct, station, modifiers, variantId } = priced);
    } else {
      if (data.variantId || data.modifierOptionIds?.length) throw new ValidationError("Variants/modifier options need a menuItemId");
      if (!data.name) throw new ValidationError("Item name is required when no menu item is given");
      name = data.name;
      unitPrice = D(data.unitPrice ?? 0);
      taxPct = D(data.taxPct ?? 0);
      station = data.station ?? "KITCHEN";
      modifiers = (data.modifiers ?? []).map((m) => ({ name: m.name, priceDelta: D(m.priceDelta) }));
      // A line worth less than nothing would take money off the other lines: a discount without the discount permission
      // or limit. Discounts go through applyDiscount / a line discount.
      if (unitPrice.plus(modifiers.reduce((a, m) => a.plus(m.priceDelta), D(0))).lt(0)) throw new ValidationError("An item's price with its add-ons cannot be negative; give a discount instead");
    }

    const modsPerUnit = modifiers.reduce((a, m) => a.plus(m.priceDelta), D(0));
    const net = dMul(data.qty, unitPrice.plus(modsPerUnit));
    const item = await tx.orderItem.create({
      data: {
        organizationId: ctx.organizationId,
        outletId: order.outletId,
        orderId,
        menuItemId: data.menuItemId,
        variantId,
        posItemCode: data.posItemCode,
        name,
        qty: D(data.qty),
        unitPrice: money(unitPrice),
        taxPct,
        lineTotal: money(net),
        station,
        notes: data.notes,
        modifiers: modifiers.length ? { create: modifiers.map((m) => ({ name: m.name, priceDelta: money(m.priceDelta), optionId: m.optionId })) } : undefined,
      },
    });
    if (opts.recompute !== false) await recomputeTotals(tx, orderId);
    return item;
  });
}

export function updateOrderItem(
  ctx: AccessContext,
  orderItemId: string,
  patch: { qty?: number; discount?: number; notes?: string },
  db: Client = prisma
) {
  // Under the order's lock, like the order discount: a line discount and an order discount sent together are measured
  // one after the other against the limit, never both against the bill as it was.
  return lineTx(db, orderItemId, async (tx) => {
    const item = await tx.orderItem.findUnique({ where: { id: orderItemId }, include: { order: true, modifiers: true, kotItems: { include: { kot: { select: { status: true } } } } } });
    if (!item || item.organizationId !== ctx.organizationId) throw new NotFoundError("Order item not found");
    if (item.kind === "CHARGE") throw new ValidationError("A charge is added or taken off with Charges on the bill, not changed as an item");
    assertOutletAccess(ctx, item.outletId);
    assertCan(ctx, "order.modify", item.outletId);
    // A line discount is a discount: the same permission as the order-level one (a captain may edit lines, not discount them).
    const discountChanges = patch.discount !== undefined && !money(patch.discount).eq(D(item.discount));
    if (discountChanges) assertCan(ctx, "order.discount", item.outletId);
    if (CLOSED_STATUSES.includes(item.order.status)) throw new ValidationError("Order is closed");
    if (patch.qty !== undefined && patch.qty <= 0) throw new ValidationError("Quantity must be positive");
    if (patch.discount !== undefined) {
      moneyAmount(z.number().nonnegative("Discount cannot be negative")).parse(patch.discount);
      const qty = patch.qty !== undefined ? D(patch.qty) : D(item.qty);
      const gross = money(dMul(qty, D(item.unitPrice).plus(item.modifiers.reduce((a, m) => a.plus(D(m.priceDelta)), D(0)))));
      if (money(patch.discount).gt(gross)) throw new ValidationError(`A line discount cannot exceed the line's value (${gross.toFixed(2)})`);
    }
    // The kitchen is already making what its ticket says; changing the quantity
    // here would silently diverge from the KOT. Void the ticket at the KDS instead.
    if (patch.qty !== undefined && !D(patch.qty).eq(D(item.qty)) && item.kotItems.some((k) => k.kot.status !== "CANCELLED")) {
      throw new ValidationError("This item was already sent to the kitchen; its quantity cannot be changed");
    }
    const guard = await discountGuardTx(tx, ctx, item.orderId, item.outletId);
    await tx.orderItem.update({
      where: { organizationId: ctx.organizationId, id: orderItemId },
      data: {
        qty: patch.qty !== undefined ? D(patch.qty) : undefined,
        discount: patch.discount !== undefined ? money(patch.discount) : undefined,
        notes: patch.notes,
      },
    });
    const updated = await recomputeTotals(tx, item.orderId);
    await assertTotalCoversPaymentsTx(tx, item.orderId, D(updated.total));
    const policy = await guard.check();
    if (discountChanges) {
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "OrderItem", entityId: orderItemId, outletId: item.outletId, before: { orderId: item.orderId, name: item.name, discount: money(item.discount).toFixed(2) }, after: { discount: money(patch.discount!).toFixed(2), total: money(updated.total).toFixed(2), ...(policy ? { policy } : {}) } });
    }
    return updated;
  });
}

/**
 * `opts.approvalToken`: a one-shot PIN approval (server/auth/staffPin.ts) for a discount above the caller's own
 * limit; consumed in this transaction only if the limit would otherwise refuse the change.
 */
export function applyDiscount(ctx: AccessContext, orderId: string, amount: number, db: Client = prisma, opts: { approvalToken?: string; reason?: DiscountReasonCode; note?: string } = {}) {
  return orderTx(db, orderId, async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
    assertOutletAccess(ctx, order.outletId);
    assertCan(ctx, "order.discount", order.outletId);
    if (CLOSED_STATUSES.includes(order.status)) throw new ValidationError(`Cannot discount a ${order.status} order`);
    moneyAmount(z.number().nonnegative("Discount cannot be negative")).parse(amount);
    // `amount` is the order's TOTAL discount. With a coupon on the order it must keep covering the coupon's share, and
    // a coupon that does not stack refuses any other discount (take the coupon off first).
    const coupon = await tx.couponRedemption.findFirst({ where: { organizationId: ctx.organizationId, orderId, status: "APPLIED" }, include: { coupon: { select: { stackable: true, code: true } } } });
    if (coupon) {
      if (!coupon.coupon.stackable && D(amount).gt(D(coupon.amount))) throw new ValidationError(`Coupon ${coupon.coupon.code} does not combine with another discount; remove the coupon first`);
      if (D(amount).lt(D(coupon.amount))) throw new ValidationError(`The discount cannot be lower than coupon ${coupon.coupon.code}'s ${money(coupon.amount).toString()}; remove the coupon to take it off`);
    }
    const guard = await discountGuardTx(tx, ctx, orderId, order.outletId, opts.approvalToken);
    await tx.order.update({ where: { organizationId: ctx.organizationId, id: orderId }, data: { discount: money(amount) } });
    const updated = await recomputeTotals(tx, orderId);
    await assertTotalCoversPaymentsTx(tx, orderId, D(updated.total));
    const policy = await guard.check();
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, before: { discount: money(order.discount).toFixed(2), total: money(order.total).toFixed(2) }, after: { discount: money(amount).toFixed(2), total: money(updated.total).toFixed(2), ...(opts.reason ? { reason: opts.reason, kind: discountKind(opts.reason), ...(opts.note?.trim() ? { note: opts.note.trim() } : {}) } : {}), ...(policy ? { policy } : {}) } });
    return updated;
  });
}

export function submitOrder(ctx: AccessContext, orderId: string, db: Client = prisma) {
  return orderTx(db, orderId, async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
    assertCan(ctx, "order.modify", order.outletId);
    if (!canTransition(ORDER_TRANSITIONS, order.status as OrderStatus, "SENT")) {
      throw new ValidationError(`Cannot submit an order in status ${order.status}`);
    }
    if (order.items.length === 0) throw new ValidationError("Cannot submit an empty order");
    const updated = await tx.order.update({ where: { organizationId: ctx.organizationId, id: orderId }, data: { status: "SENT" } });
    // Route every item to its preparation station (one KOT per station). For a guest QR order the
    // kitchen gate passes only when verified online payments cover it (kitchenGate.ts).
    const kots = await createKOTsForOrder(tx, ctx, orderId);
    // Only possible for a guest QR order held after a late payment (paid in full, staff chose to cook it):
    // it is settled now, exactly as an on-time payment would have settled it.
    if (isGuestQrOrder(order)) {
      // createKOTsForOrder skips the gate when no item is left to ticket; settling must never depend on that.
      await assertKitchenReleasableTx(tx, order);
      await settleOrderTx(tx, ctx, order);
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, before: { status: order.status }, after: { status: "PAID", kots: kots.map((k) => k.number), via: "held-release" } });
      return tx.order.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: orderId } });
    }
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, before: { status: order.status }, after: { status: "SENT", kots: kots.map((k) => k.number) } });
    return updated;
  });
}

/** Send items added after submission to the kitchen (new KOTs for items not yet on one). */
export async function fireOrderItems(ctx: AccessContext, orderId: string, db: Client = prisma) {
  return kitchenSend(db, orderId, () => orderTx(db, orderId, async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
    assertOutletAccess(ctx, order.outletId);
    assertCan(ctx, "order.modify", order.outletId);
    if (!["SENT", "PREPARING", "READY", "SERVED"].includes(order.status)) throw new ValidationError(`Submit the order first (status ${order.status})`);
    const kots = await createKOTsForOrder(tx, ctx, orderId);
    if (kots.length) await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, after: { firedKots: kots.map((k) => k.number) } });
    return kots;
  }));
}

// ------------------------------------------------------------
// Rounds (captain / POS): add several menu items and send them in ONE step
// ------------------------------------------------------------

/** A round line: menu items only — the price, tax and modifier deltas always come from the menu. */
const roundLineSchema = z
  .object({
    menuItemId: z.string().min(1),
    variantId: z.string().optional(),
    modifierOptionIds: z.array(z.string()).max(20).optional(),
    qty: z.number().positive().max(100),
    notes: z.string().trim().max(500).optional(),
  })
  .strict();
const roundSchema = z.object({ items: z.array(roundLineSchema).min(1).max(50), fire: z.boolean().default(true) }).strict();
export type OrderRoundInput = z.input<typeof roundSchema>;

/**
 * Add a round of menu items to a running order and (by default) send it to
 * the kitchen, atomically: either every line is added and its KOT created, or
 * nothing is. With an Idempotency-Key, a retried round (lost response, double
 * tap, flaky phone network) returns the original round — the lines and KOTs
 * are never created twice; the same key with a different round is a 409.
 * An order still OPEN is submitted (all its unsent lines go to the kitchen);
 * a sent order gets new KOTs for the new lines only.
 */
export async function addOrderRound(ctx: AccessContext, orderId: string, input: OrderRoundInput, idempotencyKey?: string, db: Client = prisma) {
  const data = roundSchema.parse(input);
  const hash = roundHashOf(ctx, "order-round", { orderId, ...data });
  const round = await idempotentCreate({
    key: idempotencyKey,
    hash,
    findPrior: async (key) => {
      const prior = await db.orderRound.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } });
      if (prior && prior.orderId !== orderId) throw new ConflictError("Idempotency key was already used for a different request");
      return prior;
    },
    create: (key, h) =>
      kitchenSend(db, orderId, () => orderTx(db, orderId, async (tx) => {
        const order = await tx.order.findUnique({ where: { id: orderId } });
        if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
        assertOutletAccess(ctx, order.outletId);
        assertCan(ctx, "order.modify", order.outletId);
        // addOrderItem re-checks the status (no lines on BILLED / PAID / CANCELLED / REFUNDED orders).
        for (const line of data.items) await addOrderItem(ctx, orderId, line, tx, { order, recompute: false });
        await recomputeTotals(tx, orderId);
        let kots: Array<{ number: number }> = [];
        if (data.fire) {
          if (order.status === "OPEN") {
            await submitOrder(ctx, orderId, tx);
            kots = await tx.kot.findMany({ where: { organizationId: ctx.organizationId, orderId }, select: { number: true } });
          } else {
            kots = await createKOTsForOrder(tx, ctx, orderId);
          }
        }
        const created = await tx.orderRound.create({
          data: {
            organizationId: ctx.organizationId,
            orderId,
            // Without a client key the round still gets a unique (never replayable) key.
            idempotencyKey: key ?? `nokey:${randomUUID()}`,
            requestHash: h ?? hash,
            itemCount: data.items.length,
            fired: data.fire,
            createdById: ctx.userId === "system" ? null : ctx.userId,
          },
        });
        await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, after: { round: created.id, items: data.items.length, fired: data.fire, kots: kots.map((k) => k.number) } });
        return created;
      })),
  });
  return { round: { id: round.id, itemCount: round.itemCount, fired: round.fired, replayed: round.replayed }, order: await getOrder(db as PrismaClient, ctx, orderId) };
}

/**
 * Remove a line that has NOT been sent to the kitchen (a captain's mistake
 * before "Send"). A line already on a KOT is being cooked: it is voided at the
 * KDS / by cancelling, never silently deleted here.
 */
export function removeOrderItem(ctx: AccessContext, orderItemId: string, db: Client = prisma) {
  return lineTx(db, orderItemId, async (tx) => {
    const item = await tx.orderItem.findUnique({ where: { id: orderItemId }, include: { order: true, kotItems: { select: { id: true } } } });
    if (!item || item.organizationId !== ctx.organizationId) throw new NotFoundError("Order item not found");
    if (item.kind === "CHARGE") throw new ValidationError("A charge is added or taken off with Charges on the bill, not changed as an item");
    assertOutletAccess(ctx, item.outletId);
    assertCan(ctx, "order.modify", item.outletId);
    if (!["OPEN", "SENT", "PREPARING"].includes(item.order.status)) throw new ValidationError(`Cannot remove items from a ${item.order.status} order`);
    if (item.kotItems.length) throw new ValidationError("This item was already sent to the kitchen; it cannot be removed here");
    const guard = await discountGuardTx(tx, ctx, item.orderId, item.outletId);
    await tx.orderItem.delete({ where: { organizationId: ctx.organizationId, id: orderItemId } });
    const updated = await recomputeTotals(tx, item.orderId);
    await assertTotalCoversPaymentsTx(tx, item.orderId, D(updated.total));
    await guard.check();
    await writeAudit(tx, ctx, { action: "VOID", entityType: "OrderItem", entityId: orderItemId, outletId: item.outletId, before: { orderId: item.orderId, name: item.name, qty: D(item.qty).toString(), lineTotal: money(item.lineTotal).toFixed(2) } });
    return updated;
  });
}

const voidItemSchema = z.object({
  reason: z.string().trim().min(3).max(500),
  /** The food was already (partly) made: its ingredients are written off as waste. False = nothing was used. */
  wasted: z.boolean(),
});

/**
 * Take a line the kitchen voided (every KOT it is on is CANCELLED) off the bill: a manager's decision (order.cancel,
 * plus a fresh password confirmation on the route), never the kitchen's. Billing rule of 2026-10-25:
 *
 *  - the order must still be open (a settled order's money and stock are final: refund it instead);
 *  - the line is deleted and the totals recomputed; the new total may not fall below what the guest already paid
 *    (refund first), so payments and refunds stay consistent;
 *  - `wasted`: the line's ingredients (the same explosion a sale uses) are posted once as a wastage document in the same
 *    transaction. The deleted line is never consumed at settlement, so the stock moves exactly once either way;
 *  - the audit row keeps the full line, the KOT numbers, the reason, who approved it and the wastage document.
 *
 * A retry finds the line gone (404): nothing is removed or wasted twice.
 */
export async function removeVoidedItem(ctx: AccessContext, orderItemId: string, input: z.input<typeof voidItemSchema>, db: Client = prisma) {
  const data = voidItemSchema.parse(input);
  const head = await db.orderItem.findUnique({ where: { id: orderItemId }, select: { orderId: true, organizationId: true } });
  if (!head || head.organizationId !== ctx.organizationId) throw new NotFoundError("Order item not found");
  return orderTx(db, head.orderId, async (tx) => {
    const item = await tx.orderItem.findUnique({ where: { id: orderItemId }, include: { order: true, modifiers: true, kotItems: { include: { kot: { select: { number: true, status: true } } } } } });
    if (!item || item.organizationId !== ctx.organizationId) throw new NotFoundError("Order item not found");
    if (item.kind === "CHARGE") throw new ValidationError("A charge is added or taken off with Charges on the bill, not changed as an item");
    assertOutletAccess(ctx, item.outletId);
    assertCan(ctx, "order.cancel", item.outletId);
    if (CLOSED_STATUSES.includes(item.order.status)) throw new ValidationError(`This order is ${item.order.status}: its bill can no longer change. Refund the item instead.`);
    if (!item.kotItems.length || item.kotItems.some((k) => k.kot.status !== "CANCELLED")) {
      throw new ValidationError("Only an item the kitchen has voided can be removed from the bill here");
    }

    const guard = await discountGuardTx(tx, ctx, item.orderId, item.outletId);
    let wastageId: string | null = null;
    if (data.wasted) {
      const line = await explodeOrderLine(tx, ctx, item);
      const total = new Map<string, Prisma.Decimal>();
      for (const [m, q] of [...line.addOns, ...(line.recipe ? line.recipe.materials : [])]) total.set(m, (total.get(m) ?? D(0)).plus(q));
      const lines = [...total].map(([materialId, q]) => ({ materialId, qty: Number(q.toDecimalPlaces(6)) })).filter((l) => l.qty > 0);
      if (lines.length) {
        const departmentId = (await tx.department.findFirst({ where: { organizationId: ctx.organizationId, outletId: item.outletId, active: true, kind: item.station }, orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true } }))?.id;
        const kots = item.kotItems.map((k) => k.kot.number).join(", ");
        const doc = await createWastage(ctx, { outletId: item.outletId, departmentId, reason: "OTHER", notes: `Kitchen void: ${D(item.qty).toString()} x ${item.name}, order #${item.orderId.slice(-6).toUpperCase()}, KOT ${kots}. ${data.reason}`.slice(0, 1000), lines }, tx);
        await postWastage(ctx, doc.id, tx);
        wastageId = doc.id;
      }
    }

    await tx.orderItem.delete({ where: { organizationId: ctx.organizationId, id: orderItemId } });
    const updated = await recomputeTotals(tx, item.orderId);
    await assertTotalCoversPaymentsTx(tx, item.orderId, D(updated.total));
    const policy = await guard.check();
    await writeAudit(tx, ctx, {
      action: "VOID",
      entityType: "OrderItem",
      entityId: orderItemId,
      outletId: item.outletId,
      before: { orderId: item.orderId, name: item.name, qty: D(item.qty).toString(), lineTotal: money(item.lineTotal).toFixed(2), kots: item.kotItems.map((k) => k.kot.number) },
      after: { removedFromBill: true, reason: data.reason, approvedById: ctx.userId, wasted: data.wasted, wastageId, newTotal: money(updated.total).toFixed(2), ...(policy ? { policy } : {}) },
    });
    return { order: updated, wastageId };
  });
}

const cancelSentSchema = z.object({ reason: z.string().trim().min(3, "Say why the item is being removed").max(500) });

/** The caller may not remove a sent item alone: the client may offer the in-place manager PIN approval. */
export class SentItemApprovalError extends ForbiddenError {
  details: { code: "APPROVAL_REQUIRED"; approvalScope: "order.cancel_sent"; targetId: string };
  constructor(orderItemId: string) {
    super("Removing an item that was sent to the kitchen needs a manager. Ask a manager to approve it with their PIN, or to remove it themselves.");
    this.name = "SentItemApprovalError";
    this.details = { code: "APPROVAL_REQUIRED", approvalScope: "order.cancel_sent", targetId: orderItemId };
  }
}

const NOT_STARTED = ["NEW", "ACCEPTED"];

/**
 * Remove an item that was SENT to the kitchen but not STARTED (owner decision 2026-11-28). Allowed while every ticket the
 * item is on is NEW or ACCEPTED, never once cooking has started (then the kitchen voids it and a manager removes it
 * from the bill, removeVoidedItem). A reason is required. Who: a manager (order.cancel) directly, or the person at the
 * till with a manager's PIN approval for exactly this item (scope order.cancel_sent), audited under both names.
 *
 *  - the item's kitchen lines are cancelled; a ticket left with no live line is cancelled too;
 *  - the line is deleted from the bill and the totals recomputed (never below what the guest already paid; the
 *    discount limits still apply to the new bill);
 *  - nothing was cooked, so no stock moves and nothing is written off;
 *  - after the commit, a VOID slip listing just the cancelled item prints on the kitchen printers that printed the
 *    ticket (printKotLineVoid). A retry finds the line gone (404): nothing is removed twice.
 */
export async function cancelSentItem(ctx: AccessContext, orderItemId: string, input: z.input<typeof cancelSentSchema>, db: Client = prisma, opts: { approvalToken?: string } = {}) {
  const data = cancelSentSchema.parse(input);
  const head = await db.orderItem.findUnique({ where: { id: orderItemId }, select: { orderId: true, organizationId: true } });
  if (!head || head.organizationId !== ctx.organizationId) throw new NotFoundError("Order item not found");
  const done = await orderTx(db, head.orderId, async (tx) => {
    const item = await tx.orderItem.findUnique({ where: { id: orderItemId }, include: { order: true, kotItems: { include: { kot: { select: { id: true, number: true, status: true } } } } } });
    if (!item || item.organizationId !== ctx.organizationId) throw new NotFoundError("Order item not found");
    if (item.kind === "CHARGE") throw new ValidationError("A charge is added or taken off with Charges on the bill, not changed as an item");
    assertOutletAccess(ctx, item.outletId);
    assertCan(ctx, "order.modify", item.outletId);
    let approvedBy: { id: string; viaApprovalId: string | null } = { id: ctx.userId, viaApprovalId: null };
    if (!can(ctx, "order.cancel", item.outletId)) {
      if (!opts.approvalToken) throw new SentItemApprovalError(item.id);
      const grant = await consumePinApprovalTx(tx, { token: opts.approvalToken, scope: "order.cancel_sent", targetId: item.id, outletId: item.outletId, requester: ctx });
      assertCan(grant.approverCtx, "order.cancel", item.outletId); // the approver's authority is re-read now
      approvedBy = { id: grant.approverId, viaApprovalId: grant.approvalId };
    }
    if (CLOSED_STATUSES.includes(item.order.status)) throw new ValidationError(`This order is ${item.order.status}: its bill can no longer change. Refund the item instead.`);
    if (!item.kotItems.length) throw new ValidationError("This item was never sent to the kitchen. Remove it from the order instead.");
    if (item.kotItems.some((k) => !NOT_STARTED.includes(k.kot.status) || !NOT_STARTED.includes(k.status))) {
      throw new ValidationError("The kitchen has already started or finished this item. Ask the kitchen to void it, then a manager removes it from the bill.");
    }
    const guard = await discountGuardTx(tx, ctx, item.orderId, item.outletId);
    const kotItemIds = item.kotItems.map((k) => k.id);
    // tenant-scope: these kitchen lines belong to the order item loaded and checked above, in this transaction
    const moved = await tx.kotItem.updateMany({ where: { id: { in: kotItemIds }, status: { in: NOT_STARTED } }, data: { status: "CANCELLED" } });
    if (moved.count !== kotItemIds.length) throw new ConflictError("The kitchen changed this item while you were removing it; refresh and try again");
    signalKitchen(item.outletId); // roadmap G-13: open boards strike the dish
    const byKot = new Map<string, number>();
    for (const k of item.kotItems) byKot.set(k.kot.id, k.kot.number);
    const ticketsCancelled: number[] = [];
    for (const [kotId, number] of byKot) {
      // tenant-scope: the ticket is one of those loaded with the checked order item above
      if ((await tx.kotItem.count({ where: { kotId, status: { not: "CANCELLED" } } })) > 0) continue;
      // tenant-scope: the ticket is one of those loaded with the checked order item above
      const c = await tx.kot.updateMany({ where: { id: kotId, status: { in: NOT_STARTED } }, data: { status: "CANCELLED" } });
      if (c.count === 1) {
        ticketsCancelled.push(number);
        await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Kot", entityId: kotId, outletId: item.outletId, before: { status: "NEW_OR_ACCEPTED" }, after: { status: "CANCELLED", because: "its only item was removed before cooking" } });
      }
    }
    // tenant-scope: this order item was loaded and its organization checked at the top of the transaction
    await tx.orderItem.delete({ where: { id: orderItemId } });
    const updated = await recomputeTotals(tx, item.orderId);
    await assertTotalCoversPaymentsTx(tx, item.orderId, D(updated.total));
    const policy = await guard.check();
    await writeAudit(tx, ctx, {
      action: "VOID", entityType: "OrderItem", entityId: orderItemId, outletId: item.outletId,
      before: { orderId: item.orderId, name: item.name, qty: D(item.qty).toString(), lineTotal: money(item.lineTotal).toFixed(2), kots: [...byKot.values()] },
      after: { removedBeforeCooking: true, reason: data.reason, requestedById: ctx.userId, approvedById: approvedBy.id, ...(approvedBy.viaApprovalId ? { pinApprovalId: approvedBy.viaApprovalId } : {}), ticketsCancelled, newTotal: money(updated.total).toFixed(2), ...(policy ? { policy } : {}) },
    });
    return { order: updated, tickets: [...byKot.keys()].map((kotId) => ({ kotId, kotItemIds: item.kotItems.filter((k) => k.kot.id === kotId).map((k) => k.id) })) };
  });
  if (isRootClient(db)) for (const t of done.tickets) runAfterCommit("kot-line-cancelled", async () => (await import("@/server/services/integrationHooks")).afterKotLineCancelled(ctx, t.kotId, t.kotItemIds));
  return done.order;
}

/**
 * Captain asks for the bill: the order moves to BILLED (no further rounds —
 * the bill the guest sees cannot change under them), the table shows
 * BILL_REQUESTED and the outlet's cashiers get an in-app notification. Lines
 * never sent to the kitchen must be sent or removed first. Asking again for a
 * BILLED order is a no-op.
 */
export function requestBill(ctx: AccessContext, orderId: string, db: Client = prisma) {
  return orderTx(db, orderId, async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: { include: { kotItems: { select: { id: true } } } }, table: { select: { code: true } } } });
    if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
    assertOutletAccess(ctx, order.outletId);
    assertCan(ctx, "order.modify", order.outletId);
    if (order.status === "BILLED") return tx.order.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: orderId } });
    if (!canTransition(ORDER_TRANSITIONS, order.status as OrderStatus, "BILLED")) {
      throw new ValidationError(order.status === "OPEN" ? "Send the order to the kitchen before requesting the bill" : `Cannot request the bill for a ${order.status} order`);
    }
    const unsent = order.items.filter((i) => i.kotItems.length === 0 && i.kind !== "CHARGE");
    if (unsent.length) throw new ValidationError(`${unsent.length} item(s) were not sent to the kitchen; send or remove them first`);
    const updated = await tx.order.update({ where: { organizationId: ctx.organizationId, id: orderId }, data: { status: "BILLED", billedAt: new Date() } });
    if (order.tableId) await tx.restaurantTable.update({ where: { organizationId: ctx.organizationId, id: order.tableId }, data: { status: "BILL_REQUESTED" } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, before: { status: order.status }, after: { status: "BILLED", billRequested: true } });
    await createNotificationTx(tx, ctx, {
      outletId: order.outletId,
      type: "BILL_REQUESTED",
      title: order.table ? `Bill requested · table ${order.table.code}` : "Bill requested",
      body: `Order #${orderId.slice(-6).toUpperCase()} · ₹${money(order.total).toFixed(2)}`,
      dedupeWindowMinutes: 30,
    });
    return updated;
  });
}

export async function cancelOrder(ctx: AccessContext, orderId: string, reason: string, db: Client = prisma) {
  let ticketsCancelled = false;
  const result = await orderTx(db, orderId, async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
    assertOutletAccess(ctx, order.outletId);
    assertCan(ctx, "order.cancel", order.outletId);
    if (!canTransition(ORDER_TRANSITIONS, order.status as OrderStatus, "CANCELLED")) {
      throw new ValidationError(`Cannot cancel an order in status ${order.status}`);
    }
    // Voiding an order that holds the guest's money would strand that money.
    const held = await heldTx(tx, orderId);
    if (held.net.gt(0)) throw new ValidationError(`This order holds ${money(held.net).toString()} in payments; refund them before cancelling`);
    const updated = await tx.order.update({ where: { organizationId: ctx.organizationId, id: orderId }, data: { status: "CANCELLED", notes: reason } });
    await releaseOrderTokenTx(tx, ctx, orderId, "cancelled");
    await tx.couponRedemption.updateMany({ where: { organizationId: ctx.organizationId, orderId, status: "APPLIED" }, data: { status: "REVERSED", reversedAt: new Date(), reverseReason: "Order cancelled" } });
    // Stop the kitchen: tickets not yet READY are cancelled (READY food already exists; KOT_TRANSITIONS lets it be served/cleared).
    const live = await tx.kot.findMany({ where: { organizationId: ctx.organizationId, orderId, status: { in: ["NEW", "ACCEPTED", "PREPARING"] } }, select: { id: true, number: true } });
    if (live.length) {
      await tx.kot.updateMany({ where: { organizationId: ctx.organizationId, id: { in: live.map((k) => k.id) } }, data: { status: "CANCELLED" } });
      await tx.kotItem.updateMany({ where: { kotId: { in: live.map((k) => k.id) } }, data: { status: "CANCELLED" } });
      ticketsCancelled = true;
      signalKitchen(order.outletId); // roadmap G-13
    }
    if (order.tableId) await releaseTableTx(tx, order.tableId, orderId);
    await writeAudit(tx, ctx, { action: "VOID", entityType: "Order", entityId: orderId, outletId: order.outletId, before: { status: order.status }, after: { reason, cancelledKots: live.map((k) => k.number) } });
    return updated;
  });
  // Tickets the kitchen printer already printed get a VOID slip (V6 3b), after the commit.
  if (ticketsCancelled && isRootClient(db)) runAfterCommit("kots-cancelled", async () => (await import("@/server/services/integrationHooks")).afterKotsCancelled(ctx, orderId));
  return result;
}

// ------------------------------------------------------------
// Queries
// ------------------------------------------------------------

const customerSelect = { select: { id: true, name: true, phone: true, email: true } } as const;

export async function getOrder(db: PrismaClient, ctx: AccessContext, orderId: string) {
  const order = await db.order.findUnique({
    where: { id: orderId },
    include: { customer: customerSelect, items: { include: { modifiers: true } }, payments: { include: { refunds: true } }, kots: { include: { items: true } } },
  });
  if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
  assertOutletAccess(ctx, order.outletId);
  assertCan(ctx, "order.view", order.outletId);
  // Paid online in full but held after a late payment: staff decide (send or refund), the guest does not.
  return { ...order, heldForReview: await isHeldForReviewTx(db, order) };
}

const listSchema = z.object({
  outletId: z.string().min(1),
  status: OrderStatus.zod.optional(),
  /** Only orders still running (not PAID / CANCELLED / REFUNDED). */
  active: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).optional(),
  tableId: z.string().optional(),
  /** Only bills held at the counter and not yet sent (the POS's hold list), oldest first. */
  held: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]).optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  take: z.coerce.number().int().positive().max(200).default(50),
  cursor: z.string().optional(),
});

/** Orders at one outlet, newest first, cursor-paginated. */
export async function listOrders(db: PrismaClient, ctx: AccessContext, input: z.input<typeof listSchema>) {
  const f = listSchema.parse(input);
  assertOutletAccess(ctx, f.outletId);
  assertCan(ctx, "order.view", f.outletId);
  const createdAt = f.from || f.to ? { gte: f.from, lte: f.to } : undefined;
  const rows = await db.order.findMany({
    where: {
      organizationId: ctx.organizationId, outletId: f.outletId, ...(f.status ? { status: f.status } : {}), ...(f.tableId ? { tableId: f.tableId } : {}), ...(createdAt ? { createdAt } : {}),
      ...(f.active ? { status: { notIn: ["PAID", "CANCELLED", "REFUNDED"] } } : {}),
      ...(f.held ? { status: "OPEN", heldAt: { not: null } } : {}),
    },
    orderBy: f.held ? [{ heldAt: "asc" }, { id: "asc" }] : [{ createdAt: "desc" }, { id: "desc" }],
    take: f.take + 1,
    include: {
      customer: customerSelect, table: { select: { code: true } }, items: { select: { id: true, name: true, qty: true, lineTotal: true } }, kots: { select: { status: true } },
      payments: { where: { status: { in: ["SUCCESS", "PARTIAL"] } }, select: { amount: true } },
    },
    ...(f.cursor ? { cursor: { id: f.cursor }, skip: 1 } : {}),
  });
  const page = rows.slice(0, f.take);
  // `paid`: money collected on the order by the payment service's balance rule (SUCCESS + PARTIAL at full amount), added
  // exactly, so the order list can tell an untouched bill from a part-paid one. The payment rows themselves stay here.
  // A guest QR order that is paid but was held (late payment) waits for a staff decision, not for the guest.
  const items = await Promise.all(page.map(async ({ payments, ...o }) => ({
    ...o,
    paid: money(payments.reduce((a, p) => a.plus(D(p.amount)), D(0))).toFixed(2),
    heldForReview: await isHeldForReviewTx(db, o),
  })));
  return { items, nextCursor: rows.length > f.take ? items[items.length - 1].id : null };
}

// ------------------------------------------------------------
// Atomic POS placement
// ------------------------------------------------------------

const placeSchema = createOrderSchema.extend({
  items: z.array(z.record(z.string(), z.unknown())).min(1).max(100),
  /** true = also send to the kitchen (KOTs) in the same transaction. */
  submit: z.boolean().default(false),
});
export type PlaceOrderInput = z.input<typeof placeSchema>;

const placedInclude = { customer: customerSelect, items: { include: { modifiers: true } }, kots: { select: { id: true, number: true, status: true } } } as const;

/** Count of orders at an outlet (dashboard KPI). Same auth as listOrders; no item payload. */
export async function countOrders(db: PrismaClient, ctx: AccessContext, input: { outletId: string; active?: boolean }) {
  const f = listSchema.pick({ outletId: true, active: true }).parse(input);
  assertOutletAccess(ctx, f.outletId);
  assertCan(ctx, "order.view", f.outletId);
  return db.order.count({
    where: {
      organizationId: ctx.organizationId,
      outletId: f.outletId,
      ...(f.active ? { status: { notIn: ["PAID", "CANCELLED", "REFUNDED"] } } : {}),
    },
  });
}

/**
 * POS entry point: create an order with all its lines (and optionally send it
 * to the kitchen) in ONE transaction. With an Idempotency-Key the whole request
 * is idempotent — a retry returns the original order, and a partial failure
 * leaves nothing behind (no half-created orders, no duplicated lines).
 * Items are priced server-side by addOrderItem (menu items) exactly as usual.
 */
export type PlacedOrderHook = (tx: Prisma.TransactionClient, order: { id: string; total: Prisma.Decimal }) => Promise<void>;

/**
 * `afterCreate` runs inside the order's transaction, only when the order is
 * created (never on a replay): records that must exist exactly when the order
 * does (the guest flow's audit row and staff notification) commit or roll back
 * with it.
 */
export async function placeOrder(
  ctx: AccessContext,
  input: PlaceOrderInput,
  db: Client = prisma,
  // knownNew: the caller looked the key up in this request and found no order, so the lookup is not repeated
  // (a concurrent original still resolves through the unique-key conflict below).
  // customer: link the order to the CRM record for this phone, found or created INSIDE the order's transaction,
  // so an order refused there leaves no customer record behind (instead of input.customerId).
  opts: { afterCreate?: PlacedOrderHook; knownNew?: boolean; customer?: { name: string; phone: string } } = {},
) {
  const data = placeSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "order.create", data.outletId);
  assertMayBillOffline(); // rc.10: an offline counter stops new orders at the end of its business day
  const { items, submit, ...orderInput } = data;
  if (submit && (data.hold || data.holdLabel)) throw new ValidationError("A held bill is not sent to the kitchen; resume it first");
  if (opts.customer && data.customerId) throw new ValidationError("Give either a customer or a customer phone, not both");
  const phone = opts.customer?.phone.trim();
  // The request hash covers the customer id exactly as when the caller passed one. Before the transaction it is
  // read only: a replay's customer was created with its original order, and a phone with no record yet cannot
  // match an earlier order's hash.
  const knownCustomerId = async () => (phone ? (await db.customer.findUnique({ where: { organizationId_phone: { organizationId: ctx.organizationId, phone } }, select: { id: true } }))?.id : data.customerId);
  const hashFor = (customerId: string | undefined) => (data.idempotencyKey ? requestHashOf({ ...data, customerId } as never) : null);
  let hash = hashFor(phone ? await knownCustomerId() : data.customerId);
  const replay = async () => {
    const prior = await db.order.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: data.idempotencyKey! } }, include: placedInclude });
    if (!prior) return null;
    replayOrConflict(prior, ctx, data.outletId, hash!);
    return { ...prior, replayed: true };
  };
  if (data.idempotencyKey && !opts.knownNew) {
    const prior = await replay();
    if (prior) return prior;
  }
  try {
    return await runInTx(db, async (tx) => {
      let customerId = orderInput.customerId;
      if (opts.customer) {
        // One phone's first orders arriving together would both find no record and both insert it (READ COMMITTED):
        // the phone's lock makes them look one at a time, so the second finds the first's record.
        await lockInTx(tx, `customer-phone:${ctx.organizationId}:${phone}`);
        customerId = (await upsertCustomerByPhone(ctx, { name: opts.customer.name, phone: phone! }, tx)).id;
        hash = hashFor(customerId);
      }
      const order = await createOrderTx(ctx, { ...orderInput, customerId }, hash, tx);
      for (const item of items) await addOrderItem(ctx, order.id, item as AddItemInput, tx, { order, recompute: false });
      if (items.length) await recomputeTotals(tx, order.id);
      if (submit) await submitOrder(ctx, order.id, tx);
      const placed = await tx.order.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: order.id }, include: placedInclude });
      if (opts.afterCreate) await opts.afterCreate(tx, placed);
      return { ...placed, replayed: false };
    }, NEW_ORDER_TX);
  } catch (e) {
    if (data.idempotencyKey && (e as { code?: string })?.code === "P2002") {
      // The customer this attempt created rolled back with it; the winner's committed record is the one to compare.
      if (phone) hash = hashFor(await knownCustomerId());
      const prior = await replay();
      if (prior) return prior;
    }
    throw e;
  }
}
