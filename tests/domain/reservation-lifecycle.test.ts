/**
 * Reservations on RESTORA Desktop (Phase 2), against the real services and database:
 *
 *  C1 booking details (name-only guests, phone, duration, requests, staff notes, source)   L1 lifecycle and stamps
 *  L2 invalid transitions fail and change nothing      D1 per-booking duration and overlap     R1 reschedule / edit
 *  R2 two people changing bookings at once             M1 bookings across midnight (Asia/Kolkata business days)
 *  G1 late flag, told once, never auto-cancelled       W1 walk-ins and the waitlist             O1 running orders are never displaced
 *  P1 permissions and tenants   H1 history   S1 settings   X1 bookings made before rc.5 (legacy rows)   K1 restart
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import {
  createReservation, confirmReservation, checkInReservation, cancelReservation, noShowReservation, completeReservation, seatReservation,
  updateReservation, seatWalkIn, getReservationHistory, listReservations, runReservationLateCheck, getReservationSettings, updateReservationSettings,
  createWaitlistEntry, promoteWaitlistEntry, occupancySlots,
} from "@/server/services/reservations";
import { listNotifications } from "@/server/services/notifications";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { businessDayRange } from "@/domain/time";

const RUN = Date.now().toString(36);
let orgId: string, A: string, B: string;
let sys: AccessContext, cashier: AccessContext, manager: AccessContext, kitchen: AccessContext, accountant: AccessContext, cashierB: AccessContext, foreign: AccessContext;
let tableNo = 0;
const role = (r: string, outletId: string): AccessContext => ({ userId: `${r}-${outletId}-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: [r], outletRoles: { [outletId]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const mkTable = async (capacity = 4, outletId = A) => (await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId, code: `L${++tableNo}`, capacity } })).id;
/** A fixed day far ahead: 2031-06-<day> at hh:mm in India (UTC+05:30). */
const ist = (day: number, hh: number, mm = 0) => new Date(Date.UTC(2031, 5, day, hh, mm) - 330 * 60000);
const minsAgo = (m: number) => new Date(Date.now() - m * 60000);
const row = (id: string) => prisma.reservation.findUniqueOrThrow({ where: { id } });
const slotsOf = (id: string) => prisma.reservationSlot.findMany({ where: { reservationId: id }, orderBy: { slot: "asc" } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Life Org ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `LA${RUN}`, name: "Life A", timezone: "Asia/Kolkata" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `LB${RUN}`, name: "Life B", timezone: "Asia/Kolkata" } })).id;
  sys = systemContext(orgId, [A, B]);
  cashier = role("CASHIER", A); manager = role("MANAGER", A); kitchen = role("KITCHEN", A); accountant = role("ACCOUNTANT", A); cashierB = role("CASHIER", B);
  foreign = systemContext((await prisma.organization.create({ data: { name: `Life Other ${RUN}` } })).id, []);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("C1. what a booking records", () => {
  it("a name-only guest with a phone, special requests, staff notes and a source; the outlet's 90 minutes by default", async () => {
    const t = await mkTable();
    const r = await createReservation(cashier, { outletId: A, tableId: t, partySize: 3, reservedAt: ist(2, 19), guestName: "  Asha Rao ", guestPhone: "+91 98450 12345", notes: "Window seat, nut allergy", staffNotes: "Regular; prefers T4", source: "PHONE" });
    expect(r).toMatchObject({ guestName: "Asha Rao", guestPhone: "+91 98450 12345", notes: "Window seat, nut allergy", staffNotes: "Regular; prefers T4", source: "PHONE", durationMins: 90, status: "BOOKED", customerId: null, createdById: cashier.userId });
    expect(await slotsOf(r.id)).toHaveLength(6); // 19:00 .. 20:15
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: r.id, action: "CREATE" } });
    expect(JSON.parse(audit.after!)).toMatchObject({ durationMins: 90, source: "PHONE", partySize: 3 });
  });

  it("refuses a bad phone, an unknown source, a duration outside 15 minutes .. 8 hours, and bookings in the past", async () => {
    const base = { outletId: A, partySize: 2, reservedAt: ist(3, 13) };
    await expect(createReservation(cashier, { ...base, guestPhone: "call me maybe" })).rejects.toThrow();
    await expect(createReservation(cashier, { ...base, source: "CARRIER_PIGEON" as never })).rejects.toThrow();
    await expect(createReservation(cashier, { ...base, durationMins: 10 })).rejects.toThrow();
    await expect(createReservation(cashier, { ...base, durationMins: 481 })).rejects.toThrow();
    await expect(createReservation(cashier, { ...base, reservedAt: minsAgo(61) })).rejects.toBeInstanceOf(ValidationError);
    await expect(createReservation(cashier, { ...base, partySize: 0 })).rejects.toThrow();
    expect(await prisma.reservation.count({ where: { outletId: A, reservedAt: ist(3, 13) } })).toBe(0);
  });
});

