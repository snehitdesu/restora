/**
 * Reservations + waitlist.
 *
 * - A table cannot hold two active reservations (BOOKED/CONFIRMED/ARRIVED/SEATED) whose time on the table overlaps:
 *   each booking holds its table for [reservedAt, reservedAt + durationMins) (90 minutes unless the outlet or the booking
 *   says otherwise; a seated party from when it sat down), and party size is validated against table capacity.
 * - Table status is only changed when the reservation actually owns the table: seating marks it OCCUPIED; completing
 *   releases it only if no active order is still running on it. Cancelling/no-showing a future booking never touches the
 *   table (someone else may be sitting there), and nothing here ever moves, closes or overwrites an order.
 * - State changes follow RESERVATION_TRANSITIONS / WAITLIST_TRANSITIONS, stamp when they happened, and are audited, as are
 *   table assignments and edits. A guest past the grace period is FLAGGED late and staff are told once; nothing is ever
 *   cancelled or marked no-show automatically: a person decides.
 *
 * Concurrency: the overlap check above is read-then-write, so it is backed by ReservationSlot locks — each reservation
 * holding a table claims the 15-minute slots whose midpoint its occupancy covers (occupancySlots), under a unique
 * (tableId, slot) constraint. Two concurrent bookings (or edits) of the same table/time cannot both commit on SQLite or
 * PostgreSQL, and bookings that only touch end to start never refuse each other. Slots are released on cancel / no-show / completion and
 * moved on reassignment, rescheduling and seating. Reservations created before slots existed are still covered by the
 * exact check. Edits may carry the version the screen showed (updatedAt): a second person editing the same booking from
 * an older screen is told to reload instead of overwriting.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import {
  RESERVATION_TRANSITIONS,
  WAITLIST_TRANSITIONS,
  ReservationSource,
  type ReservationStatus as ResStatus,
  type WaitlistStatus as WaitStatus,
} from "@/constants/enums";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ValidationError, NotFoundError, ConflictError } from "@/server/db/scope";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, type Tx, runInTx, assertTransition } from "@/server/services/_workflow";
import { createNotificationTx, notify } from "@/server/services/notifications";

/** How long a booking holds its table when neither the outlet nor the booking says otherwise. */
export const DEFAULT_DURATION_MINUTES = 90;
/** @deprecated the default duration; a booking's own durationMins decides its window. */
export const OVERLAP_MINUTES = DEFAULT_DURATION_MINUTES;
export const MIN_DURATION_MINUTES = 15;
export const MAX_DURATION_MINUTES = 480;
export const DEFAULT_GRACE_MINUTES = 15;
export const SLOT_MINUTES = 15;
const ACTIVE_RES: ResStatus[] = ["BOOKED", "CONFIRMED", "ARRIVED", "SEATED"];
/** Bookings still expected to turn up: the ones that can be late. */
const AWAITED: ResStatus[] = ["BOOKED", "CONFIRMED"];
const CLOSED_ORDER = ["PAID", "CANCELLED", "REFUNDED"];
/** The note given to bookings made when a waitlist party was seated before rc.5: bookkeeping, not something for the kitchen. */
export const WALKIN_NOTE_PREFIX = "Walk-in from waitlist:";
/** A booking this far past its time is history, not a guest on the way: the late check leaves it alone. */
const LATE_LOOKBACK_MS = 12 * 3600_000;

function actor(ctx: AccessContext): string | null {
  return ctx.userId === "system" ? null : ctx.userId;
}

const minutes = (n: number) => n * 60000;
const endOf = (r: { reservedAt: Date; durationMins?: number | null }, from?: Date) => new Date((from ?? r.reservedAt).getTime() + minutes(r.durationMins ?? DEFAULT_DURATION_MINUTES));
/** When a booking's time on the table starts: a seated party's from when it sat down. */
const startOf = (r: { reservedAt: Date; status: string; seatedAt?: Date | null }) => (r.status === "SEATED" && r.seatedAt ? r.seatedAt : r.reservedAt);
const durationSchema = z.number().int().min(MIN_DURATION_MINUTES, `A booking holds its table for at least ${MIN_DURATION_MINUTES} minutes`).max(MAX_DURATION_MINUTES, `A booking can hold its table for at most ${MAX_DURATION_MINUTES / 60} hours`);
const phoneSchema = z.string().trim().max(20).regex(/^[0-9+()\-\s]*$/, "Phone numbers use digits, spaces, + ( ) and - only");
const blankToNull = (v: string | null | undefined) => (v === undefined ? undefined : v === null || !v.trim() ? null : v.trim());

async function loadTable(tx: Tx, ctx: AccessContext, tableId: string, outletId: string) {
  const table = await tx.restaurantTable.findUnique({ where: { id: tableId } });
  if (!table || table.organizationId !== ctx.organizationId || table.outletId !== outletId) throw new ValidationError("Table not in this outlet");
  return table;
}

/**
 * The 15-minute slots an occupancy [at, at + durationMins) claims: those whose MIDPOINT (slot start + 7.5 min) it
 * contains. Two occupancies that claim the same slot both contain its midpoint, so they really overlap: back-to-back
 * bookings at any minute never refuse each other (claiming every slot an occupancy touched did: a party seated at 19:07
 * for 90 minutes held 20:30, and a booking at 20:40 was refused with the table free). Every occupancy is at least one
 * slot long, so it claims at least one slot, and occupancies overlapping by a slot or more always share one. A shorter
 * overlap is refused by the exact check (assertNoTableConflict), which runs in the same SERIALIZABLE transaction.
 * Slots written by earlier builds (every slot touched) are a superset of these, so they still never miss a clash.
 */
