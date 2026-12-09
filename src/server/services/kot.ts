/**
 * KOT / KDS domain service.
 *
 * When an order is submitted, its items are grouped by preparation station and
 * a KOT is produced per station. KDS status changes follow KOT_TRANSITIONS.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import { KOTStatus, KOT_TRANSITIONS, canTransition, isKotRecall } from "@/constants/enums";
import { prisma } from "@/server/db/client";
import { runInTx } from "@/server/services/_workflow";
import { type AccessContext, ConflictError, ValidationError, NotFoundError, assertOutletAccess } from "@/server/db/scope";
import { assertCan, can } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { createNotificationTx } from "@/server/services/notifications";
import { runAfterCommit, isRootClient } from "@/server/services/afterCommit";
import { assertKitchenReleasableTx } from "@/server/services/kitchenGate";
import { nextCounter, KOT_PERIOD } from "@/server/services/counters";
import { assignOrderTokenTx, reacquireTokenTx, releaseIfCompleteTx } from "@/server/services/orderToken";
import { signalKitchen } from "@/server/services/kitchenEvents";

type Tx = Prisma.TransactionClient;
type Client = PrismaClient | Tx;

// Transactions: shared runInTx (Serializable + bounded retry) from _workflow.ts.

/**
 * Next KOT number: the outlet's own KOT counter (counters.ts), one continuous series per outlet.
 *
 * History: max(number) + 1 read inside the SERIALIZABLE order transaction made every concurrent kitchen order at an
 * outlet conflict with every other one on PostgreSQL (P2034; 15/20 concurrent placements failed). A server-wide
 * sequence fixed that but numbered every outlet of every restaurant on the server from one series (ACC-D3). The
 * counter row is per outlet and takes no predicate lock: concurrent placements (READ COMMITTED) wait on the row lock
 * in turn.
 */
export async function nextKotNumber(tx: Tx, outletId: string, organizationId?: string): Promise<number> {
  const org = organizationId ?? (await tx.outlet.findUniqueOrThrow({ where: { id: outletId }, select: { organizationId: true } })).organizationId;
  return nextCounter(tx, org, outletId, "KOT", KOT_PERIOD);
}

/**
 * The round of the next kitchen send of an order (Kot.round; V6 3b): one more than the order's highest round. Two
 * sends of one order cannot both take the same round: order changes hold the order's lock (orderTx: lockKey
 * "order:<id>"), a new order is created in the same transaction, and the prepaid release (payment.verifyPayment) runs
 * SERIALIZABLE, where a concurrent send that read the same tickets is a serialization failure that runInTx retries
 * (SQLite: one writer at a time). It is derived from the tickets themselves, so a send that rolls back leaves nothing
 * to skip. Tickets made before the column existed have no round: an order that has any counts as
 * already sent once, so its next send is an add-on (round >= 2), never printed as a new order.
 */
export async function nextKotRoundTx(tx: Tx, orderId: string): Promise<number> {
  const [top, legacy] = await Promise.all([
    // tenant-scope: tickets of the order the caller loaded and checked
    tx.kot.aggregate({ where: { orderId }, _max: { round: true } }),
    // tenant-scope: tickets of the order the caller loaded and checked
    tx.kot.count({ where: { orderId, round: null } }),
  ]);
  return Math.max(top._max.round ?? 0, legacy > 0 ? 1 : 0) + 1;
}

/**
 * Create one KOT per station for the order's items. Idempotent-ish: skips items already on a KOT.
 * The single place kitchen tickets are made, so the online-payment gate for guest QR orders
 * (kitchenGate.ts) is enforced here for every caller.
 */
