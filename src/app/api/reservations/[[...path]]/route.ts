import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter, outletQuery } from "@/server/api/router";
import { ReservationStatus } from "@/constants/enums";
import {
  listReservations, createReservation, confirmReservation, checkInReservation, cancelReservation, noShowReservation, completeReservation, seatReservation, assignTable,
  updateReservation, seatWalkIn, getReservationHistory, getReservationSettings, updateReservationSettings,
  listWaitlist, createWaitlistEntry, markWaitlistArrived, markWaitlistLeft, cancelWaitlistEntry, promoteWaitlistEntry,
} from "@/server/services/reservations";
import { notifyWaitlistEntry } from "@/server/services/waitlistNotify";

export const runtime = "nodejs";

const listQ = outletQuery.extend({
  from: z.coerce.date().optional(), to: z.coerce.date().optional(), status: ReservationStatus.zod.optional(),
  active: z.enum(["1", "true"]).transform(() => true).optional(),
  take: z.coerce.number().int().positive().max(200).optional(), cursor: z.string().optional(),
});
const table = z.object({ tableId: z.string().min(1) });
/** Optional on every status change: why (kept on a cancellation) and the version the screen showed. */
const step = (body: unknown) => (body ?? {}) as never;

export const { GET, POST, PATCH } = createRouter([
  { method: "GET", path: "", permission: "reservation.manage", handler: ({ ctx, query }) => listReservations(prisma, ctx, listQ.parse(query)) },
  { method: "POST", path: "", permission: "reservation.manage", handler: ({ ctx, body }) => createReservation(ctx, body as never) },
  { method: "GET", path: "settings", permission: "reservation.manage", handler: ({ ctx, query }) => getReservationSettings(prisma, ctx, outletQuery.parse(query).outletId) },
  { method: "PATCH", path: "settings", permission: "outlet.manage", handler: ({ ctx, query, body }) => updateReservationSettings(ctx, outletQuery.parse(query).outletId, body as never) },
  { method: "POST", path: "walk-in", permission: "reservation.manage", handler: ({ ctx, body }) => seatWalkIn(ctx, body as never) },
  { method: "GET", path: ":id/history", permission: "reservation.manage", handler: ({ ctx, params }) => getReservationHistory(prisma, ctx, params.id) },
  // Edit / reschedule: time, duration, table, party size and the guest's details in one step.
  { method: "PATCH", path: ":id", permission: "reservation.manage", handler: ({ ctx, params, body }) => updateReservation(ctx, params.id, body as never) },
  { method: "POST", path: ":id/confirm", permission: "reservation.manage", handler: ({ ctx, params, body }) => confirmReservation(ctx, params.id, prisma, step(body)) },
  { method: "POST", path: ":id/check-in", permission: "reservation.manage", handler: ({ ctx, params, body }) => checkInReservation(ctx, params.id, prisma, step(body)) },
  { method: "POST", path: ":id/cancel", permission: "reservation.manage", handler: ({ ctx, params, body }) => cancelReservation(ctx, params.id, prisma, step(body)) },
  { method: "POST", path: ":id/no-show", permission: "reservation.manage", handler: ({ ctx, params, body }) => noShowReservation(ctx, params.id, prisma, step(body)) },
  { method: "POST", path: ":id/seat", permission: "reservation.manage", handler: ({ ctx, params, body }) => { const b = z.object({ tableId: z.string().optional(), expectedUpdatedAt: z.string().optional() }).parse(body ?? {}); return seatReservation(ctx, params.id, b.tableId, prisma, { expectedUpdatedAt: b.expectedUpdatedAt }); } },
  { method: "POST", path: ":id/complete", permission: "reservation.manage", handler: ({ ctx, params, body }) => completeReservation(ctx, params.id, prisma, step(body)) },
  { method: "POST", path: ":id/assign-table", permission: "reservation.manage", handler: ({ ctx, params, body }) => assignTable(ctx, params.id, table.parse(body).tableId) },
  { method: "GET", path: "waitlist", permission: "reservation.manage", handler: ({ ctx, query }) => listWaitlist(prisma, ctx, outletQuery.parse(query).outletId) },
  { method: "POST", path: "waitlist", permission: "reservation.manage", handler: ({ ctx, body }) => createWaitlistEntry(ctx, body as never) },
  { method: "POST", path: "waitlist/:id/arrived", permission: "reservation.manage", handler: ({ ctx, params }) => markWaitlistArrived(ctx, params.id) },
  { method: "POST", path: "waitlist/:id/left", permission: "reservation.manage", handler: ({ ctx, params }) => markWaitlistLeft(ctx, params.id) },
  { method: "POST", path: "waitlist/:id/cancel", permission: "reservation.manage", handler: ({ ctx, params }) => cancelWaitlistEntry(ctx, params.id) },
  // "Your table is ready" by message (answers { sent: false, reason } when no message could go: the host tells them in person).
  { method: "POST", path: "waitlist/:id/notify", permission: "reservation.manage", handler: ({ ctx, params, body }) => notifyWaitlistEntry(ctx, params.id, z.object({ holdMinutes: z.number().int().min(1).max(120).optional() }).parse(body ?? {})) },
  { method: "POST", path: "waitlist/:id/promote", permission: "reservation.manage", handler: ({ ctx, params, body }) => promoteWaitlistEntry(ctx, params.id, table.parse(body).tableId) },
]);