export function occupancySlots(at: Date, durationMins = DEFAULT_DURATION_MINUTES): Date[] {
  const step = SLOT_MINUTES * 60000;
  const half = step / 2;
  const end = at.getTime() + minutes(durationMins);
  const slots: Date[] = [];
  for (let t = Math.ceil((at.getTime() - half) / step) * step; t + half < end; t += step) slots.push(new Date(t));
  return slots;
}

/** Claim the table's slots for this reservation; a unique violation means someone else holds them. */
export async function lockSlots(tx: Tx, ctx: AccessContext, tableId: string, reservationId: string, at: Date, durationMins = DEFAULT_DURATION_MINUTES) {
  try {
    await tx.reservationSlot.createMany({ data: occupancySlots(at, durationMins).map((slot) => ({ organizationId: ctx.organizationId, tableId, slot, reservationId })) });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") throw new ValidationError("Table already reserved within this time window (double-booking prevented)");
    throw e;
  }
}

export async function releaseSlots(tx: Tx, reservationId: string) {
  // tenant-scope: slots of the reservation the caller loaded and checked
  await tx.reservationSlot.deleteMany({ where: { reservationId } });
}

/** Throw if another active reservation's time on the table overlaps [at, at + durationMins). */
export async function assertNoTableConflict(tx: Tx, ctx: AccessContext, tableId: string, at: Date, excludeId?: string, durationMins = DEFAULT_DURATION_MINUTES) {
  const end = new Date(at.getTime() + minutes(durationMins));
  const near = await tx.reservation.findMany({
    where: {
      organizationId: ctx.organizationId,
      tableId,
      status: { in: ACTIVE_RES },
      // Wide enough for the longest booking that could still be on the table at `at`; seated parties count from seatedAt.
      OR: [{ reservedAt: { gte: new Date(at.getTime() - minutes(MAX_DURATION_MINUTES)), lt: end } }, { status: "SEATED", seatedAt: { gte: new Date(at.getTime() - minutes(MAX_DURATION_MINUTES)), lt: end } }],
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true, reservedAt: true, durationMins: true, seatedAt: true, status: true },
  });
  const clash = near.find((r) => {
    const start = startOf(r);
    return start < end && endOf(r, start) > at;
  });
  if (clash) throw new ValidationError("Table already reserved within this time window (double-booking prevented)");
}

function assertCapacity(partySize: number, capacity: number) {
  if (partySize > capacity) throw new ValidationError(`Party size ${partySize} exceeds table capacity ${capacity}`);
}

/** A table is free to seat now if it is AVAILABLE/RESERVED and has no running order. */
async function assertTableFreeNow(tx: Tx, table: { id: string; status: string; code: string }) {
  if (!["AVAILABLE", "RESERVED"].includes(table.status)) throw new ValidationError(`Table ${table.code} is ${table.status}`);
  // tenant-scope: the table the caller loaded and checked
  const running = await tx.order.count({ where: { tableId: table.id, status: { notIn: CLOSED_ORDER } } });
  if (running) throw new ValidationError(`Table ${table.code} has an active order`);
}

/** Release a table only if nothing is running on it any more. */
async function releaseTableIfIdle(tx: Tx, tableId: string, completingReservationId: string) {
  // tenant-scope: the table the caller loaded and checked
  const running = await tx.order.count({ where: { tableId, status: { notIn: CLOSED_ORDER } } });
  if (running) return false;
  // tenant-scope: the table the caller loaded and checked
  const seatedElsewhere = await tx.reservation.count({ where: { tableId, status: "SEATED", id: { not: completingReservationId } } });
  if (seatedElsewhere) return false;
  // tenant-scope: the table the caller loaded and checked
  await tx.restaurantTable.updateMany({ where: { id: tableId, status: { in: ["OCCUPIED", "BILLED", "BILL_REQUESTED"] } }, data: { status: "AVAILABLE" } });
  return true;
}

async function outletSettings(tx: Tx | PrismaClient, outletId: string) {
  // tenant-scope: the outlet the caller checked
  const o = await tx.outlet.findUniqueOrThrow({ where: { id: outletId }, select: { timezone: true, reservationDurationMins: true, reservationGraceMins: true } });
  return { timezone: o.timezone, durationMins: o.reservationDurationMins ?? DEFAULT_DURATION_MINUTES, graceMins: o.reservationGraceMins ?? DEFAULT_GRACE_MINUTES };
}

async function assertCustomer(tx: Tx, ctx: AccessContext, customerId: string) {
  const c = await tx.customer.findUnique({ where: { id: customerId }, select: { organizationId: true } });
  if (!c || c.organizationId !== ctx.organizationId) throw new NotFoundError("Customer not found");
}

// ---------------- Reservations ----------------

const guestFields = {
  /** A name-only guest: no customer profile is needed. */
  guestName: z.string().trim().max(120).optional(),
  guestPhone: phoneSchema.optional(),
  /** The guest's special requests (they reach the kitchen ticket when the party orders). */
  notes: z.string().trim().max(500).optional(),
  /** Internal notes for staff only. */
  staffNotes: z.string().trim().max(1000).optional(),
};