export async function createKOTsForOrder(tx: Tx, ctx: AccessContext, orderId: string) {
  const order = await tx.order.findUnique({ where: { id: orderId }, include: { items: { include: { kotItems: true } } } });
  if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");

  // Charge lines (services/orderCharges.ts) are never cooked.
  const pending = order.items.filter((it) => it.kotItems.length === 0 && it.kind !== "CHARGE");
  if (pending.length === 0) return [];
  await assertKitchenReleasableTx(tx, order);
  // Confirmation: the order's customer token is issued with its first kitchen ticket (kept for later rounds).
  await assignOrderTokenTx(tx, orderId);
  // Cyclic tokens: an order whose token was released early and now sends more food holds a number again.
  await reacquireTokenTx(tx, ctx, orderId);

  const byStation = new Map<string, typeof pending>();
  for (const it of pending) {
    const st = it.station || "KITCHEN";
    if (!byStation.has(st)) byStation.set(st, []);
    byStation.get(st)!.push(it);
  }

  // One send = one round: every station ticket of this call carries the same round.
  const round = await nextKotRoundTx(tx, orderId);
  const created = [];
  for (const [stationName, items] of byStation) {
    const stationRec = await tx.kitchenStation.findFirst({ where: { organizationId: ctx.organizationId, outletId: order.outletId, name: stationName } });
    const number = await nextKotNumber(tx, order.outletId, order.organizationId);
    // createdAt from the same clock as the lifecycle stamps (updateKOTStatus), not the Prisma
    // engine's @default(now()): on Windows the two differ by milliseconds and a ticket could
    // look accepted before it was created.
    const now = new Date();
    const kot = await tx.kot.create({
      data: {
        organizationId: ctx.organizationId,
        outletId: order.outletId,
        orderId,
        stationId: stationRec?.id,
        number,
        round,
        status: "NEW",
        createdAt: now,
        printedAt: now,
        items: { create: items.map((it) => ({ orderItemId: it.id, name: it.name, qty: it.qty, status: "NEW" })) },
      },
    });
    created.push(kot);
  }
  // Open kitchen boards read again (roadmap G-13; the signal is delayed until after this transaction commits).
  if (created.length) signalKitchen(order.outletId);
  return created;
}

/**
 * Lifecycle stamp written by the transition that reaches each state. Forward moves are linear
 * (NEW -> ACCEPTED -> PREPARING -> READY -> SERVED), so each stamp has exactly one forward
 * transition that can set it. CANCELLED carries no stamp. The one backward move, the recall
 * READY -> PREPARING, clears readyAt (the food was not ready), so the next READY stamps the
 * real moment; acceptedAt and startedAt are kept.
 */
export const KOT_STAMP: Partial<Record<KOTStatus, "acceptedAt" | "startedAt" | "readyAt" | "servedAt">> = {
  ACCEPTED: "acceptedAt",
  PREPARING: "startedAt",
  READY: "readyAt",
  SERVED: "servedAt",
};

/**
 * What floor staff read in the "Order ready" notification: where the food goes (table, or the order's channel), its
 * token when the outlet uses tokens, and the short order reference printed on the bill. Never the database id, which
 * tells a waiter nothing (same rule as the anomaly messages, OBS-V6-02). The reference keeps the text unique per
 * order, which the notification's dedupe relies on.
 */
const CHANNEL_LABEL: Record<string, string> = { DINE_IN: "Dine-in", TAKEAWAY: "Takeaway", DELIVERY: "Delivery", QR: "QR order" };
export async function orderReadyBody(tx: Tx, organizationId: string, orderId: string): Promise<string> {
  const o = await tx.order.findFirst({ where: { id: orderId, organizationId }, select: { channel: true, token: true, table: { select: { code: true } } } });
  const where = o?.table ? `Table ${o.table.code}` : o ? (CHANNEL_LABEL[o.channel] ?? "Order") : "Order";
  return [where, o?.token ? `Token ${o.token}` : null, `order #${orderId.slice(-6).toUpperCase()}`].filter(Boolean).join(" · ");
}

/**
 * KDS status change (audited). When every live KOT of an order is READY, an
 * ORDER_READY notification is raised for the outlet (deduplicated).
 *
 * The transition's stamp (KOT_STAMP) is set with the status, in the same
 * statement, from the server clock (stored as UTC), and only when still empty:
 * a retried or duplicate request never overwrites it, a refused transition
 * never writes it. The write is a compare-and-set on the status that was read,
 * so two concurrent requests cannot both apply the move.
 *
 * Recall (READY -> PREPARING, kitchen only): a ticket marked ready by mistake goes back to the
 * "In progress" column. readyAt is cleared so that measured prep times use the real ready moment,
 * and the audit row keeps the discarded stamp. A guest message or floor notification already sent
 * for the first "ready" is not withdrawn; neither is sent a second time (both are deduplicated).
 */
