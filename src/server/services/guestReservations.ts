/**
 * Guest table-booking requests (public, no sign-in). A guest on the restaurant's QR page asks for a table; the
 * request is saved as a BOOKED reservation with source ONLINE and no table, so staff see it on the Reservations
 * screen, assign a table and confirm it. Nothing here locks a table or promises one.
 *
 * Rules (all enforced here, never trusted from the browser):
 *  - the outlet comes from the QR token, never from the request body;
 *  - the owner's pause switch closes booking requests as well as online ordering;
 *  - date and time are read as the outlet's local time, at least MIN_LEAD_MINUTES ahead and at most
 *    MAX_DAYS_AHEAD ahead, on a 15-minute slot, inside opening hours when the outlet has them;
 *  - the guest must accept the privacy notice (the version is recorded on the booking);
 *  - a repeat of the same request (same phone, same time) returns the existing one instead of adding another;
 *  - at most MAX_OPEN_REQUESTS_PER_PHONE open requests per phone; the route adds per-IP and per-phone rate limits.
 */
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { ValidationError } from "@/server/db/scope";
import { resolveTable } from "@/server/services/guestOrdering";
import { createReservation, SLOT_MINUTES } from "@/server/services/reservations";
import { formatClock, hasHours, minutesOf } from "@/domain/openingHours";
import { utcOffsetMinutes } from "@/domain/time";

export const MIN_LEAD_MINUTES = 60;
export const MAX_DAYS_AHEAD = 30;
export const MAX_PARTY_SIZE = 12;
export const MAX_OPEN_REQUESTS_PER_PHONE = 3;
/** Bump when the guest-facing privacy wording changes; stored with each request. */
export const PRIVACY_NOTICE_VERSION = "2026-11-28-v1";

/** Indian mobile numbers only for now: 10 digits, optionally with 91 / +91 in front. Returns +91XXXXXXXXXX or null. */
export function normalizeGuestPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  const ten = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits.length === 11 && digits.startsWith("0") ? digits.slice(1) : digits;
  return /^[6-9][0-9]{9}$/.test(ten) ? `+91${ten}` : null;
}

/** The UTC instant at which the outlet's wall clock reads `date` `time` (handles zones with an offset that changes). */
export function localToUtc(date: string, time: string, timeZone: string): Date {
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const wall = Date.UTC(y, mo - 1, d, h, mi);
  let guess = wall - utcOffsetMinutes(new Date(wall), timeZone) * 60_000;
  guess = wall - utcOffsetMinutes(new Date(guess), timeZone) * 60_000;
  return new Date(guess);
}

const inputSchema = z.object({
  guestName: z.string().trim().min(2, "Please enter your name").max(80),
  phone: z.string().trim().min(1, "Please enter your phone number").max(20),
  partySize: z.number().int().min(1, "Party size must be at least 1").max(MAX_PARTY_SIZE, `For more than ${MAX_PARTY_SIZE} guests please call the restaurant`),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a time"),
  notes: z.string().trim().max(300).optional(),
  /** Must be true: the guest has seen the privacy notice shown on the form. */
  acceptPrivacy: z.literal(true, { message: "Please accept the privacy notice to send your request" }),
}).strict();

export type GuestReservationInput = z.input<typeof inputSchema>;

const PAUSED_MESSAGE = "Table requests are paused right now. Please call the restaurant or ask our staff.";

export async function guestReservationInfo(token: string) {
  const t = await resolveTable(token);
  const paused = Boolean(t.outlet.onlineOrderingPaused || t.outlet.isTraining);
  return {
    restaurantName: t.restaurantName,
    outletName: t.outlet.name,
    phone: t.outlet.phone,
    timezone: t.outlet.timezone,
    open: hasHours(t.outlet) ? formatClock(t.outlet.openTime) : null,
    close: hasHours(t.outlet) ? formatClock(t.outlet.closeTime) : null,
    opensAt: t.outlet.openTime,
    closesAt: t.outlet.closeTime,
    minLeadMinutes: MIN_LEAD_MINUTES,
    maxDaysAhead: MAX_DAYS_AHEAD,
    maxPartySize: MAX_PARTY_SIZE,
    slotMinutes: SLOT_MINUTES,
    privacyNoticeVersion: PRIVACY_NOTICE_VERSION,
    bookingOpen: !paused,
    message: paused ? PAUSED_MESSAGE : null,
  };
}