const createSchema = z.object({
  outletId: z.string(),
  customerId: z.string().optional(),
  tableId: z.string().optional(),
  partySize: z.number().int().positive().max(500),
  reservedAt: z.coerce.date(),
  /** Defaults to the outlet's booking duration. */
  durationMins: durationSchema.optional(),
  source: ReservationSource.zod.optional(),
  ...guestFields,
});

export async function createReservation(ctx: AccessContext, input: z.input<typeof createSchema>, db: Client = prisma) {
  const data = createSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "reservation.manage", data.outletId);
  if (data.reservedAt.getTime() < Date.now() - 60 * 60000) throw new ValidationError("Cannot book a reservation in the past");
  return runInTx(db, async (tx) => {
    await assertOutletInOrg(tx, ctx, data.outletId);
    const settings = await outletSettings(tx, data.outletId);
    const durationMins = data.durationMins ?? settings.durationMins;
    if (data.customerId) await assertCustomer(tx, ctx, data.customerId);
    if (data.tableId) {
      const table = await loadTable(tx, ctx, data.tableId, data.outletId);
      assertCapacity(data.partySize, table.capacity);
      await assertNoTableConflict(tx, ctx, data.tableId, data.reservedAt, undefined, durationMins);
    }
    const reservation = await tx.reservation.create({
      data: {
        organizationId: ctx.organizationId, outletId: data.outletId, customerId: data.customerId, tableId: data.tableId, partySize: data.partySize, reservedAt: data.reservedAt,
        durationMins, status: "BOOKED", notes: blankToNull(data.notes), staffNotes: blankToNull(data.staffNotes), guestName: blankToNull(data.guestName), guestPhone: blankToNull(data.guestPhone),
        source: data.source ?? null, createdById: actor(ctx),
      },
    });
    if (data.tableId) await lockSlots(tx, ctx, data.tableId, reservation.id, data.reservedAt, durationMins);
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Reservation", entityId: reservation.id, outletId: data.outletId, after: { reservedAt: data.reservedAt, durationMins, tableId: data.tableId, partySize: data.partySize, source: data.source ?? null } });
    const when = new Intl.DateTimeFormat("en-IN", { timeZone: settings.timezone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(data.reservedAt);
    const online = data.source === "ONLINE";
    const who = [blankToNull(data.guestName), blankToNull(data.guestPhone)].filter(Boolean).join(", ");
    await notify.reservation(tx, ctx, data.outletId, online ? `Online table request${who ? ` from ${who}` : ""}: party of ${data.partySize}, ${when}. Needs confirming.` : `Party of ${data.partySize}, ${when}`);
    return reservation;
  });
}

async function loadReservation(tx: Tx, ctx: AccessContext, id: string) {
  const res = await tx.reservation.findUnique({ where: { id } });
  if (!res || res.organizationId !== ctx.organizationId) throw new NotFoundError("Reservation not found");
  assertOutletAccess(ctx, res.outletId);
  assertCan(ctx, "reservation.manage", res.outletId);
  return res;
}

/** The screen's copy of the booking is out of date: someone else changed it since. */
function assertVersion(res: { updatedAt: Date }, expected?: Date) {
  if (expected && res.updatedAt.getTime() !== expected.getTime()) throw new ConflictError("This reservation was changed by someone else; reload it and try again");
}

const STAMP: Partial<Record<ResStatus, "arrivedAt" | "completedAt" | "cancelledAt" | "noShowAt">> = { ARRIVED: "arrivedAt", COMPLETED: "completedAt", CANCELLED: "cancelledAt", NO_SHOW: "noShowAt" };

const transitionSchema = z.object({ reason: z.string().trim().max(300).optional(), expectedUpdatedAt: z.coerce.date().optional() }).strict();
export type TransitionInput = z.input<typeof transitionSchema>;

async function transition(ctx: AccessContext, reservationId: string, to: ResStatus, db: Client, input: TransitionInput = {}) {
  const opts = transitionSchema.parse(input ?? {});
  return runInTx(db, async (tx) => {
    const res = await loadReservation(tx, ctx, reservationId);
    assertVersion(res, opts.expectedUpdatedAt);
    assertTransition(RESERVATION_TRANSITIONS, res.status as ResStatus, to, "reservation");
    let tableReleased = false;
    // Only a reservation that was SEATED owns its table; completing it releases the table if idle.
    if (to === "COMPLETED" && res.tableId) tableReleased = await releaseTableIfIdle(tx, res.tableId, res.id);
    const stamp = STAMP[to];
    const updated = await tx.reservation.update({
      where: { organizationId: ctx.organizationId, id: reservationId },
      data: { status: to, ...(stamp ? { [stamp]: new Date() } : {}), ...(to === "CANCELLED" && opts.reason ? { cancelReason: opts.reason } : {}) },
    });
    if (to === "CANCELLED" || to === "NO_SHOW" || to === "COMPLETED") await releaseSlots(tx, reservationId);
    await writeAudit(tx, ctx, { action: to === "CANCELLED" ? "VOID" : "UPDATE", entityType: "Reservation", entityId: reservationId, outletId: res.outletId, before: { status: res.status }, after: { status: to, tableReleased, ...(opts.reason ? { reason: opts.reason } : {}) } });
    return updated;
  });
}

export const confirmReservation = (ctx: AccessContext, id: string, db: Client = prisma, input?: TransitionInput) => transition(ctx, id, "CONFIRMED", db, input);
/** The guest has turned up (checked in at the host stand) but is not at a table yet. */
export const checkInReservation = (ctx: AccessContext, id: string, db: Client = prisma, input?: TransitionInput) => transition(ctx, id, "ARRIVED", db, input);
export const cancelReservation = (ctx: AccessContext, id: string, db: Client = prisma, input?: TransitionInput) => transition(ctx, id, "CANCELLED", db, input);
/** A person decides a guest is not coming (never automatic, even when the booking is flagged late). */
export const noShowReservation = (ctx: AccessContext, id: string, db: Client = prisma, input?: TransitionInput) => transition(ctx, id, "NO_SHOW", db, input);
/** The party has left: SEATED -> COMPLETED. Frees the table unless an order is still running on it. */
export const completeReservation = (ctx: AccessContext, id: string, db: Client = prisma, input?: TransitionInput) => transition(ctx, id, "COMPLETED", db, input);

/**
 * Seat a party at a table (uses the assigned table if none given). The table must be free right now (no running order: a
 * booking never displaces a guest who is eating) and free for the party's whole stay from now on; the slot locks move to
 * [now, now + duration).
 */
export async function seatReservation(ctx: AccessContext, id: string, tableId?: string, db: Client = prisma, input: { expectedUpdatedAt?: Date | string } = {}) {
  const expected = input.expectedUpdatedAt ? new Date(input.expectedUpdatedAt) : undefined;
  return runInTx(db, async (tx) => {
    const res = await loadReservation(tx, ctx, id);
    assertVersion(res, expected);
    assertTransition(RESERVATION_TRANSITIONS, res.status as ResStatus, "SEATED", "reservation");
    const useTable = tableId ?? res.tableId;
    if (!useTable) throw new ValidationError("A table is required to seat a reservation");
    const table = await loadTable(tx, ctx, useTable, res.outletId);
    assertCapacity(res.partySize, table.capacity);
    await assertTableFreeNow(tx, table);
    const now = new Date();
    await assertNoTableConflict(tx, ctx, useTable, now, res.id, res.durationMins);
    await releaseSlots(tx, id);
    await lockSlots(tx, ctx, useTable, id, now, res.durationMins);
    await tx.restaurantTable.update({ where: { organizationId: ctx.organizationId, id: useTable }, data: { status: "OCCUPIED" } });
    const updated = await tx.reservation.update({ where: { organizationId: ctx.organizationId, id }, data: { status: "SEATED", tableId: useTable, seatedAt: now, arrivedAt: res.arrivedAt ?? now } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Reservation", entityId: id, outletId: res.outletId, before: { status: res.status, tableId: res.tableId }, after: { status: "SEATED", tableId: useTable } });
    return updated;
  });
}

/** Assign (or reassign) a table to a booking that is not seated yet. Audited. */
export async function assignTable(ctx: AccessContext, id: string, tableId: string, db: Client = prisma) {
  return updateReservation(ctx, id, { tableId }, db);
}

const updateSchema = z.object({
  reservedAt: z.coerce.date().optional(),
  durationMins: durationSchema.optional(),
  /** null takes the table off the booking. */
  tableId: z.string().min(1).nullable().optional(),
  partySize: z.number().int().positive().max(500).optional(),
  customerId: z.string().min(1).nullable().optional(),
  source: ReservationSource.zod.optional(),
  guestName: z.string().trim().max(120).nullable().optional(),
  guestPhone: phoneSchema.nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  staffNotes: z.string().trim().max(1000).nullable().optional(),
  /** The booking's updatedAt as the screen showed it. */
  expectedUpdatedAt: z.coerce.date().optional(),
}).strict();
export type UpdateReservationInput = z.input<typeof updateSchema>;

/**
 * Edit or reschedule a booking in one step: date and time, duration, table, party size and the guest's details. The slot
 * locks move atomically with it (released and re-claimed in the same transaction), so a reschedule into someone else's
 * time fails and leaves the booking exactly as it was. Not-yet-arrived bookings may change anything; an ARRIVED party may
 * change table, size and notes (not the time it was booked for); a SEATED party may only stay longer or shorter and have
 * its notes changed (moving it is moving its order: Floor › Move table); finished bookings are history.
 */
export async function updateReservation(ctx: AccessContext, id: string, input: UpdateReservationInput, db: Client = prisma) {
  const data = updateSchema.parse(input);
  return runInTx(db, async (tx) => {
    const res = await loadReservation(tx, ctx, id);
    assertVersion(res, data.expectedUpdatedAt);
    const status = res.status as ResStatus;
    if (!ACTIVE_RES.includes(status)) throw new ValidationError(`A ${status.toLowerCase().replace("_", "-")} reservation cannot be changed`);
    const next = {
      reservedAt: data.reservedAt ?? res.reservedAt,
      durationMins: data.durationMins ?? res.durationMins,
      tableId: data.tableId === undefined ? res.tableId : data.tableId,
      partySize: data.partySize ?? res.partySize,
    };
    const moved = next.reservedAt.getTime() !== res.reservedAt.getTime();
    if (status === "SEATED" && (moved || next.tableId !== res.tableId || next.partySize !== res.partySize)) throw new ValidationError("The party is seated: only its stay and notes can change (move its order to change the table)");
    if (status === "ARRIVED" && moved) throw new ValidationError("The guest has arrived: seat them, or change their table");
    if (moved && next.reservedAt.getTime() < Date.now() - 60 * 60000) throw new ValidationError("Cannot move a reservation into the past");
    if (data.customerId) await assertCustomer(tx, ctx, data.customerId);
    if (next.tableId) {
      const table = await loadTable(tx, ctx, next.tableId, res.outletId);
      assertCapacity(next.partySize, table.capacity);
    }
    const slotsMove = next.tableId !== res.tableId || moved || next.durationMins !== res.durationMins;
    if (slotsMove) {
      await releaseSlots(tx, id);
      if (next.tableId) {
        const from = startOf({ ...res, reservedAt: next.reservedAt });
        await assertNoTableConflict(tx, ctx, next.tableId, from, id, next.durationMins);
        await lockSlots(tx, ctx, next.tableId, id, from, next.durationMins);
      }
    }
    const text = (k: "guestName" | "guestPhone" | "notes" | "staffNotes") => (data[k] === undefined ? {} : { [k]: blankToNull(data[k]) });
    const updated = await tx.reservation.update({
      where: { organizationId: ctx.organizationId, id },
      data: {
        ...next,
        ...(data.customerId !== undefined ? { customerId: data.customerId } : {}), ...(data.source ? { source: data.source } : {}),
        ...text("guestName"), ...text("guestPhone"), ...text("notes"), ...text("staffNotes"),
        // A booking moved to another time is not late any more; the late check may tell staff again for the new time.
        ...(moved ? { lateNotifiedAt: null } : {}),
      },
    });
    const changed = (Object.keys(next) as Array<keyof typeof next>).filter((k) => String(next[k]) !== String(res[k]));
    await writeAudit(tx, ctx, {
      action: "UPDATE", entityType: "Reservation", entityId: id, outletId: res.outletId,
      before: Object.fromEntries(changed.map((k) => [k, res[k]])),
      after: { ...Object.fromEntries(changed.map((k) => [k, next[k]])), ...(moved ? { rescheduled: true } : {}), ...(changed.length ? {} : { details: true }) },
    });
    return updated;
  });
}

const walkInSchema = z.object({
  outletId: z.string(),
  tableId: z.string().min(1),
  partySize: z.number().int().positive().max(500),
  customerId: z.string().optional(),
  durationMins: durationSchema.optional(),
  ...guestFields,
}).strict();

type SeatNow = { source: "WALK_IN" | "WAITLIST"; durationMins?: number; customerId?: string; guestName?: string | null; guestPhone?: string | null; notes?: string | null; staffNotes?: string | null };

/** Seat a party now at a free table (direct walk-ins and waitlist promotion). */
async function seatNowTx(tx: Tx, ctx: AccessContext, outletId: string, tableId: string, partySize: number, extra: SeatNow) {
  const table = await loadTable(tx, ctx, tableId, outletId);
  assertCapacity(partySize, table.capacity);
  await assertTableFreeNow(tx, table);
  const durationMins = extra.durationMins ?? (await outletSettings(tx, outletId)).durationMins;
  const now = new Date();
  await assertNoTableConflict(tx, ctx, tableId, now, undefined, durationMins);
  await tx.restaurantTable.update({ where: { organizationId: ctx.organizationId, id: tableId }, data: { status: "OCCUPIED" } });
  const reservation = await tx.reservation.create({
    data: {
      organizationId: ctx.organizationId, outletId, tableId, partySize, reservedAt: now, durationMins, status: "SEATED", arrivedAt: now, seatedAt: now, source: extra.source,
      customerId: extra.customerId, guestName: extra.guestName ?? null, guestPhone: extra.guestPhone ?? null, notes: extra.notes ?? null, staffNotes: extra.staffNotes ?? null, createdById: actor(ctx),
    },
  });
  await lockSlots(tx, ctx, tableId, reservation.id, now, durationMins);
  return reservation;
}

/** A party walks in without a booking and sits down now. */
export async function seatWalkIn(ctx: AccessContext, input: z.input<typeof walkInSchema>, db: Client = prisma) {
  const data = walkInSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "reservation.manage", data.outletId);
  return runInTx(db, async (tx) => {
    await assertOutletInOrg(tx, ctx, data.outletId);
    if (data.customerId) await assertCustomer(tx, ctx, data.customerId);
    const reservation = await seatNowTx(tx, ctx, data.outletId, data.tableId, data.partySize, {
      source: "WALK_IN", durationMins: data.durationMins, customerId: data.customerId, guestName: blankToNull(data.guestName), guestPhone: blankToNull(data.guestPhone), notes: blankToNull(data.notes), staffNotes: blankToNull(data.staffNotes),
    });
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "Reservation", entityId: reservation.id, outletId: data.outletId, after: { status: "SEATED", source: "WALK_IN", tableId: data.tableId, partySize: data.partySize } });
    return reservation;
  });
}