describe("L1. the lifecycle, stamped", () => {
  it("booked -> confirmed -> arrived -> seated -> completed: each step stamped and audited; the table is held from when they sat down", async () => {
    const t = await mkTable();
    const r = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: new Date(Date.now() + 10 * 60000), guestName: "Imran" });
    await confirmReservation(cashier, r.id);
    const arrived = await checkInReservation(cashier, r.id);
    expect(arrived.status).toBe("ARRIVED");
    expect(arrived.arrivedAt).toBeInstanceOf(Date);
    const seated = await seatReservation(cashier, r.id);
    expect(seated).toMatchObject({ status: "SEATED", tableId: t });
    expect(seated.seatedAt!.getTime()).toBeGreaterThanOrEqual(arrived.arrivedAt!.getTime());
    expect(seated.arrivedAt!.getTime()).toBe(arrived.arrivedAt!.getTime()); // arrival is not overwritten by seating
    // Held from now (they sat down early): the first slot is the current one.
    const slots = await slotsOf(r.id);
    expect(slots[0].slot.getTime()).toBe(occupancySlots(seated.seatedAt!, 90)[0].getTime());
    expect((await prisma.restaurantTable.findUniqueOrThrow({ where: { id: t } })).status).toBe("OCCUPIED");
    const done = await completeReservation(cashier, r.id);
    expect(done.completedAt).toBeInstanceOf(Date);
    expect(await slotsOf(r.id)).toHaveLength(0);
    const steps = await prisma.auditLog.findMany({ where: { entityId: r.id }, orderBy: { createdAt: "asc" } });
    expect(steps.map((s) => JSON.parse(s.after ?? "{}").status).filter(Boolean)).toEqual(["CONFIRMED", "ARRIVED", "SEATED", "COMPLETED"]);
  });

  it("a cancellation keeps its reason and frees the table's time; a no-show is a person's decision and is stamped", async () => {
    const t = await mkTable();
    const a = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(4, 20) });
    const c = await cancelReservation(cashier, a.id, prisma, { reason: "Guest called: flight delayed" });
    expect(c).toMatchObject({ status: "CANCELLED", cancelReason: "Guest called: flight delayed" });
    expect(c.cancelledAt).toBeInstanceOf(Date);
    expect(await slotsOf(a.id)).toHaveLength(0);
    await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(4, 20) }); // the time is free again
    const b = await createReservation(cashier, { outletId: A, partySize: 2, reservedAt: ist(4, 21) });
    const n = await noShowReservation(manager, b.id);
    expect(n.status).toBe("NO_SHOW");
    expect(n.noShowAt).toBeInstanceOf(Date);
  });
});

