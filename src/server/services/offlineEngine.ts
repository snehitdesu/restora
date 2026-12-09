/**
 * rc.10 offline billing, slices 4-6 (docs/rc10-offline-billing-plan.md §3.2-3.4): the COUNTER side. This runs inside
 * the counter's own RESTORA engine (the desktop's local server started with AHAROS_OFFLINE_COUNTER=1 on its own
 * offline database, never a local-mode restaurant's database). Only the desktop main process calls it, through
 * /api/desktop/offline-engine with the per-launch desktop token.
 *
 *  - importSnapshot: upsert the cloud's snapshot (services/offlineSnapshot.ts) by row id, keeping only the columns this
 *    engine's schema knows. The outlet's invoice series becomes the counter's (CT1), so the ordinary billing code issues
 *    CT1/2627/0000N; the local INVOICE counter never goes below the cloud's last number, and never moves back.
 *  - openOfflineSession: a session for the person who was signed in on the counter when the internet dropped.
 *  - buildOutbox / nextOutbox / recordOutboxResult: every PAID or CANCELLED offline order becomes one frozen
 *    OFFLINE_ORDER operation (SyncOperation, id = the operation id the cloud deduplicates on). Paid bills go strictly in
 *    invoice order; the first refused one halts the paid queue (cancelled bills, which carry no number, keep going).
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { Prisma, type PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ConflictError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { businessDayRange } from "@/domain/time";
import { outletDayCalendar } from "@/server/services/businessDay";
import { createSession } from "@/server/auth/session";
import { desktopSync } from "@/server/sync/desktopDb"; // SyncOperation is a desktop-only table: the hosted PostgreSQL client has no such model
import { num } from "@/domain/money";
import { SNAPSHOT_TABLES, type OfflineSnapshot, type SnapshotTable } from "@/server/services/offlineSnapshot";
import type { OfflineOrderInput } from "@/server/services/offlineOrders";

export const OFFLINE_COUNTER_FLAG = "AHAROS_OFFLINE_COUNTER";
export const isOfflineCounter = () => process.env[OFFLINE_COUNTER_FLAG] === "1";
export const OUTBOX_ACTION = "OFFLINE_ORDER";

// ---------------- the offline window (end of business day) ----------------

/** The desktop writes `{ offlineSince, billUntil }` here when it switches to offline billing (AHAROS_OFFLINE_STATE_FILE). */
export type OfflineState = { offlineSince: string | null; billUntil: string | null };

export function readOfflineState(): OfflineState {
  const file = process.env.AHAROS_OFFLINE_STATE_FILE;
  try {
    if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8")) as OfflineState;
  } catch {
    /* unreadable: treated as no window */
  }
  return { offlineSince: null, billUntil: null };
}

/** In offline-counter mode, new orders stop at the end of the business day the counter went offline in. */
export function assertMayBillOffline(now: Date = new Date()): void {
  if (!isOfflineCounter()) return;
  const s = readOfflineState();
  if (s.billUntil && now.getTime() >= Date.parse(s.billUntil)) {
    throw new ConflictError("Offline billing has stopped for today. Connect to the internet to send today's bills before starting tomorrow.");
  }
}

// ---------------- snapshot import ----------------

const MODEL_NAME: Record<SnapshotTable, Prisma.ModelName> = {
  organization: "Organization", outlet: "Outlet", outletDayRule: "OutletDayRule", user: "User", membership: "Membership", rolePermissionOverride: "RolePermissionOverride",
  department: "Department", kitchenStation: "KitchenStation", menuCategory: "MenuCategory", menuItem: "MenuItem", menuItemVariant: "MenuItemVariant",
  modifierGroup: "ModifierGroup", modifierOption: "ModifierOption", menuItemModifierGroup: "MenuItemModifierGroup", outletMenuItem: "OutletMenuItem",
  floor: "Floor", restaurantTable: "RestaurantTable", outletCharge: "OutletCharge", printer: "Printer", receiptTemplateVersion: "ReceiptTemplateVersion", receiptTemplate: "ReceiptTemplate",
};

/** The scalar columns this engine's schema has for a model, and which of them are dates. */
function columnsOf(model: Prisma.ModelName): { names: Set<string>; dates: Set<string> } {
  const m = Prisma.dmmf.datamodel.models.find((x) => x.name === model);
  if (!m) throw new Error(`Unknown model ${model}`);
  const scalars = m.fields.filter((f) => f.kind === "scalar" || f.kind === "enum");
  return { names: new Set(scalars.map((f) => f.name)), dates: new Set(scalars.filter((f) => f.type === "DateTime").map((f) => f.name)) };
}

