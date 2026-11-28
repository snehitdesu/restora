/**
 * Guest table-booking requests (services/guestReservations.ts), on the real services and database:
 * the outlet comes from the QR token; requests are saved for staff (BOOKED, source ONLINE, no table);
 * lead time, horizon, slot step, opening hours, party size, phone and privacy checks; the pause switch;
 * a repeated request is not duplicated; a phone has a cap on open requests.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { NotFoundError, ValidationError } from "@/server/db/scope";
import { rotateTableQr } from "@/server/services/masterData";
import { countOnlineRequests, confirmReservation } from "@/server/services/reservations";
import {
  guestReservationInfo, requestGuestReservation, normalizeGuestPhone, localToUtc,
  MAX_OPEN_REQUESTS_PER_PHONE, MAX_PARTY_SIZE, PRIVACY_NOTICE_VERSION,
} from "@/server/services/guestReservations";

const RUN = Date.now().toString(36);
// "Now" for the rules: 10:30 in India on 10 Dec 2026. Real bookings are checked against the real clock too, so use dates ahead of it.
const NOW = new Date("2026-12-10T05:00:00Z");
let orgId: string, outletId: string, hoursOutletId: string;
let token: string, hoursToken: string, foreignToken: string;
let seq = 0;
const phone = () => `9${String(800000000 + (++seq) * 7 + Math.floor(Math.random() * 1000)).padStart(9, "0")}`.slice(0, 10);

async function newTable(org: string, outlet: string, code: string) {
  const t = await prisma.restaurantTable.create({ data: { organizationId: org, outletId: outlet, code } });
  return (await rotateTableQr(systemContext(org, [outlet]), t.id)).qrToken!;
}
const base = (over: Record<string, unknown> = {}) => ({ guestName: "Ananya Rao", phone: phone(), partySize: 4, date: "2026-12-12", time: "19:00", acceptPrivacy: true, ...over });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Booking Org ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `BK${RUN}`.slice(0, 12), name: "Booking Central", phone: "+91 90000 11111" } })).id;
  token = await newTable(orgId, outletId, "B1");
  hoursOutletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `BH${RUN}`.slice(0, 12), name: "Booking Hours", openTime: "10:00", closeTime: "22:00" } })).id;
  hoursToken = await newTable(orgId, hoursOutletId, "H1");
  const foreignOrg = (await prisma.organization.create({ data: { name: `Other Org ${RUN}` } })).id;
  const foreignOutlet = (await prisma.outlet.create({ data: { organizationId: foreignOrg, code: `FB${RUN}`.slice(0, 12), name: "Other" } })).id;
  foreignToken = await newTable(foreignOrg, foreignOutlet, "X1");
});

describe("phone and time helpers", () => {
  it("accepts Indian mobiles in common forms and refuses the rest", () => {
    expect(normalizeGuestPhone("98765 43210")).toBe("+919876543210");
    expect(normalizeGuestPhone("+91-98765-43210")).toBe("+919876543210");
    expect(normalizeGuestPhone("09876543210")).toBe("+919876543210");
    expect(normalizeGuestPhone("12345")).toBeNull();
    expect(normalizeGuestPhone("5876543210")).toBeNull();
  });
  it("reads a date and time as the outlet's local time", () => {
    expect(localToUtc("2026-12-12", "19:00", "Asia/Kolkata").toISOString()).toBe("2026-12-12T13:30:00.000Z");
    expect(localToUtc("2026-12-12", "00:15", "Asia/Kolkata").toISOString()).toBe("2026-12-11T18:45:00.000Z");
  });
});

describe("guest reservation info", () => {
  it("is open, names the restaurant and gives only public facts", async () => {
    const i = await guestReservationInfo(token);
    expect(i).toMatchObject({ restaurantName: `Booking Org ${RUN}`, outletName: "Booking Central", bookingOpen: true, message: null, maxPartySize: MAX_PARTY_SIZE, privacyNoticeVersion: PRIVACY_NOTICE_VERSION });
    expect(JSON.stringify(i)).not.toMatch(/organizationId|outletId|qrToken|gstin/);
  });
  it("an unknown token is not found", async () => {
    await expect(guestReservationInfo("does-not-exist-token-123456")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("requesting a table", () => {
  it("saves a BOOKED online request with no table, for staff to confirm", async () => {
    const input = base();
    const r = await requestGuestReservation(token, input, NOW);
    expect(r.status).toBe("REQUESTED");
    expect(r.message).toMatch(/not a confirmed table/i);
    const row = await prisma.reservation.findFirst({ where: { organizationId: orgId, outletId, guestPhone: normalizeGuestPhone(input.phone)! } });
    expect(row).toMatchObject({ status: "BOOKED", source: "ONLINE", tableId: null, partySize: 4, guestName: "Ananya Rao" });
    expect(row!.reservedAt.toISOString()).toBe("2026-12-12T13:30:00.000Z");
    expect(row!.staffNotes).toContain(PRIVACY_NOTICE_VERSION);
    expect(r.reference).toBe(row!.id.slice(-6).toUpperCase());
  });

  it("the outlet comes from the token: a booking never lands in another restaurant", async () => {
    const input = base();
    await requestGuestReservation(foreignToken, input, NOW);
    expect(await prisma.reservation.count({ where: { organizationId: orgId, guestPhone: normalizeGuestPhone(input.phone)! } })).toBe(0);
  });

  it("the same request twice is saved once", async () => {
    const input = base();
    const a = await requestGuestReservation(token, input, NOW);
    const b = await requestGuestReservation(token, input, NOW);
    expect(b.reference).toBe(a.reference);
    expect(await prisma.reservation.count({ where: { outletId, guestPhone: normalizeGuestPhone(input.phone)! } })).toBe(1);
  });

  it("refuses a time that is too soon, too far ahead, or off the 15-minute step", async () => {
    await expect(requestGuestReservation(token, base({ date: "2026-12-10", time: "11:15" }), NOW)).rejects.toThrow(/at least 60 minutes/);
    await expect(requestGuestReservation(token, base({ date: "2027-02-20" }), NOW)).rejects.toThrow(/30 days/);
    await expect(requestGuestReservation(token, base({ time: "19:10" }), NOW)).rejects.toThrow(/15-minute/);
  });

  it("refuses bad input: privacy not accepted, a bad phone, party too big, a missing name", async () => {
    await expect(requestGuestReservation(token, base({ acceptPrivacy: false }), NOW)).rejects.toBeInstanceOf(ZodError);
    await expect(requestGuestReservation(token, base({ phone: "12345" }), NOW)).rejects.toBeInstanceOf(ValidationError);
    await expect(requestGuestReservation(token, base({ partySize: MAX_PARTY_SIZE + 1 }), NOW)).rejects.toBeInstanceOf(ZodError);
    await expect(requestGuestReservation(token, base({ guestName: " " }), NOW)).rejects.toBeInstanceOf(ZodError);
    await expect(requestGuestReservation(token, { ...base(), outletId: "someone-else" }, NOW)).rejects.toBeInstanceOf(ZodError);
  });

  it("keeps to opening hours when the outlet has them", async () => {
    await expect(requestGuestReservation(hoursToken, base({ time: "09:00" }), NOW)).rejects.toThrow(/between 10:00 AM and 10:00 PM/i);
    await expect(requestGuestReservation(hoursToken, base({ time: "21:45" }), NOW)).rejects.toThrow(/last booking/);
    await expect(requestGuestReservation(hoursToken, base({ time: "20:00" }), NOW)).resolves.toMatchObject({ status: "REQUESTED" });
  });

  it("limits open requests per phone", async () => {
    const p = phone();
    for (let i = 0; i < MAX_OPEN_REQUESTS_PER_PHONE; i++) await requestGuestReservation(token, base({ phone: p, time: `1${i}:00` }), NOW);
    await expect(requestGuestReservation(token, base({ phone: p, time: "18:00" }), NOW)).rejects.toThrow(/several open requests/);
  });
});

describe("the owner's pause switch", () => {
  it("closes booking requests and says so", async () => {
    await prisma.outlet.update({ where: { id: outletId }, data: { onlineOrderingPaused: true } });
    try {
      const i = await guestReservationInfo(token);
      expect(i.bookingOpen).toBe(false);
      expect(i.message).toMatch(/paused/i);
      await expect(requestGuestReservation(token, base(), NOW)).rejects.toThrow(/paused/i);
    } finally {
      await prisma.outlet.update({ where: { id: outletId }, data: { onlineOrderingPaused: false } });
    }
    expect((await guestReservationInfo(token)).bookingOpen).toBe(true);
  });
});

describe("what staff see", () => {
  it("the notification names the guest and says it needs confirming", async () => {
    const input = base({ guestName: "Meera Iyer", time: "13:00" });
    await requestGuestReservation(token, input, NOW);
    const n = await prisma.notification.findFirst({ where: { organizationId: orgId, type: "RESERVATION", body: { contains: "Meera Iyer" } } });
    expect(n?.body).toMatch(/^Online table request from Meera Iyer, \+91\d{10}: party of 4, .*Needs confirming\.$/);
  });

  it("counts unconfirmed online requests and drops one once staff confirm it", async () => {
    const sys = systemContext(orgId, [outletId]);
    const before = await countOnlineRequests(prisma, sys, outletId);
    const input = base({ time: "14:00" });
    const r = await requestGuestReservation(token, input, NOW);
    expect(await countOnlineRequests(prisma, sys, outletId)).toBe(before + 1);
    const row = await prisma.reservation.findFirstOrThrow({ where: { outletId, guestPhone: normalizeGuestPhone(input.phone)! } });
    expect(r.reference).toBe(row.id.slice(-6).toUpperCase());
    await confirmReservation(sys, row.id);
    expect(await countOnlineRequests(prisma, sys, outletId)).toBe(before);
  });
});