describe("L2. a step that is not allowed fails and changes nothing", () => {
  it("arrived guests are not no-shows; seated parties are not cancelled; finished bookings stay finished", async () => {
    const t = await mkTable();
    const r = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: new Date(Date.now() + 5 * 60000) });
    await checkInReservation(cashier, r.id);
    await expect(noShowReservation(cashier, r.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(checkInReservation(cashier, r.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(confirmReservation(cashier, r.id)).rejects.toBeInstanceOf(ValidationError);
    await seatReservation(cashier, r.id);
    await expect(cancelReservation(cashier, r.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(noShowReservation(cashier, r.id)).rejects.toBeInstanceOf(ValidationError);
    await completeReservation(cashier, r.id);
    for (const step of [confirmReservation, checkInReservation, cancelReservation, noShowReservation, completeReservation]) await expect(step(cashier, r.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(seatReservation(cashier, r.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(updateReservation(cashier, r.id, { notes: "late edit" })).rejects.toBeInstanceOf(ValidationError);
    expect((await row(r.id)).status).toBe("COMPLETED");
    await expect(cancelReservation(cashier, r.id, prisma, { bogus: 1 } as never)).rejects.toThrow(); // unknown fields are refused, not ignored
  });
});

describe("D1. each booking holds its table for its own duration", () => {
  it("60 minutes at 19:00 leaves 20:00 free; 120 minutes at 19:00 blocks 20:00; the boundary is exact (20:00 to 20:00 is not an overlap)", async () => {
    const t = await mkTable();
    const short = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(5, 19), durationMins: 60 });
    expect(await slotsOf(short.id)).toHaveLength(4);
    const next = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(5, 20) });
    expect(next.durationMins).toBe(90);
    const t2 = await mkTable();
    await createReservation(cashier, { outletId: A, tableId: t2, partySize: 2, reservedAt: ist(5, 19), durationMins: 120 });
    await expect(createReservation(cashier, { outletId: A, tableId: t2, partySize: 2, reservedAt: ist(5, 20) })).rejects.toThrow(/double-booking/);
    await expect(createReservation(cashier, { outletId: A, tableId: t2, partySize: 2, reservedAt: ist(5, 18), durationMins: 61 })).rejects.toThrow(/double-booking/);
    await createReservation(cashier, { outletId: A, tableId: t2, partySize: 2, reservedAt: ist(5, 18), durationMins: 60 });
    await createReservation(cashier, { outletId: A, tableId: t2, partySize: 2, reservedAt: ist(5, 21) });
  });

  it("lengthening a booking into the next one is refused and the booking keeps its table, time and locks", async () => {
    const t = await mkTable();
    const first = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(6, 19) });
    await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(6, 21) });
    const before = await slotsOf(first.id);
    await expect(updateReservation(cashier, first.id, { durationMins: 150 })).rejects.toThrow(/double-booking/);
    expect(await row(first.id)).toMatchObject({ durationMins: 90, tableId: t });
    expect((await slotsOf(first.id)).map((s) => s.slot.getTime())).toEqual(before.map((s) => s.slot.getTime()));
    expect((await updateReservation(cashier, first.id, { durationMins: 120 })).durationMins).toBe(120); // exactly up to 21:00 is fine
    expect(await slotsOf(first.id)).toHaveLength(8);
  });
});