function shape(model: Prisma.ModelName, row: Record<string, unknown>): Record<string, unknown> {
  const { names, dates } = columnsOf(model);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (!names.has(k)) continue; // a column this (older) engine does not have
    out[k] = dates.has(k) && typeof v === "string" ? new Date(v) : v;
  }
  return out;
}

type Delegate = { upsert(args: { where: { id: string }; create: Record<string, unknown>; update: Record<string, unknown> }): Promise<unknown> };

export async function importSnapshot(snapshot: OfflineSnapshot, db: PrismaClient = prisma): Promise<{ rows: number; invoiceLastNumber: number }> {
  if (snapshot?.version !== 1 || !snapshot.counter?.series || !snapshot.tables) throw new ValidationError("Not an offline snapshot");
  const { counter } = snapshot;
  let rows = 0;
  const lastNumber = await db.$transaction(async (tx) => {
    for (const table of SNAPSHOT_TABLES) {
      const model = MODEL_NAME[table];
      const delegate = (tx as unknown as Record<string, Delegate>)[table];
      for (const raw of snapshot.tables[table] ?? []) {
        let row = shape(model, raw);
        if (table === "outlet" && row.id === counter.outletId) row = { ...row, invoiceSeries: counter.series, tokenPrefix: counter.series.slice(0, 4) };
        if (typeof row.id !== "string") continue;
        await delegate.upsert({ where: { id: row.id }, create: row, update: row });
        rows++;
      }
    }
    // Dishes removed from the cloud menu are not offered offline (kept, for the bills that already have them).
    const ids = (snapshot.tables.menuItem ?? []).map((r) => String(r.id));
    await tx.menuItem.updateMany({ where: { organizationId: counter.organizationId, id: { notIn: ids } }, data: { active: false } });

    // The counter's invoice numbers: never below the cloud's last number, never back down.
    const local = await tx.invoiceSequence.findFirst({ where: { organizationId: counter.organizationId, outletId: counter.outletId, fiscalYear: snapshot.invoice.fiscalYear, kind: "INVOICE" } });
    const last = Math.max(local?.lastNumber ?? 0, snapshot.invoice.lastNumber);
    if (local) {
      if (last !== local.lastNumber) await tx.invoiceSequence.updateMany({ where: { id: local.id, organizationId: counter.organizationId }, data: { lastNumber: last } });
    } else {
      await tx.invoiceSequence.create({ data: { organizationId: counter.organizationId, outletId: counter.outletId, fiscalYear: snapshot.invoice.fiscalYear, kind: "INVOICE", lastNumber: last } });
    }
    return last;
  }, { timeout: 120_000 });
  return { rows, invoiceLastNumber: lastNumber };
}

// ---------------- the person signed in when the internet dropped ----------------

export async function openOfflineSession(organizationId: string, userId: string, db: PrismaClient = prisma) {
  const user = await db.user.findFirst({ where: { id: userId, organizationId }, select: { id: true, active: true } });
  if (!user?.active) throw new ConflictError("That person is not on this counter's staff list; they must sign in while online first");
  return createSession(db, userId, { userAgent: "RESTORA offline counter" }, { authMethod: "OFFLINE", ttlSeconds: 36 * 3600 });
}

// ---------------- the outbox ----------------

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : undefined);

