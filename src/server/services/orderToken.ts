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
 *
 * Two numbering modes per outlet (Outlet.tokenMode; ORDER_TOKEN_NUMBERING_SPECIFICATION.md §8):
 *  - CYCLIC (default, 1–30): tokenRangeMin..tokenRangeMax in a loop. The cursor (ORDER_TOKEN_CYCLE counter: the last number issued)
 *    moves forward only; a number is HELD while its order is live (an ActiveToken row, unique per outlet) and is
 *    skipped until released. A number released early is not reissued before the cursor comes round to it. When every
 *    number is held, confirmation is refused (ConflictError): never a duplicate, never a number outside the range.
 *    Release: the order is cancelled or refunded, or it is paid AND every kitchen ticket is served or cancelled; or a
 *    manager releases it; or day close releases the tokens of that day's settled orders.
 *  - DAILY: 1, 2, 3 … per business day from the ORDER_TOKEN counter; a number is never reused.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { runInTx, type Tx } from "@/server/services/_workflow";
import { lockCounter, nextCounter, raiseCounter, setCounter } from "@/server/services/counters";
import { DEFAULT_TOKEN_RANGE, TOKEN_MODES, TOKEN_RANGE_PRESETS, formatToken, pickCyclicToken, tokenBusinessDate, tokenRangeProblem, type TokenMode } from "@/domain/token";
import { outletDayCalendar } from "@/server/services/businessDay";
import { type AccessContext, ConflictError, NotFoundError, ValidationError, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";

export type OrderToken = { token: string; tokenNo: number; tokenDate: string };

type Client = PrismaClient | Tx;

/** The cyclic cursor's counter row: kind ORDER_TOKEN_CYCLE, one continuous period per outlet. */
const CYCLE_KIND = "ORDER_TOKEN_CYCLE" as const;
const CYCLE_PERIOD = "ALL";
/** Statuses that end an order: its token is released whatever the kitchen did. */
const ENDED = ["CANCELLED", "REFUNDED"];
/** Statuses of a settled order (the money is done): a still-held token of one is stale once the food is out. */
const SETTLED = ["PAID", "CANCELLED", "REFUNDED"];

type OutletTokenConfig = { tokenPrefix: string | null; tokenMode: string; tokenRangeMin: number | null; tokenRangeMax: number | null };

/** The outlet's cyclic range when cyclic mode is on and the range is usable; null = daily numbering. */
function cyclicRange(o: OutletTokenConfig): { min: number; max: number } | null {
  if (o.tokenMode !== "CYCLIC" || o.tokenRangeMin == null || o.tokenRangeMax == null) return null;
  return tokenRangeProblem(o.tokenRangeMin, o.tokenRangeMax) ? null : { min: o.tokenRangeMin, max: o.tokenRangeMax };
}

const outletTokenSelect = { tokenPrefix: true, tokenMode: true, tokenRangeMin: true, tokenRangeMax: true } as const;

export async function assignOrderTokenTx(tx: Tx, orderId: string, at: Date = new Date()): Promise<OrderToken | null> {
  // tenant-scope: runs inside the confirming transaction of an order its caller already loaded and checked against the
  // caller's organization (kot.createKOTsForOrder, payment.settleOrderTx); every query below is scoped by its organization.
  const order = await tx.order.findUnique({ where: { id: orderId }, select: { organizationId: true, outletId: true, token: true, tokenNo: true, tokenDate: true } });
  if (!order) return null;
  if (order.tokenNo != null && order.token && order.tokenDate) return { token: order.token, tokenNo: order.tokenNo, tokenDate: order.tokenDate };
  const outlet = await tx.outlet.findUniqueOrThrow({ where: { id: order.outletId, organizationId: order.organizationId }, select: outletTokenSelect });
  const tokenDate = tokenBusinessDate(at, await outletDayCalendar(tx, order.outletId));
  const range = cyclicRange(outlet);
  if (range) return issueCyclicTx(tx, { id: orderId, organizationId: order.organizationId, outletId: order.outletId }, outlet.tokenPrefix, range, tokenDate, { onlyIfNone: true });
  const tokenNo = await nextCounter(tx, order.organizationId, order.outletId, "ORDER_TOKEN", tokenDate);
  const token = formatToken(outlet.tokenPrefix, tokenNo);
  // Compare-and-set: only an order without a token takes this one.
  const set = await tx.order.updateMany({ where: { id: orderId, organizationId: order.organizationId, tokenNo: null }, data: { tokenNo, tokenDate, token } });
  if (set.count === 1) return { token, tokenNo, tokenDate };
  const now = await tx.order.findUniqueOrThrow({ where: { id: orderId, organizationId: order.organizationId }, select: { token: true, tokenNo: true, tokenDate: true } });
  return now.token && now.tokenNo != null && now.tokenDate ? { token: now.token, tokenNo: now.tokenNo, tokenDate: now.tokenDate } : null;
}

/**
 * Issue a cyclic token: lock the cursor, skip held numbers, hold the chosen one (ActiveToken, unique per outlet), give
 * it to the order and move the cursor to it. `onlyIfNone`: first issue (compare-and-set on tokenNo IS NULL); without
 * it the order's released token is replaced (reacquireTokenTx).
 */
async function issueCyclicTx(
  tx: Tx,
  order: { id: string; organizationId: string; outletId: string },
  prefix: string | null,
  range: { min: number; max: number },
  tokenDate: string,
  opts: { onlyIfNone: boolean },
): Promise<OrderToken | null> {
  const last = await lockCounter(tx, order.organizationId, order.outletId, CYCLE_KIND, CYCLE_PERIOD);
  // Cursor at its start (the first cyclic token at this outlet, e.g. right after the upgrade, or after a range change
  // moved it): today's live orders that still carry an unheld daily number in the range hold it first, so no new order
  // repeats a number a guest is waiting with. Idempotent, and skipped on every other issue (no extra query).
  if (!last) await holdLiveDailyTokensTx(tx, order.outletId, order.organizationId, tokenDate, range);
  const held = new Set((await tx.activeToken.findMany({ where: { organizationId: order.organizationId, outletId: order.outletId }, select: { number: true } })).map((r) => r.number));
  const tokenNo = pickCyclicToken(range, last || null, held);
  if (tokenNo == null) throw new ConflictError(await exhaustedMessage(tx, order.organizationId, order.outletId, range));
  const reservation = await holdNumberTx(tx, order, tokenNo);
  const token = formatToken(prefix, tokenNo);
  const set = await tx.order.updateMany({
    where: { id: order.id, organizationId: order.organizationId, ...(opts.onlyIfNone ? { tokenNo: null } : {}) },
    data: { tokenNo, tokenDate, token, activeTokenId: reservation, tokenReleasedAt: null },
  });
  if (set.count !== 1) {
    // Another confirmation of the same order won (only possible across transactions): give the number back.
    await tx.activeToken.deleteMany({ where: { id: reservation, organizationId: order.organizationId } });
    const now = await tx.order.findUniqueOrThrow({ where: { id: order.id, organizationId: order.organizationId }, select: { token: true, tokenNo: true, tokenDate: true } });
    return now.token && now.tokenNo != null && now.tokenDate ? { token: now.token, tokenNo: now.tokenNo, tokenDate: now.tokenDate } : null;
  }
  await setCounter(tx, order.organizationId, order.outletId, CYCLE_KIND, CYCLE_PERIOD, tokenNo);
  return { token, tokenNo, tokenDate };
}

/** Hold a number for an order. The unique (outletId, number) is the last word: a race for the same number is a 409. */
async function holdNumberTx(tx: Tx, order: { organizationId: string; outletId: string }, number: number): Promise<string> {
  try {
    const row = await tx.activeToken.create({ data: { organizationId: order.organizationId, outletId: order.outletId, number } });
    return row.id;
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") throw new ConflictError(`Token ${number} was just given to another order; try again`);
    throw e;
  }
}

async function exhaustedMessage(tx: Tx, organizationId: string, outletId: string, range: { min: number; max: number }): Promise<string> {
  const settled = await tx.order.count({ where: { organizationId, outletId, activeTokenId: { not: null }, status: { in: SETTLED } } });
  const hint = settled > 0 ? ` ${settled} of them belong to settled orders: release them in Settings › Outlets › Order tokens.` : " Wait for an order to be served and paid, or widen the range.";
  return `All customer tokens ${range.min}–${range.max} are in use.${hint}`;
}

/**
 * Release the token an order holds (cyclic mode). The order keeps its label for receipts and reprints; the number is
 * free again once no other order (a split bill) holds it. The cursor never moves. Safe to repeat: false = nothing held.
 */
export async function releaseOrderTokenTx(tx: Tx, ctx: AccessContext, orderId: string, reason: string): Promise<boolean> {
  const order = await tx.order.findUnique({ where: { id: orderId, organizationId: ctx.organizationId }, select: { outletId: true, token: true, activeTokenId: true } });
  if (!order?.activeTokenId) return false;
  const reservation = order.activeTokenId;
  const moved = await tx.order.updateMany({ where: { id: orderId, organizationId: ctx.organizationId, activeTokenId: reservation }, data: { activeTokenId: null, tokenReleasedAt: new Date() } });
  if (moved.count !== 1) return false;
  const stillHeld = await tx.order.count({ where: { organizationId: ctx.organizationId, activeTokenId: reservation } });
  if (stillHeld === 0) await tx.activeToken.deleteMany({ where: { id: reservation, organizationId: ctx.organizationId } });
  await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, after: { tokenReleased: order.token, reason, numberFree: stillHeld === 0 } });
  return true;
}