describe("R1. rescheduling and editing", () => {
  it("moves the date, time, table and party size in one step; the locks follow; party size is checked against the table", async () => {
    const [t4, t6] = [await mkTable(4), await mkTable(6)];
    const r = await createReservation(cashier, { outletId: A, tableId: t4, partySize: 4, reservedAt: ist(7, 13) });
    await expect(updateReservation(cashier, r.id, { partySize: 6 })).rejects.toThrow(/exceeds table capacity/);
    const moved = await updateReservation(cashier, r.id, { reservedAt: ist(8, 20), tableId: t6, partySize: 6, durationMins: 105, staffNotes: "Birthday cake at 21:00" });
    expect(moved).toMatchObject({ tableId: t6, partySize: 6, durationMins: 105, staffNotes: "Birthday cake at 21:00" });
    const slots = await slotsOf(r.id);
    expect(slots.every((s) => s.tableId === t6)).toBe(true);
    expect(slots[0].slot.getTime()).toBe(ist(8, 20).getTime());
    expect(slots).toHaveLength(7);
    // The old table and time are free again; the new ones are not.
    await createReservation(cashier, { outletId: A, tableId: t4, partySize: 4, reservedAt: ist(7, 13) });
    await expect(createReservation(cashier, { outletId: A, tableId: t6, partySize: 2, reservedAt: ist(8, 21) })).rejects.toThrow(/double-booking/);
    const audit = await prisma.auditLog.findMany({ where: { entityId: r.id, action: "UPDATE" } });
    expect(JSON.parse(audit.at(-1)!.after!)).toMatchObject({ rescheduled: true, partySize: 6, durationMins: 105 });
  });

  it("a reschedule into someone else's time fails and leaves the booking exactly as it was", async () => {
    const t = await mkTable();
    const mine = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(9, 12) });
    await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(9, 19) });
    await expect(updateReservation(cashier, mine.id, { reservedAt: ist(9, 18) })).rejects.toThrow(/double-booking/);
    const after = await row(mine.id);
    expect(after.reservedAt.getTime()).toBe(ist(9, 12).getTime());
    expect((await slotsOf(mine.id))[0].slot.getTime()).toBe(ist(9, 12).getTime());
  });

  it("taking the table off a booking releases its locks; an arrived party may change table but not time; a seated one only its stay", async () => {
    const t = await mkTable();
    const r = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(10, 19) });
    await updateReservation(cashier, r.id, { tableId: null });
    expect(await slotsOf(r.id)).toHaveLength(0);
    const now = await createReservation(cashier, { outletId: A, tableId: await mkTable(), partySize: 2, reservedAt: new Date(Date.now() + 5 * 60000) });
    await checkInReservation(cashier, now.id);
    await expect(updateReservation(cashier, now.id, { reservedAt: new Date(Date.now() + 60 * 60000) })).rejects.toThrow(/arrived/);
    const other = await mkTable();
    expect((await updateReservation(cashier, now.id, { tableId: other })).tableId).toBe(other);
    await seatReservation(cashier, now.id);
    await expect(updateReservation(cashier, now.id, { tableId: t })).rejects.toThrow(/seated/);
    expect((await updateReservation(cashier, now.id, { durationMins: 150, notes: "Staying for dessert" })).durationMins).toBe(150);
    expect(await slotsOf(now.id)).toHaveLength(occupancySlots((await row(now.id)).seatedAt!, 150).length);
  });
});