/** One booking, its changes (the audit trail, oldest first) and the guest's other bookings at this restaurant. */
export async function getReservationHistory(db: PrismaClient, ctx: AccessContext, id: string) {
  const res = await db.reservation.findUnique({ where: { id }, include: { customer: { select: { name: true, phone: true } } } });
  if (!res || res.organizationId !== ctx.organizationId) throw new NotFoundError("Reservation not found");
  assertOutletAccess(ctx, res.outletId);
  assertCan(ctx, "reservation.manage", res.outletId);
  const sameGuest = [...(res.customerId ? [{ customerId: res.customerId }] : []), ...(res.guestPhone ? [{ guestPhone: res.guestPhone }] : [])];
  const [events, others] = await Promise.all([
    db.auditLog.findMany({ where: { organizationId: ctx.organizationId, entityType: "Reservation", entityId: id }, orderBy: [{ createdAt: "asc" }, { id: "asc" }], take: 200, select: { id: true, action: true, actorId: true, before: true, after: true, createdAt: true } }),
    sameGuest.length
      ? db.reservation.findMany({ where: { organizationId: ctx.organizationId, outletId: { in: ctx.isOrgWide ? undefined : ctx.outletIds }, id: { not: id }, OR: sameGuest }, orderBy: { reservedAt: "desc" }, take: 20, select: { id: true, outletId: true, reservedAt: true, partySize: true, status: true, tableId: true } })
      : Promise.resolve([]),
  ]);
  const actors = [...new Set(events.map((e) => e.actorId).filter((a): a is string => !!a))];
  const users = actors.length ? await db.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: actors } }, select: { id: true, name: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.name]));
  const parse = (s: string | null) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
  return {
    reservation: res,
    events: events.map((e) => ({ id: e.id, action: e.action, at: e.createdAt, by: e.actorId ? names.get(e.actorId) ?? "Staff" : "System", before: parse(e.before), after: parse(e.after) })),
    guestHistory: others,
  };
}