/** Release when the order is over: cancelled / refunded, or paid with every kitchen ticket served or cancelled. */
export async function releaseIfCompleteTx(tx: Tx, ctx: AccessContext, orderId: string): Promise<boolean> {
  const order = await tx.order.findUnique({ where: { id: orderId, organizationId: ctx.organizationId }, select: { status: true, activeTokenId: true } });
  if (!order?.activeTokenId) return false;
  if (ENDED.includes(order.status)) return releaseOrderTokenTx(tx, ctx, orderId, order.status === "CANCELLED" ? "cancelled" : "refunded");
  if (order.status !== "PAID") return false;
  const cooking = await tx.kot.count({ where: { organizationId: ctx.organizationId, orderId, status: { notIn: ["SERVED", "CANCELLED"] } } });
  return cooking === 0 ? releaseOrderTokenTx(tx, ctx, orderId, "served and paid") : false;
}

/**
 * A released order that is sent to the kitchen again (a manager released it early, then more food was ordered): it
 * needs a held number again. Its own number if that is still free, else the next one from the cursor (audited). Never
 * a duplicate. No-op in daily mode, for an order that still holds its token, or one that never had one.
 */
export async function reacquireTokenTx(tx: Tx, ctx: AccessContext, orderId: string): Promise<OrderToken | null> {
  const order = await tx.order.findUnique({ where: { id: orderId, organizationId: ctx.organizationId }, select: { organizationId: true, outletId: true, status: true, token: true, tokenNo: true, tokenDate: true, activeTokenId: true, tokenReleasedAt: true } });
  if (!order || order.tokenNo == null || order.activeTokenId || !order.tokenReleasedAt || ENDED.includes(order.status)) return null;
  const outlet = await tx.outlet.findUniqueOrThrow({ where: { id: order.outletId, organizationId: order.organizationId }, select: outletTokenSelect });
  const range = cyclicRange(outlet);
  if (!range) return null;
  if (order.tokenNo >= range.min && order.tokenNo <= range.max && !(await tx.activeToken.findUnique({ where: { outletId_number: { outletId: order.outletId, number: order.tokenNo }, organizationId: order.organizationId } }))) {
    const reservation = await holdNumberTx(tx, order, order.tokenNo);
    await tx.order.update({ where: { id: orderId, organizationId: order.organizationId }, data: { activeTokenId: reservation, tokenReleasedAt: null } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, after: { tokenReacquired: order.token } });
    return { token: order.token!, tokenNo: order.tokenNo, tokenDate: order.tokenDate! };
  }
  const tokenDate = tokenBusinessDate(new Date(), await outletDayCalendar(tx, order.outletId));
  const issued = await issueCyclicTx(tx, { id: orderId, organizationId: order.organizationId, outletId: order.outletId }, outlet.tokenPrefix, range, tokenDate, { onlyIfNone: false });
  await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: orderId, outletId: order.outletId, before: { token: order.token }, after: { token: issued?.token, reason: "previous token was given to another order" } });
  return issued;
}

