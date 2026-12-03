import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import { RATE_POLICIES } from "@/server/api/rateLimit";
import { NotFoundError } from "@/server/db/scope";
import { eraseGuest, exportGuestData } from "@/server/services/guestDataRights";
import { findCustomer, createCustomer, updateCustomer, customerOrderHistory, customerStats, segmentCustomers, createFeedback, listFeedback } from "@/server/services/crm";
import { importCustomers } from "@/server/services/customerImport";

export const runtime = "nodejs";

const page = z.object({ take: z.coerce.number().int().positive().max(200).optional(), cursor: z.string().optional() });

export const { GET, POST, PATCH } = createRouter([
  { method: "GET", path: "", permission: "customer.view", handler: ({ ctx, query }) => findCustomer(prisma, ctx, page.extend({ phone: z.string().optional(), search: z.string().max(100).optional() }).parse(query)) },
  { method: "POST", path: "", permission: "customer.manage", handler: ({ ctx, body }) => createCustomer(ctx, body as never) },
  // A customer list from a spreadsheet (Option B, owner 2026-12-01): checked first, then imported all or nothing.
  { method: "POST", path: "import", permission: "customer.manage", rateLimit: RATE_POLICIES.importPerUser, handler: ({ ctx, body }) => importCustomers(ctx, body as never) },
  // Bulk customer data (Stage A5, D4): Owner only. GET "" is an exact lookup for customer.view, a list only with customer.export (crm.findCustomer).
  { method: "GET", path: "segments", permission: "customer.export", handler: ({ ctx, query }) => segmentCustomers(prisma, ctx, page.parse(query)) },
  { method: "GET", path: "feedback", permission: "customer.view", handler: ({ ctx, query }) => listFeedback(prisma, ctx, page.extend({ outletId: z.string().optional() }).parse(query)) },
  { method: "POST", path: "feedback", permission: "customer.manage", handler: ({ ctx, body }) => createFeedback(ctx, body as never) },
  // V6 B-17: an unknown or another restaurant's customer is 404, like every detail route (it was 200 with null).
  { method: "GET", path: ":id", permission: "customer.view", handler: async ({ ctx, params }) => {
    const c = (await findCustomer(prisma, ctx, { id: params.id }))[0];
    if (!c) throw new NotFoundError("Customer not found");
    return c;
  } },
  { method: "PATCH", path: ":id", permission: "customer.manage", handler: ({ ctx, params, body }) => updateCustomer(ctx, params.id, body as never) },
  { method: "GET", path: ":id/orders", permission: "customer.view", handler: ({ ctx, params, query }) => customerOrderHistory(prisma, ctx, params.id, page.parse(query)) },
  { method: "GET", path: ":id/stats", permission: "customer.view", handler: ({ ctx, params }) => customerStats(prisma, ctx, params.id) },
  // A guest's data rights (DPDP): the Owner downloads everything held about one guest, or erases their details.
  { method: "GET", path: ":id/data-export", permission: "customer.export", handler: ({ ctx, params }) => exportGuestData(prisma, ctx, params.id) },
  { method: "POST", path: ":id/erase", permission: "customer.export", handler: ({ ctx, params, body }) => eraseGuest(ctx, params.id, body as never) },
]);
