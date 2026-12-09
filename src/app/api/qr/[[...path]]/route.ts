import { createGuestRouter } from "@/server/api/guestRouter";
import { RATE_POLICIES } from "@/server/api/rateLimit";
import { guestReservationInfo, normalizeGuestPhone, requestGuestReservation } from "@/server/services/guestReservations";
import { guestMenu, quoteGuestCart, placeGuestOrder, getGuestOrder, startGuestPayment, confirmGuestPayment, submitGuestOrderFeedback } from "@/server/services/guestOrdering";
import { feedbackLinkInfo, submitFeedbackByToken } from "@/server/services/feedbackLoop";
import { createSharedCart, getSharedCart, updateSharedCart } from "@/server/services/sharedCart";
import { applyUnsubscribe, unsubscribeInfo } from "@/server/services/consent";
import { prisma } from "@/server/db/client";
import { NotFoundError } from "@/server/db/scope";

export const runtime = "nodejs";

// Anonymous guest QR ordering. Tenant context comes only from the guest token (a table's QR or the
// restaurant's common QR, resolved by guestOrdering.lookupTableToken)
// (server-side lookup); an order is reachable only with its access key, sent in
// the x-order-key header (never in the URL, so it stays out of access logs).
export const { GET, POST } = createGuestRouter([
  { method: "GET", path: "t/:token", handler: ({ params }) => guestMenu(params.token) },
  // Read-only: the cart priced by the server (availability, variants, add-ons, GST). Creates nothing.
  { method: "POST", path: "t/:token/quote", ipPolicy: RATE_POLICIES.guestQuotePerIp, handler: ({ params, body }) => quoteGuestCart(params.token, body) },
  // Shared cart (roadmap G-18): start one, read it, change it (with the version it was read at).
  { method: "POST", path: "t/:token/carts", ipPolicy: RATE_POLICIES.guestQuotePerIp, handler: ({ params, body }) => createSharedCart(params.token, body) },
  { method: "GET", path: "t/:token/carts/:code", handler: ({ params }) => getSharedCart(params.token, params.code) },
  { method: "POST", path: "t/:token/carts/:code", ipPolicy: RATE_POLICIES.guestQuotePerIp, handler: ({ params, body }) => updateSharedCart(params.token, params.code, body) },
  // Orders per table code / per device on the common QR: enforced in placeGuestOrder, which knows which kind of code it is.
  {
    method: "POST", path: "t/:token/orders",
    handler: ({ params, body, req, ip }) => placeGuestOrder(params.token, body, req.headers.get("idempotency-key"), { ip, userAgent: req.headers.get("user-agent") ?? undefined }),
  },
  // Table-booking requests from the QR page (services/guestReservations.ts): saved for staff to confirm, never a held table.
  { method: "GET", path: "t/:token/reservation-info", handler: ({ params }) => guestReservationInfo(params.token) },
  {
    method: "POST", path: "t/:token/reservations", ipPolicy: RATE_POLICIES.guestReservationPerIp,
    limits: [{ policy: RATE_POLICIES.guestReservationPerPhone, key: ({ body }) => normalizeGuestPhone(String((body as { phone?: unknown } | null)?.phone ?? "")) ?? "invalid" }],
    handler: ({ params, body }) => requestGuestReservation(params.token, body),
  },
  { method: "GET", path: "orders/:id", handler: ({ params, req }) => getGuestOrder(params.id, req.headers.get("x-order-key")) },
  { method: "POST", path: "orders/:id/payments", handler: ({ params, req, body }) => startGuestPayment(params.id, req.headers.get("x-order-key"), req.headers.get("idempotency-key"), body) },
  { method: "POST", path: "orders/:id/payments/confirm", handler: ({ params, req, body }) => confirmGuestPayment(params.id, req.headers.get("x-order-key"), body) },
  // Group 6. The post-meal rating: from the order page (the order's key) or from the link we sent (its token).
  { method: "POST", path: "orders/:id/feedback", limits: [{ policy: RATE_POLICIES.guestFeedbackPerKey, key: ({ params }) => params.id }], handler: ({ params, req, body }) => submitGuestOrderFeedback(params.id, req.headers.get("x-order-key"), body) },
  { method: "GET", path: "feedback/:token", handler: ({ params }) => feedbackLinkInfo(params.token) },
  { method: "POST", path: "feedback/:token", limits: [{ policy: RATE_POLICIES.guestFeedbackPerKey, key: ({ params }) => params.token }], handler: ({ params, body }) => submitFeedbackByToken(params.token, body) },
  // One-click unsubscribe from marketing (the signed token in every marketing message).
  { method: "GET", path: "unsubscribe/:token", handler: async ({ params }) => { const i = await unsubscribeInfo(prisma, params.token); if (!i) throw new NotFoundError("This link is not valid"); return { restaurant: i.restaurant, channel: i.channel }; } },
  { method: "POST", path: "unsubscribe/:token", ipPolicy: RATE_POLICIES.guestUnsubscribePerIp, handler: async ({ params }) => { const r = await applyUnsubscribe(params.token); if (!r.ok) throw new NotFoundError("This link is not valid"); return { done: true, restaurant: r.restaurant }; } },
], { feature: "guestQr" });