/** Minutes a booking is late now, when it is past the grace period and the guest has not arrived; otherwise null. */
export function lateness(r: { status: string; reservedAt: Date; arrivedAt?: Date | null }, graceMins: number, now = new Date()): number | null {
  if (!AWAITED.includes(r.status as ResStatus) || r.arrivedAt) return null;
  const past = now.getTime() - r.reservedAt.getTime();
  return past > minutes(graceMins) ? Math.floor(past / 60000) : null;
}

export type LateCheckResult = { checked: number; notified: number };

/**
 * Tell the people at the host stand, once per booking, that a guest is past the outlet's grace period and has not
 * arrived. Runs on every worker tick and is safe to run twice at once: the stamp is compare-and-set, so a booking is
 * announced exactly once. It only ever informs: the booking stays BOOKED / CONFIRMED until a person seats, cancels or
 * marks it a no-show. Bookings long past (LATE_LOOKBACK) are history and are left alone.
 */
export async function runReservationLateCheck(db: PrismaClient = prisma, now = new Date(), onlyOutletId?: string): Promise<LateCheckResult> {
  const result: LateCheckResult = { checked: 0, notified: 0 };
  const due = await db.reservation.findMany({
    where: { status: { in: AWAITED }, arrivedAt: null, lateNotifiedAt: null, reservedAt: { gte: new Date(now.getTime() - LATE_LOOKBACK_MS), lt: now }, ...(onlyOutletId ? { outletId: onlyOutletId } : {}) },
    select: { id: true, organizationId: true, outletId: true, reservedAt: true, partySize: true, guestName: true, tableId: true, customer: { select: { name: true } } },
    orderBy: { reservedAt: "asc" },
    take: 500,
  });
  if (!due.length) return result;
  const outlets = await db.outlet.findMany({ where: { id: { in: [...new Set(due.map((r) => r.outletId))] }, active: true }, select: { id: true, organizationId: true, timezone: true, reservationGraceMins: true } });
  const byId = new Map(outlets.map((o) => [o.id, o]));
  const tableIds = due.map((r) => r.tableId).filter((t): t is string => !!t);
  // tenant-scope: tables of the reservations loaded above; each reservation is checked against its outlet's organization below
  const tables = tableIds.length ? await db.restaurantTable.findMany({ where: { id: { in: tableIds } }, select: { id: true, code: true } }) : [];
  const code = new Map(tables.map((t) => [t.id, t.code]));
  for (const r of due) {
    const outlet = byId.get(r.outletId);
    if (!outlet || outlet.organizationId !== r.organizationId) continue;
    result.checked++;
    const late = lateness({ status: "BOOKED", reservedAt: r.reservedAt }, outlet.reservationGraceMins ?? DEFAULT_GRACE_MINUTES, now);
    if (late === null) continue;
    const told = await runInTx(db, async (tx) => {
      const claimed = await tx.reservation.updateMany({ where: { organizationId: r.organizationId, id: r.id, lateNotifiedAt: null, status: { in: AWAITED }, arrivedAt: null }, data: { lateNotifiedAt: now } });
      if (claimed.count !== 1) return false;
      const ctx: AccessContext = { userId: "system", organizationId: r.organizationId, outletIds: [r.outletId], roles: [], outletRoles: {}, orgRoles: [], isOrgWide: true, isSuperAdmin: false };
      const time = new Intl.DateTimeFormat("en-IN", { timeZone: outlet.timezone, hour: "numeric", minute: "2-digit", hour12: true }).format(r.reservedAt);
      const who = r.customer?.name ?? r.guestName ?? "A guest";
      await createNotificationTx(tx, ctx, { outletId: r.outletId, type: "RESERVATION", title: "Guest running late", body: `${who}, party of ${r.partySize}, booked for ${time}${r.tableId ? ` (table ${code.get(r.tableId) ?? "?"})` : ""}, is ${late} min late. Seat them, call them, or cancel the booking or mark it a no-show.` });
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Reservation", entityId: r.id, outletId: r.outletId, after: { lateFlagged: true, minutesLate: late } });
      return true;
    });
    if (told) result.notified++;
  }
  return result;
}

