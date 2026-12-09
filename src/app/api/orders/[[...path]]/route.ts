import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import { DISCOUNT_REASON_CODES, discountReasonProblem } from "@/domain/discountReasons";
import { discountReport } from "@/server/services/discountReport";
import { createOrder, placeOrder, addOrderItem, updateOrderItem, applyDiscount, submitOrder, fireOrderItems, cancelOrder, getOrder, listOrders, addOrderRound, removeOrderItem, removeVoidedItem, cancelSentItem, requestBill } from "@/server/services/orders";
import { transferOrderTable, setOrderTable, listQrOrdersForTables, mergeOrders, splitOrder } from "@/server/services/orderOps";
import { getOrderBill } from "@/server/services/bill";
import { releaseOrderToken } from "@/server/services/orderToken";
import { issueInvoice, setOrderBuyer } from "@/server/services/invoicing";
import { runAfterCommit } from "@/server/services/afterCommit";
import type { AccessContext } from "@/server/db/scope";
import { setOrderCharge } from "@/server/services/orderCharges";

/** New kitchen tickets → auto-print / guest message, after the commit (never fails the request). */
function kotsCreated<T>(ctx: AccessContext, orderId: string, result: T): T {
  runAfterCommit("kots-created", async () => (await import("@/server/services/integrationHooks")).afterKotsCreated(ctx, orderId));
  return result;
}

export const runtime = "nodejs";

const itemPatch = z.object({ qty: z.number().positive().optional(), discount: z.number().nonnegative().optional(), notes: z.string().max(500).optional() });