describe("R2. two people changing bookings at the same moment", () => {
  it("two bookings moved into the same table and time at once: exactly one moves, the other keeps its old time", async () => {
    const t = await mkTable();
    const [a, b] = [await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(11, 12) }), await createReservation(manager, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(11, 15) })];
    const results = await Promise.allSettled([updateReservation(cashier, a.id, { reservedAt: ist(11, 20) }), updateReservation(manager, b.id, { reservedAt: ist(11, 20, 30) })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(ValidationError);
    const rows = await prisma.reservation.findMany({ where: { id: { in: [a.id, b.id] } } });
    const evening = rows.filter((r) => r.reservedAt.getTime() >= ist(11, 20).getTime());
    expect(evening).toHaveLength(1);
    // The locks agree with the rows: no slot is held twice, and each booking holds its own.
    const all = await prisma.reservationSlot.findMany({ where: { tableId: t } });
    expect(new Set(all.map((s) => s.slot.getTime())).size).toBe(all.length);
    for (const r of rows) expect((await slotsOf(r.id))[0].slot.getTime()).toBe(Math.floor(r.reservedAt.getTime() / 900000) * 900000);
  });

  it("five bookings of overlapping times and lengths at once: exactly one holds the table", async () => {
    const t = await mkTable();
    // Every window covers 19:35-19:45, so they all overlap each other: exactly one can win.
    const tries = [[19, 0, 90], [19, 30, 60], [18, 45, 60], [19, 35, 30], [19, 15, 120]] as const;
    const results = await Promise.allSettled(tries.map(([h, m, d], i) => createReservation(i % 2 ? manager : cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(12, h, m), durationMins: d })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(ValidationError);
    expect(await prisma.reservation.count({ where: { tableId: t, status: "BOOKED" } })).toBe(1);
  });

  it("bookings that fit side by side all succeed at once; whatever succeeds never overlaps", async () => {
    const t = await mkTable();
    // 18:45-19:30 and 20:00-20:30 fit together; the other three overlap one of them.
    const tries = [[18, 45, 45], [20, 0, 30], [19, 0, 90], [19, 30, 60], [19, 15, 120]] as const;
    const results = await Promise.allSettled(tries.map(([h, m, d], i) => createReservation(i % 2 ? manager : cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(20, h, m), durationMins: d })));
    for (const r of results) if (r.status === "rejected") expect(r.reason).toBeInstanceOf(ValidationError);
    const won = (await prisma.reservation.findMany({ where: { tableId: t, status: "BOOKED" }, orderBy: { reservedAt: "asc" } })).map((r) => [r.reservedAt.getTime(), r.reservedAt.getTime() + r.durationMins * 60000]);
    expect(won.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < won.length; i++) expect(won[i][0]).toBeGreaterThanOrEqual(won[i - 1][1]);
    const slots = await prisma.reservationSlot.findMany({ where: { tableId: t } });
    expect(new Set(slots.map((s) => s.slot.getTime())).size).toBe(slots.length);
  });

  it("an edit made from an older screen is refused instead of overwriting the newer one; the same version twice at once: one wins", async () => {
    const r = await createReservation(cashier, { outletId: A, partySize: 2, reservedAt: ist(13, 19) });
    const seen = r.updatedAt;
    await updateReservation(manager, r.id, { partySize: 3, expectedUpdatedAt: seen });
    await expect(updateReservation(cashier, r.id, { partySize: 5, expectedUpdatedAt: seen })).rejects.toBeInstanceOf(ConflictError);
    await expect(cancelReservation(cashier, r.id, prisma, { expectedUpdatedAt: seen })).rejects.toBeInstanceOf(ConflictError);
    expect((await row(r.id)).partySize).toBe(3);
    const fresh = (await row(r.id)).updatedAt;
    await new Promise((res) => setTimeout(res, 5)); // a distinct updatedAt for the winner
    const both = await Promise.allSettled([updateReservation(cashier, r.id, { partySize: 4, expectedUpdatedAt: fresh }), updateReservation(manager, r.id, { partySize: 6, expectedUpdatedAt: fresh })]);
    expect(both.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((both.find((x) => x.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
  });
});

describe("M1. bookings across midnight, in the outlet's time zone", () => {
  it("23:30 for two hours holds the table past midnight; it belongs to the evening's business day in Asia/Kolkata", async () => {
    const t = await mkTable();
    const late = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(14, 23, 30), durationMins: 120 });
    await expect(createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(15, 0, 30) })).rejects.toThrow(/double-booking/);
    await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(15, 1, 30) });
    expect((await slotsOf(late.id)).at(-1)!.slot.getTime()).toBe(ist(15, 1, 15).getTime());
    const d14 = businessDayRange("2031-06-14", "Asia/Kolkata");
    const d15 = businessDayRange("2031-06-15", "Asia/Kolkata");
    expect(d14.start.toISOString()).toBe("2031-06-13T18:30:00.000Z");
    const on14 = await listReservations(prisma, cashier, { outletId: A, from: d14.start, to: new Date(d14.end.getTime() - 1) });
    const on15 = await listReservations(prisma, cashier, { outletId: A, from: d15.start, to: new Date(d15.end.getTime() - 1) });
    expect(on14.items.map((r) => r.id)).toContain(late.id);
    expect(on15.items.map((r) => r.id)).not.toContain(late.id);
    expect(on14.items.find((r) => r.id === late.id)!.endsAt.getTime()).toBe(ist(15, 1, 30).getTime());
  });
});