/** An unconfirmed guest request is cleared this long after the time the guest asked for. */
export const STALE_REQUEST_GRACE_MS = 60 * 60_000;

/**
 * Clear guest table requests nobody confirmed. A request (source ONLINE, still BOOKED) whose requested time passed more
 * than an hour ago can no longer be honoured, so it is cancelled with a plain reason and an audit row, which keeps the
 * Upcoming list and the dashboard's "Table requests to confirm" count honest. Only never-confirmed online requests are
 * touched: phone, walk-in and confirmed bookings are left to people. Safe to run twice at once (compare-and-set).
 */
export async function expireStaleOnlineRequests(db: PrismaClient = prisma, now = new Date()): Promise<{ expired: number }> {
  // tenant-scope: a system job that works across organizations by design; each row is then handled with its own organization
  const stale = await db.reservation.findMany({
    where: { source: "ONLINE", status: "BOOKED", reservedAt: { lt: new Date(now.getTime() - STALE_REQUEST_GRACE_MS) } },
    select: { id: true, organizationId: true, outletId: true, reservedAt: true },
    orderBy: { reservedAt: "asc" },
    take: 500,
  });
  let expired = 0;
  for (const r of stale) {
    const done = await runInTx(db, async (tx) => {
      // tenant-scope: the row was just read above for its own organization; compare-and-set on its status
      const claimed = await tx.reservation.updateMany({
        where: { id: r.id, source: "ONLINE", status: "BOOKED" },
        data: { status: "CANCELLED", cancelledAt: now, cancelReason: "Not confirmed before the requested time" },
      });
      if (claimed.count !== 1) return false;
      const ctx: AccessContext = { userId: "system", organizationId: r.organizationId, outletIds: [r.outletId], roles: [], outletRoles: {}, orgRoles: [], isOrgWide: true, isSuperAdmin: false };
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Reservation", entityId: r.id, outletId: r.outletId, after: { status: "CANCELLED", reason: "Not confirmed before the requested time", expiredBySystem: true } });
      return true;
    });
    if (done) expired++;
  }
  return { expired };
}