/**
 * Release the held tokens of settled orders (paid / cancelled / refunded) at an outlet: for kitchens that never mark
 * tickets served, so their numbers would otherwise stay held. `upToDate` (day close): only tokens issued on or before
 * that business date.
 */
export async function releaseSettledTokensTx(tx: Tx, ctx: AccessContext, outletId: string, reason: string, upToDate?: string): Promise<string[]> {
  const orders = await tx.order.findMany({
    where: { organizationId: ctx.organizationId, outletId, activeTokenId: { not: null }, status: { in: SETTLED }, ...(upToDate ? { tokenDate: { lte: upToDate } } : {}) },
    select: { id: true, token: true },
    orderBy: { tokenNo: "asc" },
  });
  const released: string[] = [];
  for (const o of orders) if (await releaseOrderTokenTx(tx, ctx, o.id, reason)) released.push(o.token ?? o.id);
  return released;
}

// ---------------------------------------------------------------- manager actions

export async function releaseOrderToken(ctx: AccessContext, orderId: string, input: { reason?: string } = {}, db: Client = prisma) {
  const reason = z.object({ reason: z.string().trim().max(200).optional() }).strict().parse(input).reason;
  return runInTx(db, async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId, organizationId: ctx.organizationId }, select: { organizationId: true, outletId: true, token: true, activeTokenId: true } });
    if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
    assertOutletAccess(ctx, order.outletId);
    assertCan(ctx, "order.cancel", order.outletId);
    if (!order.activeTokenId) throw new ValidationError(order.token ? `Token ${order.token} is not held` : "This order has no token");
    await releaseOrderTokenTx(tx, ctx, orderId, reason ? `released by staff: ${reason}` : "released by staff");
    return { orderId, released: order.token };
  });
}