describe("G1. a guest past the grace period", () => {
  it("is flagged late on the list; staff are told once (two checks at once included); the booking is never cancelled or no-showed", async () => {
    const t = await mkTable();
    const late = await createReservation(cashier, { outletId: A, tableId: t, partySize: 4, reservedAt: minsAgo(20), guestName: "Late Larry" });
    const onTime = await createReservation(cashier, { outletId: A, partySize: 2, reservedAt: minsAgo(10), guestName: "Within Grace" });
    const arrived = await createReservation(cashier, { outletId: A, partySize: 2, reservedAt: minsAgo(30), guestName: "Already Here" });
    await checkInReservation(cashier, arrived.id);
    const list = await listReservations(prisma, cashier, { outletId: A, from: minsAgo(60), to: new Date() });
    const flag = (id: string) => list.items.find((r) => r.id === id)!;
    expect(flag(late.id)).toMatchObject({ late: true });
    expect(flag(late.id).minutesLate).toBeGreaterThanOrEqual(20);
    expect(flag(onTime.id).late).toBe(false);
    expect(flag(arrived.id).late).toBe(false);
    expect(list.graceMins).toBe(15);

    const runs = await Promise.all([runReservationLateCheck(prisma, new Date(), A), runReservationLateCheck(prisma, new Date(), A)]);
    expect(runs.reduce((s, r) => s + r.notified, 0)).toBe(1);
    expect((await runReservationLateCheck(prisma, new Date(), A)).notified).toBe(0); // the next tick says nothing new
    const told = await prisma.notification.findMany({ where: { organizationId: orgId, outletId: A, title: "Guest running late" } });
    expect(told).toHaveLength(1);
    expect(told[0].body).toMatch(/Late Larry, party of 4, .* is 2\d min late/);
    expect(await row(late.id)).toMatchObject({ status: "BOOKED" });
    expect((await row(late.id)).lateNotifiedAt).toBeInstanceOf(Date);
    // The host stand sees it (the cashier now runs it); the kitchen does not.
    expect((await listNotifications(prisma, cashier, { outletId: A })).some((n) => n.title === "Guest running late")).toBe(true);
    expect((await listNotifications(prisma, kitchen, { outletId: A })).some((n) => n.title === "Guest running late")).toBe(false);
    // A person decides: seat them, or mark them a no-show.
    await seatReservation(cashier, late.id);
    expect((await row(late.id)).status).toBe("SEATED");
  });

  it("the grace period is the outlet's setting; moving a late booking to later makes it on time again (and it may be told again)", async () => {
    const managerB = role("MANAGER", B);
    await updateReservationSettings(managerB, B, { graceMins: 30 });
    const r = await createReservation(cashierB, { outletId: B, partySize: 2, reservedAt: minsAgo(20) });
    expect((await runReservationLateCheck(prisma, new Date(), B)).notified).toBe(0);
    expect((await listReservations(prisma, cashierB, { outletId: B })).items.find((x) => x.id === r.id)!.late).toBe(false);
    await updateReservationSettings(managerB, B, { graceMins: 15 });
    expect((await runReservationLateCheck(prisma, new Date(), B)).notified).toBe(1);
    const moved = await updateReservation(cashierB, r.id, { reservedAt: new Date(Date.now() + 30 * 60000) });
    expect(moved.lateNotifiedAt).toBeNull();
    expect((await listReservations(prisma, cashierB, { outletId: B })).items.find((x) => x.id === r.id)!.late).toBe(false);
  });
});