export type ReservationListFilter = { outletId: string; from?: Date; to?: Date; status?: ResStatus; active?: boolean; take?: number; cursor?: string };

export async function listReservations(db: PrismaClient, ctx: AccessContext, filter: ReservationListFilter) {
  assertOutletAccess(ctx, filter.outletId);
  assertCan(ctx, "reservation.manage", filter.outletId);
  const take = Math.min(filter.take ?? 50, 200);
  const reservedAt = filter.from || filter.to ? { gte: filter.from, lte: filter.to } : undefined;
  const [rows, settings] = await Promise.all([
    db.reservation.findMany({
      where: { organizationId: ctx.organizationId, outletId: filter.outletId, ...(reservedAt ? { reservedAt } : {}), ...(filter.status ? { status: filter.status } : filter.active ? { status: { in: ACTIVE_RES } } : {}) },
      orderBy: [{ reservedAt: "asc" }, { id: "asc" }],
      take: take + 1,
      // Display fields only (name / phone), so lists need no per-row lookups.
      include: { customer: { select: { name: true, phone: true } } },
      ...(filter.cursor ? { cursor: { id: filter.cursor }, skip: 1 } : {}),
    }),
    outletSettings(db, filter.outletId),
  ]);
  const now = new Date();
  const items = rows.slice(0, take).map((r) => {
    const late = lateness(r, settings.graceMins, now);
    return { ...r, endsAt: endOf(r, startOf(r)), late: late !== null, minutesLate: late };
  });
  return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null, graceMins: settings.graceMins, defaultDurationMins: settings.durationMins };
}

/** Dashboard KPI: open bookings in a window, without loading reservation rows. */
/** Guest table requests (source ONLINE) still waiting for staff to confirm them: BOOKED, from an hour ago onwards. */
export async function countOnlineRequests(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "reservation.manage", outletId);
  return db.reservation.count({
    where: { organizationId: ctx.organizationId, outletId, source: "ONLINE", status: "BOOKED", reservedAt: { gte: new Date(Date.now() - 60 * 60_000) } },
  });
}

export async function countOpenReservations(db: PrismaClient, ctx: AccessContext, filter: { outletId: string; from: Date; to: Date }) {
  assertOutletAccess(ctx, filter.outletId);
  assertCan(ctx, "reservation.manage", filter.outletId);
  return db.reservation.count({
    where: {
      organizationId: ctx.organizationId,
      outletId: filter.outletId,
      reservedAt: { gte: filter.from, lte: filter.to },
      status: { in: ACTIVE_RES },
    },
  });
}

const settingsSchema = z.object({ durationMins: durationSchema.optional(), graceMins: z.number().int().min(0).max(240).optional() }).strict();

