/**
 * Reservation double-booking under concurrency: ReservationSlot locks with a
 * unique (tableId, slot) constraint back the read-then-write overlap check.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { createReservation, cancelReservation, assignTable, occupancySlots } from "@/server/services/reservations";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, t1: string, t2: string, ctx: AccessContext;
const at = (h: number) => new Date(Date.UTC(2031, 5, 1, h, 5));

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Conc Org ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `CC${RUN}`, name: "C" } })).id;
  ctx = systemContext(orgId, [outletId]);
  t1 = (await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId, code: "C1", capacity: 4 } })).id;
  t2 = (await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId, code: "C2", capacity: 4 } })).id;
});

afterAll(async () => { await prisma.$disconnect(); });

describe("reservation concurrency", () => {
  it("occupancy slots are the 15-minute slots whose midpoint the window covers", () => {
    const slots = occupancySlots(at(19)); // 19:05-20:35 covers the midpoints 19:07:30 .. 20:22:30
    expect(slots[0].toISOString()).toBe("2031-06-01T19:00:00.000Z");
    expect(slots.at(-1)!.toISOString()).toBe("2031-06-01T20:15:00.000Z");
    expect(slots).toHaveLength(6);
    // An aligned window claims exactly its own slots; the shortest booking still claims one.
    expect(occupancySlots(new Date(Date.UTC(2031, 5, 1, 19, 0)), 90)).toHaveLength(6);
    expect(occupancySlots(new Date(Date.UTC(2031, 5, 1, 19, 7)), 15)).toHaveLength(1);
    // Windows that only touch end to start never share a slot, at any minute.
    for (let m = 0; m < 60; m++) {
      const a = new Date(Date.UTC(2031, 5, 1, 19, m));
      const end = new Date(a.getTime() + 95 * 60000);
      const taken = new Set(occupancySlots(a, 95).map((d) => d.getTime()));
      expect(occupancySlots(end, 60).some((d) => taken.has(d.getTime()))).toBe(false);
    }
  });

  it("five simultaneous bookings of one table/time produce exactly one reservation", async () => {
    const attempts = await Promise.allSettled(Array.from({ length: 5 }, (_, i) => createReservation(ctx, { outletId, tableId: t1, partySize: 2, reservedAt: at(19), notes: `attempt ${i}` })));
    expect(attempts.filter((a) => a.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.reservation.count({ where: { tableId: t1, status: "BOOKED" } })).toBe(1);
    const res = await prisma.reservation.findFirstOrThrow({ where: { tableId: t1, status: "BOOKED" } });
    expect(await prisma.reservationSlot.count({ where: { reservationId: res.id } })).toBe(6);
  });

  it("cancelling releases the slots so the table can be booked again", async () => {
    const res = await prisma.reservation.findFirstOrThrow({ where: { tableId: t1, status: "BOOKED" } });
    await cancelReservation(ctx, res.id);
    expect(await prisma.reservationSlot.count({ where: { reservationId: res.id } })).toBe(0);
    await createReservation(ctx, { outletId, tableId: t1, partySize: 2, reservedAt: at(19) });
  });

  // 2026-10-27: claiming every slot a window touched refused a booking that only met the previous one end to start
  // (a party at 19:10 for 90 minutes held 20:30; a booking at 20:40 hit the slot lock with the table free).
  it("a booking starting when the previous one ends is accepted at any minute; a real overlap is still refused", async () => {
    const t = (await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId, code: "C3", capacity: 4 } })).id;
    const min = (h: number, m: number) => new Date(Date.UTC(2031, 5, 2, h, m));
    await createReservation(ctx, { outletId, tableId: t, partySize: 2, reservedAt: min(19, 10), durationMins: 90 });
    await createReservation(ctx, { outletId, tableId: t, partySize: 2, reservedAt: min(20, 40), durationMins: 60 });
    await createReservation(ctx, { outletId, tableId: t, partySize: 2, reservedAt: min(18, 3), durationMins: 67 }); // ends 19:10
    await expect(createReservation(ctx, { outletId, tableId: t, partySize: 2, reservedAt: min(20, 30), durationMins: 30 })).rejects.toThrow(/double-booking/);
    await expect(createReservation(ctx, { outletId, tableId: t, partySize: 2, reservedAt: min(21, 39), durationMins: 15 })).rejects.toThrow(/double-booking/); // 1 minute of overlap
    expect(await prisma.reservation.count({ where: { tableId: t, status: "BOOKED" } })).toBe(3);
  });

  it("two bookings overlapping by less than a slot, made at once: exactly one holds the table", async () => {
    const t = (await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId, code: "C4", capacity: 4 } })).id;
    // 19:00-19:20 and 19:14-19:45 share six minutes but no slot midpoint: only the exact check can refuse the second.
    const results = await Promise.allSettled([
      createReservation(ctx, { outletId, tableId: t, partySize: 2, reservedAt: new Date(Date.UTC(2031, 5, 3, 19, 0)), durationMins: 20 }),
      createReservation(ctx, { outletId, tableId: t, partySize: 2, reservedAt: new Date(Date.UTC(2031, 5, 3, 19, 14)), durationMins: 31 }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await prisma.reservation.count({ where: { tableId: t, status: "BOOKED" } })).toBe(1);
  });

  it("reassigning a table moves the slot locks", async () => {
    const r = await createReservation(ctx, { outletId, tableId: t2, partySize: 2, reservedAt: at(12) });
    await assignTable(ctx, r.id, t1);
    const slots = await prisma.reservationSlot.findMany({ where: { reservationId: r.id } });
    expect(slots.every((s) => s.tableId === t1)).toBe(true);
    // t2 is free again at that time; t1 is now blocked.
    await createReservation(ctx, { outletId, tableId: t2, partySize: 2, reservedAt: at(12) });
    await expect(createReservation(ctx, { outletId, tableId: t1, partySize: 2, reservedAt: at(12) })).rejects.toThrow(/double-booking/);
  });
});