export async function releaseSettledTokens(ctx: AccessContext, outletId: string, db: Client = prisma) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  return runInTx(db, async (tx) => {
    const outlet = await tx.outlet.findUnique({ where: { id: outletId, organizationId: ctx.organizationId }, select: { organizationId: true } });
    if (!outlet || outlet.organizationId !== ctx.organizationId) throw new NotFoundError("Outlet not found");
    return { released: await releaseSettledTokensTx(tx, ctx, outletId, "settled order released by staff") };
  });
}

// ---------------------------------------------------------------- settings

export type HeldToken = { number: number; since: string; orders: Array<{ id: string; token: string | null; status: string; createdAt: string }> };
export type TokenSettings = {
  mode: TokenMode;
  prefix: string | null;
  range: { min: number; max: number } | null;
  /** The token the next confirmed order would get (cyclic mode); null when every number is held or in daily mode. */
  next: number | null;
  held: HeldToken[];
  presets: ReadonlyArray<{ min: number; max: number }>;
  defaultRange: { min: number; max: number };
};

async function loadOutlet(db: Client, ctx: AccessContext, outletId: string) {
  const outlet = await db.outlet.findUnique({ where: { id: outletId, organizationId: ctx.organizationId }, select: { organizationId: true, ...outletTokenSelect } });
  if (!outlet || outlet.organizationId !== ctx.organizationId) throw new NotFoundError("Outlet not found");
  return outlet;
}