describe("W1. walk-ins and the waitlist", () => {
  it("a walk-in sits down now at a free table; the table is occupied and held for the outlet's duration", async () => {
    const t = await mkTable(4);
    const w = await seatWalkIn(cashier, { outletId: A, tableId: t, partySize: 3, guestName: "Two tops", notes: "High chair" });
    expect(w).toMatchObject({ status: "SEATED", source: "WALK_IN", guestName: "Two tops", durationMins: 90 });
    expect(w.seatedAt).toBeInstanceOf(Date);
    expect((await prisma.restaurantTable.findUniqueOrThrow({ where: { id: t } })).status).toBe("OCCUPIED");
    await expect(seatWalkIn(cashier, { outletId: A, tableId: t, partySize: 2 })).rejects.toBeInstanceOf(ValidationError); // occupied
    await expect(seatWalkIn(cashier, { outletId: A, tableId: await mkTable(2), partySize: 3 })).rejects.toThrow(/capacity/);
  });

  it("a walk-in cannot take a table booked for someone arriving soon; a waitlist party is seated with its name, phone and source", async () => {
    const t = await mkTable();
    await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: new Date(Date.now() + 45 * 60000) });
    await expect(seatWalkIn(cashier, { outletId: A, tableId: t, partySize: 2 })).rejects.toThrow(/double-booking/);
    expect((await seatWalkIn(cashier, { outletId: A, tableId: t, partySize: 2, durationMins: 30 })).durationMins).toBe(30); // a quick coffee fits
    const e = await createWaitlistEntry(cashier, { outletId: A, customerName: "Neha", phone: "9845012345", partySize: 2 });
    const seated = await promoteWaitlistEntry(cashier, e.id, await mkTable());
    expect(seated).toMatchObject({ source: "WAITLIST", guestName: "Neha", guestPhone: "9845012345", status: "SEATED", notes: null });
  });
});

describe("O1. a booking never displaces a running order", () => {
  it("seating at a table with an order is refused and the order is untouched; completing the booking keeps the order and the table", async () => {
    const t = await mkTable();
    const order = await createOrder(sys, { outletId: A, tableId: t });
    await addOrderItem(sys, order.id, { name: "Thali", qty: 1, unitPrice: 200 });
    const r = await createReservation(cashier, { outletId: A, partySize: 2, reservedAt: new Date(Date.now() + 5 * 60000) });
    await expect(seatReservation(cashier, r.id, t)).rejects.toThrow(/active order|OCCUPIED/);
    await expect(seatWalkIn(cashier, { outletId: A, tableId: t, partySize: 2 })).rejects.toBeInstanceOf(ValidationError);
    const o = await prisma.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true } });
    expect(o).toMatchObject({ tableId: t, status: "OPEN" });
    expect(o.items).toHaveLength(1);
    // The party at another table finishes while its order runs: the order and the table stay as they are.
    const t2 = await mkTable();
    const seated = await createReservation(cashier, { outletId: A, tableId: t2, partySize: 2, reservedAt: new Date(Date.now() + 5 * 60000) });
    await seatReservation(cashier, seated.id);
    const running = await createOrder(sys, { outletId: A, tableId: t2 });
    await addOrderItem(sys, running.id, { name: "Dosa", qty: 2, unitPrice: 90 });
    await completeReservation(cashier, seated.id);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: running.id } })).status).toBe("OPEN");
    expect((await prisma.restaurantTable.findUniqueOrThrow({ where: { id: t2 } })).status).toBe("OCCUPIED");
  });
});