export const { GET, POST, PATCH, DELETE } = createRouter([
  { method: "GET", path: "", permission: "order.view", handler: ({ ctx, query }) => listOrders(prisma, ctx, query as never) },
  {
    method: "POST", path: "", permission: "order.create",
    // Idempotency-Key header (preferred) or body field: retries return the original order.
    handler: ({ ctx, body, req }) => {
      const key = req.headers.get("idempotency-key") ?? undefined;
      const input = { ...(body as object), ...(key ? { idempotencyKey: key } : {}) };
      // With `items`: atomic POS placement (order + lines [+ kitchen]) in one idempotent transaction.
      if (!Array.isArray((body as { items?: unknown }).items)) return createOrder(ctx, input as never);
      return placeOrder(ctx, input as never).then((o) => ((input as { submit?: unknown }).submit === true && !o.replayed ? kotsCreated(ctx, o.id, o) : o));
    },
  },
  // The offline counter's own status (bills waiting, when offline billing stops); before ":id" like the routes below.
  { method: "GET", path: "offline-counter", permission: "order.view", handler: async ({ ctx, query }) => (await import("@/server/services/offlineEngine")).offlineCounterStatus(prisma, ctx, z.object({ outletId: z.string().min(1) }).parse(query).outletId) },
  // Guest QR orders that may still need a table (the common QR carries none); before ":id" so it is not read as an order id.
  { method: "GET", path: "qr-tables", permission: "order.view", handler: ({ ctx, query }) => listQrOrdersForTables(ctx, query) },
  // Discounts, staff meals and complimentary items by reason and person (reads the audit rows; nothing new is stored).
  { method: "GET", path: "discount-report", permission: "reports.view", handler: ({ ctx, query }) => { const q = z.object({ outletId: z.string().min(1), from: z.coerce.date(), to: z.coerce.date() }).parse(query); return discountReport(prisma, ctx, q); } },
  { method: "GET", path: ":id", permission: "order.view", handler: ({ ctx, params }) => getOrder(prisma, ctx, params.id) },
  // Bill / receipt (view, print, reprint): a rendering of the server's order — identical on every request.
  { method: "GET", path: ":id/bill", permission: "order.view", handler: ({ ctx, params }) => getOrderBill(prisma, ctx, params.id) },
  // B2B buyer details (before payment) and invoice issuance for already-paid orders.
  // Add or take off one charge on an open bill (service charge only on the guest's word).
  { method: "POST", path: ":id/charges", permission: "order.modify", handler: ({ ctx, params, body }) => setOrderCharge(ctx, params.id, body as never) },
  { method: "POST", path: ":id/buyer", permission: "order.modify", handler: ({ ctx, params, body }) => setOrderBuyer(ctx, params.id, body as never) },
  { method: "POST", path: ":id/invoice", permission: "payment.take", handler: ({ ctx, params }) => issueInvoice(ctx, params.id) },
  { method: "POST", path: ":id/items", permission: "order.modify", handler: ({ ctx, params, body }) => addOrderItem(ctx, params.id, body as never) },
  { method: "PATCH", path: "items/:itemId", permission: "order.modify", handler: ({ ctx, params, body }) => updateOrderItem(ctx, params.itemId, itemPatch.parse(body)) },
  // `approvalToken`: a one-shot PIN approval from a manager at the terminal for a discount above the caller's limit (server/auth/staffPin.ts).
  { method: "POST", path: ":id/discount", permission: "order.discount", handler: ({ ctx, params, body }) => {
      // Owner decision 2026-11-28: a reason on every discount (taking one off, amount 0, needs none).
      const b = z.object({ amount: z.number().nonnegative(), approvalToken: z.string().min(1).max(200).optional(), reason: z.enum(DISCOUNT_REASON_CODES).optional(), note: z.string().trim().max(200).optional() })
        .superRefine((v, c) => { const p = discountReasonProblem(v.reason, v.note, v.amount); if (p) c.addIssue({ code: "custom", path: [v.reason ? "note" : "reason"], message: p }); })
        .parse(body);
      return applyDiscount(ctx, params.id, b.amount, undefined, { approvalToken: b.approvalToken, reason: b.reason, note: b.note });
    } },
  // A round of menu items (+ send to kitchen) in one transaction; Idempotency-Key makes a retry return the original round.
  { method: "POST", path: ":id/rounds", permission: "order.modify", handler: ({ ctx, params, body, req }) => addOrderRound(ctx, params.id, body as never, req.headers.get("idempotency-key") ?? undefined).then((r) => (r.round.fired && !r.round.replayed ? kotsCreated(ctx, params.id, r) : r)) },
  // Remove a line that was never sent to the kitchen.
  { method: "DELETE", path: "items/:itemId", permission: "order.modify", handler: ({ ctx, params }) => removeOrderItem(ctx, params.itemId) },
  // An item sent to the kitchen but not started: a manager removes it with a reason, or the till asks a manager's PIN (orders.ts cancelSentItem).
  { method: "POST", path: "items/:itemId/cancel-sent", permission: "order.modify", handler: ({ ctx, params, body }) => { const b = z.object({ reason: z.string(), approvalToken: z.string().min(1).max(200).optional() }).parse(body); return cancelSentItem(ctx, params.itemId, { reason: b.reason }, undefined, { approvalToken: b.approvalToken }); } },
  // A line the kitchen voided comes off the bill only with a manager's fresh password (billing rule 2026-10-25, orders.ts removeVoidedItem).
  { method: "POST", path: "items/:itemId/remove-voided", permission: "order.cancel", reauth: "order.void_item", handler: ({ ctx, params, body }) => removeVoidedItem(ctx, params.itemId, body as never) },
  { method: "POST", path: ":id/token/release", permission: "order.cancel", handler: ({ ctx, params, body }) => releaseOrderToken(ctx, params.id, (body ?? {}) as never) },
  { method: "POST", path: ":id/request-bill", permission: "order.modify", handler: ({ ctx, params }) => requestBill(ctx, params.id) },
  { method: "POST", path: ":id/submit", permission: "order.modify", handler: ({ ctx, params }) => submitOrder(ctx, params.id).then((r) => kotsCreated(ctx, params.id, r)) },
  { method: "POST", path: ":id/fire", permission: "order.modify", handler: ({ ctx, params }) => fireOrderItems(ctx, params.id).then((r) => (r.length ? kotsCreated(ctx, params.id, r) : r)) },
  // Floor operations: move to another table, fold another order in, take lines off onto a new bill (Idempotency-Key makes the split retry-safe).
  { method: "POST", path: ":id/transfer", permission: "order.modify", handler: ({ ctx, params, body }) => transferOrderTable(ctx, params.id, body as never) },
  // Set the table of an order with none (common QR), or change it; a running order at a table is moved as above.
  { method: "POST", path: ":id/table", permission: "order.modify", handler: ({ ctx, params, body }) => setOrderTable(ctx, params.id, body as never) },
  { method: "POST", path: ":id/merge", permission: "order.modify", handler: ({ ctx, params, body }) => mergeOrders(ctx, params.id, body as never) },
  { method: "POST", path: ":id/split", permission: "order.modify", handler: ({ ctx, params, body, req }) => splitOrder(ctx, params.id, body as never, req.headers.get("idempotency-key") ?? undefined) },
  { method: "POST", path: ":id/cancel", permission: "order.cancel", reauth: "order.void", handler: ({ ctx, params, body }) => cancelOrder(ctx, params.id, z.object({ reason: z.string().min(3).max(500) }).parse(body).reason) },
]);