export async function requestGuestReservation(token: string, input: unknown, now: Date = new Date()) {
  const t = await resolveTable(token);
  if (t.outlet.onlineOrderingPaused || t.outlet.isTraining) throw new ValidationError(PAUSED_MESSAGE);
  const data = inputSchema.parse(input);
  const phone = normalizeGuestPhone(data.phone);
  if (!phone) throw new ValidationError("Enter a 10-digit Indian mobile number");

  const reservedAt = localToUtc(data.date, data.time, t.outlet.timezone);
  if (Number.isNaN(reservedAt.getTime())) throw new ValidationError("Choose a valid date and time");
  const minutes = Number(data.time.slice(0, 2)) * 60 + Number(data.time.slice(3));
  if (minutes % SLOT_MINUTES !== 0) throw new ValidationError(`Choose a time on a ${SLOT_MINUTES}-minute step, such as 7:00 or 7:15`);
  if (reservedAt.getTime() < now.getTime() + MIN_LEAD_MINUTES * 60_000) throw new ValidationError(`Please book at least ${MIN_LEAD_MINUTES} minutes ahead, or call the restaurant`);
  if (reservedAt.getTime() > now.getTime() + MAX_DAYS_AHEAD * 24 * 3_600_000) throw new ValidationError(`Bookings open up to ${MAX_DAYS_AHEAD} days ahead`);

  // Inside opening hours (a same-day window only; an overnight or 24-hour outlet takes any time and staff decide).
  const open = minutesOf(t.outlet.openTime);
  const close = minutesOf(t.outlet.closeTime);
  if (open !== null && close !== null && open < close && (minutes < open || minutes > close - 30)) {
    throw new ValidationError(`We take bookings between ${formatClock(t.outlet.openTime)} and ${formatClock(t.outlet.closeTime)} (last booking 30 minutes before closing)`);
  }

  // The same request again (a double tap or a retry) returns the booking already saved.
  const same = await prisma.reservation.findFirst({
    where: { organizationId: t.ctx.organizationId, outletId: t.outlet.id, guestPhone: phone, reservedAt, status: { in: ["BOOKED", "CONFIRMED"] } },
    select: { id: true },
  });
  const reference = (id: string) => id.slice(-6).toUpperCase();
  const when = new Intl.DateTimeFormat("en-IN", { timeZone: t.outlet.timezone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true }).format(reservedAt);
  const done = (id: string) => ({ reference: reference(id), status: "REQUESTED" as const, when, partySize: data.partySize, message: `Thank you. We have your request for ${data.partySize} on ${when}. The restaurant will confirm it by phone; it is not a confirmed table until then.` });
  if (same) return done(same.id);

  const openRequests = await prisma.reservation.count({
    where: { organizationId: t.ctx.organizationId, outletId: t.outlet.id, guestPhone: phone, status: "BOOKED", source: "ONLINE", reservedAt: { gte: now } },
  });
  if (openRequests >= MAX_OPEN_REQUESTS_PER_PHONE) throw new ValidationError("You already have several open requests. Please wait for the restaurant to confirm them, or call us.");

  const created = await createReservation(t.ctx, {
    outletId: t.outlet.id,
    partySize: data.partySize,
    reservedAt,
    source: "ONLINE",
    guestName: data.guestName,
    guestPhone: phone,
    notes: data.notes,
    staffNotes: `Privacy notice ${PRIVACY_NOTICE_VERSION} accepted by the guest.`,
  });
  return done(created.id);
}