export async function updateKOTStatus(ctx: AccessContext, kotId: string, to: KOTStatus, db: Client = prisma) {
  KOTStatus.zod.parse(to);
  let orderReady: string | null = null;
  let cancelledOrder: string | null = null;
  const updated = await runInTx(db, async (tx) => {
    const kot = await tx.kot.findUnique({ where: { id: kotId } });
    if (!kot || kot.organizationId !== ctx.organizationId) throw new NotFoundError("KOT not found");
    assertOutletAccess(ctx, kot.outletId);
    // Floor staff (kot.serve) may only hand over READY food; every other move is the kitchen's (kot.update).
    if (!(to === "SERVED" && can(ctx, "kot.serve", kot.outletId))) assertCan(ctx, "kot.update", kot.outletId);
    // A repeated tap / a second KDS screen asking for the state the ticket is
    // already in is a no-op (no second audit row or notification), not an error.
    if (kot.status === to) return kot;
    if (!canTransition(KOT_TRANSITIONS, kot.status as KOTStatus, to)) {
      throw new ValidationError(`Cannot move KOT from ${kot.status} to ${to}`);
    }
    // The moment each stage was reached: what the measured prep times and the late-ticket alerts are built from.
    const stamp = KOT_STAMP[to];
    const recall = isKotRecall(kot.status, to);
    const moved = await tx.kot.updateMany({
      where: { organizationId: ctx.organizationId, id: kotId, status: kot.status },
      data: { status: to, ...(stamp && kot[stamp] === null ? { [stamp]: new Date() } : {}), ...(recall ? { readyAt: null } : {}) },
    });
    if (moved.count !== 1) {
      // Another request moved the ticket between our read and this write.
      const now = await tx.kot.findUnique({ where: { organizationId: ctx.organizationId, id: kotId } });
      if (now?.status === to) return now; // the same move already happened: no-op, as above
      throw new ConflictError(`KOT changed to ${now?.status ?? "deleted"} while moving it to ${to}; refresh and try again`);
    }
    const updated = await tx.kot.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: kotId } });
    // A dish cancelled on its own (orders.cancelSentItem) stays cancelled whatever the ticket does next.
    await tx.kotItem.updateMany({ where: { kotId, status: { not: "CANCELLED" } }, data: { status: to } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Kot", entityId: kotId, outletId: kot.outletId, before: recall ? { status: kot.status, readyAt: kot.readyAt?.toISOString() ?? null } : { status: kot.status }, after: recall ? { status: to, recalled: true } : { status: to } });
    if (to === "CANCELLED") cancelledOrder = kot.orderId;
    // Cyclic tokens: the last ticket of a paid order served (or cancelled) frees its token.
    if (to === "SERVED" || to === "CANCELLED") await releaseIfCompleteTx(tx, ctx, kot.orderId);
    if (to === "READY") {
      const pending = await tx.kot.count({ where: { organizationId: ctx.organizationId, orderId: kot.orderId, status: { notIn: ["READY", "SERVED", "CANCELLED"] } } });
      if (pending === 0) {
        await createNotificationTx(tx, ctx, { outletId: kot.outletId, type: "ORDER_READY", title: "Order ready", body: await orderReadyBody(tx, ctx.organizationId, kot.orderId), dedupeWindowMinutes: 60 });
        orderReady = kot.orderId;
      }
    }
    return updated;
  });
  // Guest / platform notifications only after the commit (and only for the call that made the order ready).
  const readyOrder = orderReady as string | null;
  if (readyOrder && isRootClient(db)) runAfterCommit("order-ready", async () => (await import("@/server/services/integrationHooks")).afterOrderReady(ctx, readyOrder));
  // A ticket the kitchen printer already printed gets a VOID slip (V6 3b), after the commit.
  const voidedOrder = cancelledOrder as string | null;
  if (voidedOrder && isRootClient(db)) runAfterCommit("kots-cancelled", async () => (await import("@/server/services/integrationHooks")).afterKotsCancelled(ctx, voidedOrder));
  signalKitchen(updated.outletId);
  return updated;
}