/** One frozen OFFLINE_ORDER payload from a finished local order. */
async function payloadOf(db: PrismaClient, organizationId: string, orderId: string, opId: string): Promise<OfflineOrderInput> {
  const o = await db.order.findFirstOrThrow({ where: { id: orderId, organizationId }, include: { items: { include: { modifiers: true } }, payments: true, kots: true } });
  const user = o.createdById ? await db.user.findFirst({ where: { id: o.createdById, organizationId }, select: { id: true, name: true } }) : null;
  const discountAudit = Number(o.discount) > 0
    ? await db.auditLog.findFirst({ where: { organizationId, entityType: "Order", entityId: o.id, action: "UPDATE", after: { contains: "\"reason\"" } }, orderBy: { createdAt: "desc" } })
    : null;
  const discountMeta = discountAudit?.after ? (JSON.parse(discountAudit.after) as { reason?: string; note?: string | null }) : {};
  // cancelOrder writes a VOID audit row with the reason (services/orders.ts).
  const cancelAudit = o.status === "CANCELLED" ? await db.auditLog.findFirst({ where: { organizationId, entityType: "Order", entityId: o.id, action: "VOID" }, orderBy: { createdAt: "desc" } }) : null;
  const series = (await db.outlet.findFirst({ where: { id: o.outletId, organizationId }, select: { invoiceSeries: true } }))?.invoiceSeries ?? "K";
  const cancelReason = cancelAudit?.after ? ((JSON.parse(cancelAudit.after) as { reason?: string }).reason ?? "cancelled at the counter") : "cancelled at the counter";
  const success = o.payments.filter((p) => p.status === "SUCCESS");
  return {
    opId, orderId: o.id, channel: o.channel === "DINE_IN" ? "DINE_IN" : "TAKEAWAY", status: o.status === "PAID" ? "PAID" : "CANCELLED",
    createdAt: o.createdAt.toISOString(), billedAt: iso(o.billedAt), paidAt: o.status === "PAID" ? iso(o.paidAt) : undefined,
    cancelledAt: o.status === "CANCELLED" ? iso(o.updatedAt) : undefined, cancelReason: o.status === "CANCELLED" ? cancelReason.trim().slice(0, 500).padEnd(3, ".") : undefined,
    covers: o.covers, notes: o.notes ?? undefined, token: o.token ?? undefined,
    kotNumbers: o.kots.map((k) => `${series}-K${k.number}`.slice(0, 16)).slice(0, 50),
    actor: { userId: user?.id ?? o.createdById ?? "unknown", name: user?.name ?? "Counter staff" },
    items: o.items.map((i) => ({
      kind: i.kind === "CHARGE" ? "CHARGE" as const : "ITEM" as const, menuItemId: i.menuItemId, variantId: i.variantId, chargeKind: i.chargeKind, name: i.name,
      qty: num(i.qty), unitPrice: num(i.unitPrice), discount: num(i.discount), taxPct: num(i.taxPct), hsnSac: i.hsnSac, notes: i.notes,
      modifiers: i.modifiers.map((m) => ({ name: m.name, optionId: m.optionId, priceDelta: num(m.priceDelta) })),
    })),
    discount: Number(o.discount) > 0 ? { amount: num(o.discount), reason: (discountMeta.reason ?? "OTHER") as never, note: discountMeta.note ?? undefined } : undefined,
    totals: { subtotal: num(o.subtotal), tax: num(o.tax), total: num(o.total) },
    payments: o.status === "PAID" ? success.map((p) => ({ method: p.method as "CASH" | "UPI" | "CARD", amount: num(p.amount), at: (p.verifiedAt ?? p.createdAt).toISOString(), tendered: p.tendered !== null ? num(p.tendered) : undefined })) : [],
    invoiceNumber: o.status === "PAID" ? o.invoiceNo ?? undefined : undefined,
  };
}

/** Freeze every finished offline order that has no operation yet. Returns how many were added. */
export async function buildOutbox(organizationId: string, db: PrismaClient = prisma): Promise<number> {
  const done = await db.order.findMany({ where: { organizationId, status: { in: ["PAID", "CANCELLED"] } }, select: { id: true } });
  const queued = new Set((await desktopSync(db).syncOperation.findMany({ where: { organizationId, action: OUTBOX_ACTION }, select: { localOrderId: true } })).map((r) => r.localOrderId));
  let added = 0;
  for (const { id } of done) {
    if (queued.has(id)) continue;
    const opId = randomUUID();
    const payload = await payloadOf(db, organizationId, id, opId);
    await desktopSync(db).syncOperation.create({ data: { id: opId, organizationId, localOrderId: id, cloudOrderId: "", action: OUTBOX_ACTION, payload: JSON.stringify(payload), status: "PENDING" } });
    added++;
  }
  return added;
}

/** Invoice "CT1/2627/00012" → 12 (sort key); cancelled bills (no number) → null. */
const invoiceSeq = (p: OfflineOrderInput) => (p.invoiceNumber ? Number(p.invoiceNumber.split("/").pop()) : null);

export type OutboxItem = { opId: string; payload: OfflineOrderInput };

/**
 * The operations to send next, in order: cancelled bills (any order), then paid bills by invoice number. A paid bill the
 * cloud refused (CONFLICT) halts the paid queue: nothing after it is offered until the Owner resolves it.
 */
