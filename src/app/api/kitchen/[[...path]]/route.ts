import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import { KOTStatus } from "@/constants/enums";
import { alertManagerLateTicket, kitchenStationCounts, listKOTs, listStations, setKotItemDone, updateKOTStatus, routeKOTToStation } from "@/server/services/kot";
import { dishPrepTimes } from "@/server/services/prepTimes";
import { kitchenStream } from "@/server/services/kitchenEvents";

export const runtime = "nodejs";

// KDS: live tickets per outlet/station and their lifecycle.
export const { GET, POST } = createRouter([
  {
    // The ticket board poll: keeps a kitchen-only account's screen signed in during service (see isKitchenDisplayUser).
    method: "GET", path: "kots", permission: "kot.view", kdsIdleExempt: true,
    handler: ({ ctx, query }) => {
      const q = z.object({ outletId: z.string().min(1), stationId: z.string().optional(), status: z.string().optional() }).parse(query);
      return listKOTs(prisma, ctx, { outletId: q.outletId, stationId: q.stationId, status: q.status ? q.status.split(",").map((s) => KOTStatus.zod.parse(s)) : undefined });
    },
  },
  // Live board (roadmap G-13): server-sent "change" signals for one outlet; the board then reads "kots" as usual.
  { method: "GET", path: "stream", permission: "kot.view", kdsIdleExempt: true, handler: async ({ ctx, query, req }) => kitchenStream(ctx, z.object({ outletId: z.string().min(1) }).parse(query).outletId, req.signal) },
  // Tickets still to cook per station (the board's station tabs); polled with the board, so idle-exempt like it.
  { method: "GET", path: "station-counts", permission: "kot.view", kdsIdleExempt: true, handler: ({ ctx, query }) => kitchenStationCounts(prisma, ctx, z.object({ outletId: z.string().min(1) }).parse(query).outletId) },
  { method: "GET", path: "stations", permission: "kot.view", handler: ({ ctx, query }) => listStations(prisma, ctx, z.object({ outletId: z.string().min(1) }).parse(query).outletId) },
  // Measured preparation time per dish and station (kot.view): what the KDS uses to flag late tickets.
  { method: "GET", path: "prep-times", permission: "kot.view", handler: ({ ctx, query }) => dishPrepTimes(prisma, ctx, query as never) },
  { method: "POST", path: "kots/:id/status", permission: ["kot.update", "kot.serve"], handler: ({ ctx, params, body }) => updateKOTStatus(ctx, params.id, z.object({ status: KOTStatus.zod }).parse(body).status) },
  // Tick one dish done / not done while the ticket is being prepared (roadmap G-11).
  { method: "POST", path: "kots/:id/items/:itemId/done", permission: "kot.update", handler: ({ ctx, params, body }) => setKotItemDone(ctx, params.id, params.itemId, z.object({ done: z.boolean() }).parse(body).done) },
  // "Tell the manager" on a late ticket (roadmap G-12).
  { method: "POST", path: "kots/:id/late-alert", permission: "kot.update", handler: ({ ctx, params }) => alertManagerLateTicket(ctx, params.id) },
  { method: "POST", path: "kots/:id/station", permission: "kot.update", handler: ({ ctx, params, body }) => routeKOTToStation(ctx, params.id, z.object({ stationId: z.string() }).parse(body).stationId) },
]);
