import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import { getPaymentAck } from "@/server/services/bill";
import { createPayment, verifyPayment, refundPayment, declineCounterPayment, getNextShare, listGatewayRefunds, retryGatewayRefund, resolveGatewayRefund } from "@/server/services/payment";

export const runtime = "nodejs";

export const { GET, POST } = createRouter(
  [
    // Create a PENDING payment for an order; success is only ever set by server-side verification.
    // Idempotency-Key header (preferred) or body field: a retry returns the original payment.
    {
      // device: a linked desktop forwards a counter payment on a cloud order (sync/mirrorGuard.ts, AUTH-01).
      method: "POST", path: "", permission: "payment.take", device: true,
      handler: ({ ctx, body, req }) => {
        const { orderId, ...input } = z.object({ orderId: z.string() }).passthrough().parse(body);
        const key = req.headers.get("idempotency-key") ?? undefined;
        return createPayment(ctx, orderId, { ...input, ...(key ? { idempotencyKey: key } : {}) } as never);
      },
    },
    // The next equal share of an order split `count` ways ("Share 2 of 4" and its amount); charged as an ordinary payment with `share`.
    { method: "GET", path: "next-share", permission: "payment.take", handler: ({ ctx, query }) => getNextShare(ctx, z.string().min(1).parse(query.orderId), { count: query.count }) },
    // Gateway refunds: the requests sent to a payment gateway, those it did not confirm first.
    { method: "GET", path: "gateway-refunds", permission: "finance.view", handler: ({ ctx, query }) => listGatewayRefunds(ctx, query) },
    // Ask again — only for a gateway that guarantees a repeated refund key is the same refund.
    { method: "POST", path: "gateway-refunds/:id/retry", permission: "payment.refund", reauth: "payment.refund", handler: ({ ctx, params }) => retryGatewayRefund(ctx, params.id) },
    // Settle an unconfirmed refund from the gateway's own records (REFUNDED with its reference, or NOT_REFUNDED).
    { method: "POST", path: "gateway-refunds/:id/resolve", permission: "payment.refund", reauth: "payment.refund", handler: ({ ctx, params, body }) => resolveGatewayRefund(ctx, params.id, body as never) },
    // Acknowledgment of one confirmed payment (amount received, method, balance still due); not a bill or invoice.
    { method: "GET", path: ":id/acknowledgment", permission: "order.view", handler: ({ ctx, params }) => getPaymentAck(prisma, ctx, params.id) },
    { method: "POST", path: ":id/verify", permission: "payment.take", device: true, handler: ({ ctx, params, body }) => verifyPayment(ctx, params.id, z.object({ providerRef: z.string().optional() }).parse(body)) },
    // A counter payment that was not received (declined at the terminal, never handed over): PENDING -> FAILED, nothing else changes.
    { method: "POST", path: ":id/decline", permission: "payment.take", handler: ({ ctx, params, body }) => declineCounterPayment(ctx, params.id, (body ?? {}) as never) },
    { method: "POST", path: ":id/refund", permission: "payment.refund", reauth: "payment.refund", handler: ({ ctx, params, body }) => refundPayment(ctx, params.id, body as never) },
  ],
  { resource: "payments" },
);