async function settingsOf(db: Client, outletId: string, outlet: OutletTokenConfig & { organizationId: string }): Promise<TokenSettings> {
  const organizationId = outlet.organizationId;
  const rows = await db.activeToken.findMany({ where: { organizationId, outletId }, orderBy: { number: "asc" } });
  const holders = rows.length ? await db.order.findMany({ where: { organizationId, activeTokenId: { in: rows.map((r) => r.id) } }, select: { id: true, token: true, status: true, createdAt: true, activeTokenId: true }, orderBy: { createdAt: "asc" } }) : [];
  const held = rows.map((r) => ({
    number: r.number,
    since: r.createdAt.toISOString(),
    orders: holders.filter((o) => o.activeTokenId === r.id).map((o) => ({ id: o.id, token: o.token, status: o.status, createdAt: o.createdAt.toISOString() })),
  }));
  const range = cyclicRange(outlet);
  let next: number | null = null;
  if (range) {
    const cursor = await db.invoiceSequence.findUnique({ where: { outletId_fiscalYear_kind: { outletId, fiscalYear: CYCLE_PERIOD, kind: CYCLE_KIND }, organizationId }, select: { lastNumber: true } });
    next = pickCyclicToken(range, cursor?.lastNumber || null, new Set(rows.map((r) => r.number)));
  }
  return {
    mode: outlet.tokenMode === "CYCLIC" ? "CYCLIC" : "DAILY",
    prefix: outlet.tokenPrefix,
    range: outlet.tokenRangeMin != null && outlet.tokenRangeMax != null ? { min: outlet.tokenRangeMin, max: outlet.tokenRangeMax } : null,
    next,
    held,
    presets: TOKEN_RANGE_PRESETS,
    defaultRange: DEFAULT_TOKEN_RANGE,
  };
}

export async function getTokenSettings(db: Client, ctx: AccessContext, outletId: string): Promise<TokenSettings> {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  return settingsOf(db, outletId, await loadOutlet(db, ctx, outletId));
}

const settingsSchema = z
  .object({
    mode: z.enum(TOKEN_MODES),
    min: z.number().int().optional(),
    max: z.number().int().optional(),
    /** Apply a smaller range although live orders hold numbers outside it (they stay valid until released). */
    confirmShrink: z.boolean().optional(),
  })
  .strict();

/**
 * Change how an outlet numbers tokens. Takes effect for the next confirmed order. Never releases a held token and never
 * resets the cursor (it only moves to the range start when it now lies outside the range).
 *  - CYCLIC: range from the input, else the current one, else 1–30. A range that leaves held numbers outside it needs
 *    `confirmShrink` (409 lists them). Switching from DAILY holds the numbers of today's live orders that fall inside
 *    the range, so a new order never repeats a number a guest is still waiting with.
 *  - DAILY: today's daily counter is raised to the highest token issued today, so no number is issued twice today.
 */