/**
 * Item-level completion on the KDS (roadmap G-11). While a ticket is being prepared (PREPARING) the kitchen ticks each
 * dish when it is done (KotItem READY) or unticks it (back to PREPARING); a cancelled dish is never ticked and does not
 * count. Ticking the last live dish makes the ticket READY through updateKOTStatus, called after this change has
 * committed and on the caller's client, so the stamp, audit row, "Order ready" alert and guest message are exactly
 * those of a whole-ticket "Ready" (inside a transaction its after-commit messages would silently never fire); two cooks
 * ticking the last two dishes at once are settled by its compare-and-set. Before a ticket is started, or once it is
 * ready, the whole-ticket actions apply (Start, Not ready).
 */
export async function setKotItemDone(ctx: AccessContext, kotId: string, kotItemId: string, done: boolean, db: Client = prisma) {
  const to = done ? "READY" : "PREPARING";
  const { remaining, outletId } = await runInTx(db, async (tx) => {
    const item = await tx.kotItem.findFirst({ where: { id: kotItemId, kotId, kot: { organizationId: ctx.organizationId } }, select: { status: true, name: true, kot: { select: { number: true, status: true, outletId: true } } } });
    if (!item) throw new NotFoundError("Dish not found on this ticket");
    assertOutletAccess(ctx, item.kot.outletId);
    assertCan(ctx, "kot.update", item.kot.outletId);
    if (item.status === "CANCELLED") throw new ValidationError(`${item.name} was cancelled on this ticket`);
    if (item.kot.status !== "PREPARING") throw new ValidationError(`Dishes are ticked while KOT ${item.kot.number} is being prepared (it is ${item.kot.status.toLowerCase()})`);
    if (item.status !== to) {
      const moved = await tx.kotItem.updateMany({ where: { id: kotItemId, status: item.status }, data: { status: to } });
      if (moved.count !== 1) {
        const now = await tx.kotItem.findFirst({ where: { id: kotItemId, kotId }, select: { status: true } });
        if (now?.status !== to) throw new ConflictError(`${item.name} changed while ticking it; refresh and try again`);
      } else {
        await writeAudit(tx, ctx, { action: "UPDATE", entityType: "KotItem", entityId: kotItemId, outletId: item.kot.outletId, before: { status: item.status }, after: { status: to, kotId } });
      }
    }
    return { remaining: await tx.kotItem.count({ where: { kotId, status: { notIn: ["READY", "CANCELLED"] } } }), outletId: item.kot.outletId };
  });
  signalKitchen(outletId);
  // The last dish is done: the whole ticket is ready.
  const ticket = done && remaining === 0 ? await updateKOTStatus(ctx, kotId, "READY", db) : await db.kot.findFirstOrThrow({ where: { id: kotId, organizationId: ctx.organizationId, outletId } });
  return { kotId, kotItemId, itemStatus: to, ticketStatus: ticket.status, remaining };
}

/** Tickets the kitchen may ask a manager about: still waiting or being cooked. */
const LATE_ALERT_STATUSES: readonly string[] = ["NEW", "ACCEPTED", "PREPARING"];

/**
 * "Tell the manager" on a late KDS ticket (roadmap G-12): an in-app alert (KITCHEN_LATE) for the outlet's managers, who
 * see it with order.cancel. The title names the ticket, so repeated taps within 30 minutes add nothing while the first
 * alert is unread: a worried cook cannot flood the alert list. Only a ticket still being prepared can be escalated.
 */
export async function alertManagerLateTicket(ctx: AccessContext, kotId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const kot = await tx.kot.findFirst({ where: { id: kotId, organizationId: ctx.organizationId }, select: { number: true, status: true, outletId: true, orderId: true } });
    if (!kot) throw new NotFoundError("KOT not found");
    assertOutletAccess(ctx, kot.outletId);
    assertCan(ctx, "kot.update", kot.outletId);
    if (!LATE_ALERT_STATUSES.includes(kot.status)) throw new ValidationError(`KOT ${kot.number} is no longer being prepared, so there is nothing to tell the manager`);
    const where = await orderReadyBody(tx, ctx.organizationId, kot.orderId);
    const r = await createNotificationTx(tx, ctx, { outletId: kot.outletId, type: "KITCHEN_LATE", title: `Kitchen: KOT ${kot.number} is running late`, body: `${where}. The kitchen asked for a manager.`, dedupeWindowMinutes: 30 });
    return { told: true, alreadyTold: r.deduplicated };
  });
}