describe("P1. permissions and tenants", () => {
  it("the cashier runs the host stand; the kitchen and the accountant cannot; another outlet and another restaurant cannot see it", async () => {
    const t = await mkTable();
    const r = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(16, 19) });
    for (const who of [kitchen, accountant]) {
      await expect(createReservation(who, { outletId: A, partySize: 2, reservedAt: ist(16, 20) })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(updateReservation(who, r.id, { partySize: 3 })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(cancelReservation(who, r.id)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listReservations(prisma, who, { outletId: A })).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(updateReservation(cashierB, r.id, { partySize: 3 })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listReservations(prisma, cashierB, { outletId: A })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(updateReservation(foreign, r.id, { partySize: 3 })).rejects.toBeInstanceOf(NotFoundError);
    await expect(getReservationHistory(prisma, foreign, r.id)).rejects.toBeInstanceOf(NotFoundError);
    // Settings are the manager's; the cashier reads them.
    await expect(updateReservationSettings(cashier, A, { graceMins: 5 })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await getReservationSettings(prisma, cashier, A)).toEqual({ durationMins: 90, graceMins: 15 });
    // The cashier gained bookings only: no refunds, no purchasing, no settings.
    const { can } = await import("@/server/auth/rbac");
    for (const p of ["payment.refund", "purchase.create", "purchase.approve", "outlet.manage", "staff.manage", "finance.reconcile"] as const) expect(can(cashier, p, A)).toBe(false);
    expect((await row(r.id)).partySize).toBe(2);
  });
});

describe("H1. history", () => {
  it("every change to a booking, who made it and when; the guest's other bookings by customer or phone", async () => {
    const t = await mkTable(6);
    const first = await createReservation(cashier, { outletId: A, partySize: 2, reservedAt: ist(17, 13), guestName: "Ravi", guestPhone: "9000000001" });
    await cancelReservation(cashier, first.id, prisma, { reason: "Rain" });
    const r = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(18, 19), guestName: "Ravi", guestPhone: "9000000001" });
    await updateReservation(manager, r.id, { partySize: 5, reservedAt: ist(18, 20) });
    await confirmReservation(cashier, r.id);
    const h = await getReservationHistory(prisma, cashier, r.id);
    expect(h.events.map((e) => e.action)).toEqual(["CREATE", "UPDATE", "UPDATE"]);
    expect(h.events[1].before).toMatchObject({ partySize: 2 });
    expect(h.events[1].after).toMatchObject({ partySize: 5, rescheduled: true });
    expect(h.guestHistory.map((g) => [g.id, g.status])).toEqual([[first.id, "CANCELLED"]]);
  });
});

describe("X1. bookings made before rc.5", () => {
  it("a row with only the old columns lists, holds 90 minutes, edits, seats and completes; the late check ignores old history", async () => {
    const t = await mkTable();
    const legacy = await prisma.reservation.create({ data: { organizationId: orgId, outletId: A, tableId: t, partySize: 2, reservedAt: ist(19, 19), status: "CONFIRMED", notes: "old note" } });
    expect(legacy).toMatchObject({ durationMins: 90, source: null, guestName: null, arrivedAt: null });
    const listed = (await listReservations(prisma, cashier, { outletId: A, from: ist(19, 0), to: ist(19, 23) })).items.find((r) => r.id === legacy.id)!;
    expect(listed.endsAt.getTime()).toBe(ist(19, 20, 30).getTime());
    // No slots were ever taken for it: the exact check still protects its time.
    await expect(createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: ist(19, 20) })).rejects.toThrow(/double-booking/);
    expect((await updateReservation(cashier, legacy.id, { guestName: "Old Guest" })).guestName).toBe("Old Guest");
    const ancient = await prisma.reservation.create({ data: { organizationId: orgId, outletId: A, partySize: 2, reservedAt: new Date(Date.now() - 3 * 86400_000), status: "BOOKED" } });
    await runReservationLateCheck(prisma, new Date(), A);
    expect((await row(ancient.id)).lateNotifiedAt).toBeNull();
  });
});

describe("K1. restart", () => {
  it("bookings, their stamps and their locks are read back the same after the database connection is reopened", async () => {
    const t = await mkTable();
    const r = await createReservation(cashier, { outletId: A, tableId: t, partySize: 2, reservedAt: new Date(Date.now() + 5 * 60000), guestName: "Persist", durationMins: 75 });
    await checkInReservation(cashier, r.id);
    const before = { row: await row(r.id), slots: (await slotsOf(r.id)).length };
    await prisma.$disconnect();
    await prisma.$connect();
    const after = await row(r.id);
    expect(after).toEqual(before.row);
    expect((await slotsOf(r.id)).length).toBe(before.slots);
    await seatReservation(cashier, r.id);
  });
});