export async function updateTokenSettings(ctx: AccessContext, outletId: string, input: z.input<typeof settingsSchema>, db: Client = prisma) {
  const data = settingsSchema.parse(input);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  return runInTx(db, async (tx) => {
    const outlet = await loadOutlet(tx, ctx, outletId);
    const tokenDate = tokenBusinessDate(new Date(), await outletDayCalendar(tx, outletId));
    const before = { mode: outlet.tokenMode, min: outlet.tokenRangeMin, max: outlet.tokenRangeMax };
    if (data.mode === "CYCLIC") {
      const min = data.min ?? outlet.tokenRangeMin ?? DEFAULT_TOKEN_RANGE.min;
      const max = data.max ?? outlet.tokenRangeMax ?? DEFAULT_TOKEN_RANGE.max;
      const problem = tokenRangeProblem(min, max);
      if (problem) throw new ValidationError(problem);
      const outside = (await tx.activeToken.findMany({ where: { organizationId: outlet.organizationId, outletId, OR: [{ number: { lt: min } }, { number: { gt: max } }] }, select: { number: true }, orderBy: { number: "asc" } })).map((r) => r.number);
      if (outside.length && !data.confirmShrink) {
        throw new ConflictError(`Tokens ${outside.join(", ")} are in use outside ${min}–${max}. Confirm to apply the new range: those orders keep their tokens until they are released, and those numbers are not issued again.`);
      }
      if (outlet.tokenMode !== "CYCLIC") await holdLiveDailyTokensTx(tx, outletId, outlet.organizationId, tokenDate, { min, max });
      // Cursor outside the new range: start the next loop at min (the cursor is otherwise kept).
      const cursor = await tx.invoiceSequence.findUnique({ where: { outletId_fiscalYear_kind: { outletId, fiscalYear: CYCLE_PERIOD, kind: CYCLE_KIND }, organizationId: outlet.organizationId } });
      if (cursor && (cursor.lastNumber < min || cursor.lastNumber > max)) await tx.invoiceSequence.update({ where: { id: cursor.id, organizationId: outlet.organizationId }, data: { lastNumber: 0 } });
      await tx.outlet.update({ where: { id: outletId, organizationId: outlet.organizationId }, data: { tokenMode: "CYCLIC", tokenRangeMin: min, tokenRangeMax: max } });
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Outlet", entityId: outletId, outletId, before: { tokens: before }, after: { tokens: { mode: "CYCLIC", min, max }, ...(outside.length ? { heldOutsideRange: outside } : {}) } });
    } else {
      if (data.min !== undefined || data.max !== undefined) throw new ValidationError("Daily tokens have no range");
      const top = await tx.order.aggregate({ where: { organizationId: outlet.organizationId, outletId, tokenDate }, _max: { tokenNo: true } });
      if (top._max.tokenNo) await raiseCounter(tx, outlet.organizationId, outletId, "ORDER_TOKEN", tokenDate, top._max.tokenNo);
      // The range is kept so switching back restores it; held numbers stay held until their orders are released.
      await tx.outlet.update({ where: { id: outletId, organizationId: outlet.organizationId }, data: { tokenMode: "DAILY" } });
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Outlet", entityId: outletId, outletId, before: { tokens: before }, after: { tokens: { mode: "DAILY" } } });
    }
    return settingsOf(tx, outletId, await loadOutlet(tx, ctx, outletId));
  });
}

/** Switching to cyclic: today's live orders whose daily number lies in the range hold it (split bills share it). */
async function holdLiveDailyTokensTx(tx: Tx, outletId: string, organizationId: string, tokenDate: string, range: { min: number; max: number }) {
  const live = await tx.order.findMany({
    // Never released (tokenReleasedAt null): a number a manager or the lifecycle released is not taken back here.
    where: { organizationId, outletId, tokenDate, tokenNo: { gte: range.min, lte: range.max }, activeTokenId: null, tokenReleasedAt: null, status: { notIn: ENDED } },
    select: { id: true, tokenNo: true, status: true, kots: { select: { status: true } } },
  });
  const byNumber = new Map<number, string>();
  for (const o of live) {
    // Paid with every ticket out: already over, nothing to hold.
    if (o.status === "PAID" && o.kots.every((k) => k.status === "SERVED" || k.status === "CANCELLED")) continue;
    const n = o.tokenNo!;
    let reservation = byNumber.get(n) ?? (await tx.activeToken.findUnique({ where: { outletId_number: { outletId, number: n }, organizationId } }))?.id;
    if (!reservation) reservation = (await tx.activeToken.create({ data: { organizationId, outletId, number: n } })).id;
    byNumber.set(n, reservation);
    await tx.order.update({ where: { id: o.id, organizationId }, data: { activeTokenId: reservation } });
  }
}