/** Dashboard KPI: live ticket total + ready count without loading ticket payloads. */
export async function kitchenTicketCounts(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "kot.view", outletId);
  const rows = await db.kot.groupBy({
    by: ["status"],
    where: { organizationId: ctx.organizationId, outletId, status: { in: ["NEW", "ACCEPTED", "PREPARING", "READY"] } },
    _count: { _all: true },
  });
  let total = 0;
  let ready = 0;
  for (const r of rows) {
    total += r._count._all;
    if (r.status === "READY") ready = r._count._all;
  }
  return { total, ready };
}

/**
 * Tickets still to cook per station (UX plan §5: station tabs with counts): NEW, ACCEPTED and PREPARING, so a cook sees
 * at a glance how much waits at each station; READY food is the pass's, not a station's. "none" = tickets with no station.
 */
export async function kitchenStationCounts(db: PrismaClient, ctx: AccessContext, outletId: string): Promise<{ total: number; byStation: Record<string, number> }> {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "kot.view", outletId);
  const rows = await db.kot.groupBy({
    by: ["stationId"],
    where: { organizationId: ctx.organizationId, outletId, status: { in: ["NEW", "ACCEPTED", "PREPARING"] } },
    _count: { _all: true },
  });
  const byStation: Record<string, number> = {};
  let total = 0;
  for (const r of rows) {
    byStation[r.stationId ?? "none"] = r._count._all;
    total += r._count._all;
  }
  return { total, byStation };
}

/** Most live tickets a KDS board loads. */
export const KDS_MAX_TICKETS = 200;

/**
 * Active tickets for a station/outlet (KDS board), oldest first. When more
 * than KDS_MAX_TICKETS are live, the NEWEST ones are kept: tickets nobody
 * bumped for hours (a kitchen working from printed KOTs) must never push a
 * just-fired order off the screen.
 */
export async function listKOTs(db: PrismaClient, ctx: AccessContext, filter: { outletId: string; stationId?: string; status?: KOTStatus[] }) {
  assertOutletAccess(ctx, filter.outletId);
  assertCan(ctx, "kot.view", filter.outletId);
  const rows = await db.kot.findMany({
    where: { organizationId: ctx.organizationId, outletId: filter.outletId, status: { in: filter.status ?? ["NEW", "ACCEPTED", "PREPARING", "READY"] }, ...(filter.stationId ? { stationId: filter.stationId } : {}) },
    orderBy: [{ createdAt: "desc" }, { number: "desc" }],
    take: KDS_MAX_TICKETS,
    include: {
      station: { select: { id: true, name: true } },
      order: { select: { id: true, channel: true, source: true, covers: true, notes: true, createdAt: true, paidAt: true, token: true, table: { select: { code: true } } } },
      items: { include: { orderItem: { select: { menuItemId: true, notes: true, modifiers: { select: { name: true } }, menuItem: { select: { allergens: true } } } } } },
    },
  });
  return rows.reverse(); // the board reads oldest first
}

export async function listStations(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "kot.view", outletId);
  return db.kitchenStation.findMany({ where: { organizationId: ctx.organizationId, outletId, active: true }, orderBy: { name: "asc" }, select: { id: true, name: true, kind: true } });
}

export async function routeKOTToStation(ctx: AccessContext, kotId: string, stationId: string, db: Client = prisma) {
  const kot = await db.kot.findUnique({ where: { id: kotId } });
  if (!kot || kot.organizationId !== ctx.organizationId) throw new NotFoundError("KOT not found");
  assertCan(ctx, "kot.update", kot.outletId);
  const station = await db.kitchenStation.findUnique({ where: { organizationId: ctx.organizationId, id: stationId } });
  if (!station || station.outletId !== kot.outletId) throw new ValidationError("Station not in this outlet");
  const moved = await db.kot.update({ where: { organizationId: ctx.organizationId, id: kotId }, data: { stationId } });
  signalKitchen(kot.outletId);
  return moved;
}