export async function nextOutbox(organizationId: string, db: PrismaClient = prisma, limit = 50): Promise<{ items: OutboxItem[]; halted: { opId: string; invoiceNumber: string; error: string } | null; pending: number }> {
  const open = await desktopSync(db).syncOperation.findMany({ where: { organizationId, action: OUTBOX_ACTION, status: { in: ["PENDING", "CONFLICT"] } }, orderBy: { createdAt: "asc" } });
  const parsed = open.map((r) => ({ row: r, payload: JSON.parse(r.payload) as OfflineOrderInput }));
  const cancelled = parsed.filter((p) => p.payload.status === "CANCELLED" && p.row.status === "PENDING");
  const paid = parsed.filter((p) => p.payload.status === "PAID").sort((a, b) => (invoiceSeq(a.payload) ?? 0) - (invoiceSeq(b.payload) ?? 0));
  const stuck = paid.find((p) => p.row.status === "CONFLICT");
  const sendable = stuck ? paid.slice(0, paid.indexOf(stuck)) : paid;
  return {
    items: [...cancelled, ...sendable].slice(0, limit).map((p) => ({ opId: p.row.id, payload: p.payload })),
    halted: stuck ? { opId: stuck.row.id, invoiceNumber: stuck.payload.invoiceNumber ?? "", error: stuck.row.lastError ?? "refused" } : null,
    pending: open.length,
  };
}

/** The cloud's answer to one operation. APPLIED / ALREADY close it; CONFLICT keeps it (and halts paid bills behind it). */
export async function recordOutboxResult(organizationId: string, opId: string, result: { outcome: "APPLIED" | "ALREADY" | "CONFLICT" | "RETRY"; cloudOrderId?: string; error?: string }, db: PrismaClient = prisma) {
  const op = await desktopSync(db).syncOperation.findFirst({ where: { id: opId, organizationId } });
  if (!op || op.action !== OUTBOX_ACTION) throw new ValidationError("Unknown offline operation");
  if (result.outcome === "APPLIED" || result.outcome === "ALREADY") {
    await desktopSync(db).syncOperation.updateMany({ where: { id: opId, organizationId }, data: { status: "DONE", outcome: result.outcome, cloudOrderId: result.cloudOrderId ?? op.cloudOrderId, completedAt: new Date(), lastError: null } });
  } else if (result.outcome === "CONFLICT") {
    await desktopSync(db).syncOperation.updateMany({ where: { id: opId, organizationId }, data: { status: "CONFLICT", outcome: "CONFLICT", lastError: (result.error ?? "refused").slice(0, 500), attempts: { increment: 1 } } });
  } else {
    await desktopSync(db).syncOperation.updateMany({ where: { id: opId, organizationId }, data: { attempts: { increment: 1 }, lastError: (result.error ?? "network").slice(0, 500), nextAttemptAt: new Date(Date.now() + 30_000) } });
  }
  return { recorded: true };
}

/** The Owner recorded the stuck number as cancelled in the cloud: the counter drops that bill from the paid queue. */
export async function dismissOutboxItem(organizationId: string, opId: string, db: PrismaClient = prisma) {
  await desktopSync(db).syncOperation.updateMany({ where: { id: opId, organizationId, action: OUTBOX_ACTION, status: "CONFLICT" }, data: { status: "RESOLVED", completedAt: new Date() } });
  return { dismissed: true };
}

/** How many offline bills the counter still holds (reported to the cloud for the day close). */
/**
 * What the counter's own screens show while it bills offline (UX plan §3.1): how many bills wait to be sent to RESTORA
 * cloud, and when this business day ends (offline billing stops then). Anywhere but the counter's offline engine it
 * says the counter is online.
 */
export async function offlineCounterStatus(db: PrismaClient, ctx: AccessContext, outletId: string): Promise<{ offline: boolean; pending: number; dayEndsAt: string | null }> {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "order.view", outletId);
  if (process.env.AHAROS_OFFLINE_COUNTER !== "1") return { offline: false, pending: 0, dayEndsAt: null };
  const cal = await outletDayCalendar(db, outletId);
  return { offline: true, pending: await outboxPending(ctx.organizationId, db), dayEndsAt: businessDayRange(new Date(), cal).end.toISOString() };
}

export async function outboxPending(organizationId: string, db: PrismaClient = prisma): Promise<number> {
  await buildOutbox(organizationId, db);
  return desktopSync(db).syncOperation.count({ where: { organizationId, action: OUTBOX_ACTION, status: { in: ["PENDING", "CONFLICT"] } } });
}