/** The outlet's booking duration and late grace period. */
export async function getReservationSettings(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "reservation.manage", outletId);
  const s = await outletSettings(db, outletId);
  return { durationMins: s.durationMins, graceMins: s.graceMins };
}

/** Change them (outlet settings). Existing bookings keep the duration they were made with. */
export async function updateReservationSettings(ctx: AccessContext, outletId: string, input: z.input<typeof settingsSchema>, db: Client = prisma) {
  const data = settingsSchema.parse(input);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  return runInTx(db, async (tx) => {
    await assertOutletInOrg(tx, ctx, outletId);
    const before = await outletSettings(tx, outletId);
    await tx.outlet.update({ where: { organizationId: ctx.organizationId, id: outletId }, data: { ...(data.durationMins !== undefined ? { reservationDurationMins: data.durationMins } : {}), ...(data.graceMins !== undefined ? { reservationGraceMins: data.graceMins } : {}) } });
    const after = await outletSettings(tx, outletId);
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Outlet", entityId: outletId, outletId, before: { reservationDurationMins: before.durationMins, reservationGraceMins: before.graceMins }, after: { reservationDurationMins: after.durationMins, reservationGraceMins: after.graceMins } });
    return { durationMins: after.durationMins, graceMins: after.graceMins };
  });
}

// ---------------- Waitlist ----------------

const waitlistSchema = z.object({
  outletId: z.string(),
  customerName: z.string().min(1),
  phone: z.string().optional(),
  partySize: z.number().int().positive(),
  estWaitMins: z.number().int().nonnegative().default(15),
});

export async function createWaitlistEntry(ctx: AccessContext, input: z.input<typeof waitlistSchema>, db: Client = prisma) {
  const data = waitlistSchema.parse(input);
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "reservation.manage", data.outletId);
  return runInTx(db, async (tx) => {
    const entry = await tx.waitlistEntry.create({ data: { organizationId: ctx.organizationId, ...data, status: "WAITING" } });
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "WaitlistEntry", entityId: entry.id, outletId: data.outletId, after: { partySize: data.partySize } });
    return entry;
  });
}

async function loadEntry(tx: Tx, ctx: AccessContext, entryId: string) {
  const entry = await tx.waitlistEntry.findUnique({ where: { id: entryId } });
  if (!entry || entry.organizationId !== ctx.organizationId) throw new NotFoundError("Waitlist entry not found");
  assertOutletAccess(ctx, entry.outletId);
  assertCan(ctx, "reservation.manage", entry.outletId);
  return entry;
}

async function setWaitlistStatus(ctx: AccessContext, entryId: string, to: Exclude<WaitStatus, "SEATED" | "WAITING">, db: Client) {
  return runInTx(db, async (tx) => {
    const entry = await loadEntry(tx, ctx, entryId);
    assertTransition(WAITLIST_TRANSITIONS, entry.status as WaitStatus, to, "waitlist");
    const updated = await tx.waitlistEntry.update({ where: { organizationId: ctx.organizationId, id: entryId }, data: { status: to } });
    await writeAudit(tx, ctx, { action: to === "CANCELLED" ? "VOID" : "UPDATE", entityType: "WaitlistEntry", entityId: entryId, outletId: entry.outletId, before: { status: entry.status }, after: { status: to } });
    return updated;
  });
}

/** Remote/phone waitlist party has turned up at the door. */
export const markWaitlistArrived = (ctx: AccessContext, id: string, db: Client = prisma) => setWaitlistStatus(ctx, id, "ARRIVED", db);
/** Party walked away before being seated. */
export const markWaitlistLeft = (ctx: AccessContext, id: string, db: Client = prisma) => setWaitlistStatus(ctx, id, "LEFT", db);
/** Entry cancelled by guest or staff. */
export const cancelWaitlistEntry = (ctx: AccessContext, id: string, db: Client = prisma) => setWaitlistStatus(ctx, id, "CANCELLED", db);

/**
 * Promote a waiting party to a table: validates capacity, that the table is
 * free right now and not reserved for someone else within the window, then
 * creates a SEATED reservation (source WAITLIST, the party's name and phone) and
 * marks the table OCCUPIED.
 */
export async function promoteWaitlistEntry(ctx: AccessContext, entryId: string, tableId: string, db: Client = prisma) {
  return runInTx(db, async (tx) => {
    const entry = await loadEntry(tx, ctx, entryId);
    assertTransition(WAITLIST_TRANSITIONS, entry.status as WaitStatus, "SEATED", "waitlist");
    const reservation = await seatNowTx(tx, ctx, entry.outletId, tableId, entry.partySize, { source: "WAITLIST", guestName: entry.customerName, guestPhone: entry.phone });
    await tx.waitlistEntry.update({ where: { organizationId: ctx.organizationId, id: entryId }, data: { status: "SEATED" } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "WaitlistEntry", entityId: entryId, outletId: entry.outletId, before: { status: entry.status }, after: { status: "SEATED", tableId, reservationId: reservation.id } });
    return reservation;
  });
}

export function listWaitlist(db: PrismaClient, ctx: AccessContext, outletId: string) {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "reservation.manage", outletId);
  return db.waitlistEntry.findMany({
    where: { organizationId: ctx.organizationId, outletId, status: { in: ["WAITING", "ARRIVED"] } },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: 200,
  });
}
