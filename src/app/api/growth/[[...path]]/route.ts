import { z } from "zod";
import { prisma } from "@/server/db/client";
import { createRouter } from "@/server/api/router";
import { viewGrowthSettings, saveGrowthSettings } from "@/server/services/growthSettings";
import { listTiers, saveTier, loyaltySummary } from "@/server/services/loyaltyTiers";
import { createCoupon, updateCoupon, listCoupons, couponRedemptions, applyCoupon, removeCoupon, orderCoupon } from "@/server/services/coupons";
import { getOrCreateReferralCode, attachReferral, listReferrals, referralSummary, customerReferrals } from "@/server/services/referrals";
import { getConsent, setConsent, consentSummary } from "@/server/services/consent";
import { createCampaign, updateCampaign, listCampaigns, campaignDetail, previewAudience, scheduleCampaign, cancelCampaign } from "@/server/services/campaigns";
import { startHandSend, handSendList, markHandSent, undoHandSent, skipHandSend, finishHandSend } from "@/server/services/campaignHandSend";
import { recordWhatsAppJoin } from "@/server/services/whatsappJoin";
import { dailyWhatsAppList, markDailySent, undoDailySent } from "@/server/services/whatsappDaily";
import { feedbackInbox, handleFeedback, feedbackTrends, feedbackAttention } from "@/server/services/feedbackLoop";
import { digestPreview } from "@/server/services/digest";

export const runtime = "nodejs";

const take = z.coerce.number().int().positive().max(200).optional();
const bool = z.enum(["true", "false"]).transform((v) => v === "true").optional();

// Group 6: coupons, tiers, referrals, consent, campaigns, feedback handling, the morning summary. Thin handlers: the
// services check permissions, tenancy and rules.
export const { GET, POST, PATCH } = createRouter([
  { method: "GET", path: "settings", permission: "growth.view", handler: ({ ctx }) => viewGrowthSettings(prisma, ctx) },
  { method: "PATCH", path: "settings", permission: "growth.manage", handler: ({ ctx, body }) => saveGrowthSettings(ctx, body as never) },

  { method: "GET", path: "tiers", permission: "customer.view", handler: ({ ctx }) => listTiers(prisma, ctx) },
  { method: "POST", path: "tiers", permission: "growth.manage", handler: ({ ctx, body }) => saveTier(ctx, body as never) },

  { method: "GET", path: "coupons", permission: "growth.view", handler: ({ ctx, query }) => listCoupons(prisma, ctx, z.object({ active: bool, search: z.string().max(40).optional(), take }).parse(query)) },
  { method: "POST", path: "coupons", permission: "growth.manage", handler: ({ ctx, body }) => createCoupon(ctx, body as never) },
  { method: "PATCH", path: "coupons/:id", permission: "growth.manage", handler: ({ ctx, params, body }) => updateCoupon(ctx, params.id, body as never) },
  { method: "GET", path: "coupons/:id/redemptions", permission: "growth.view", handler: ({ ctx, params, query }) => couponRedemptions(prisma, ctx, params.id, z.object({ take }).parse(query).take) },

  // An object, never a bare null: the client unwraps `data ?? envelope`, which would turn "no coupon" into a coupon.
  { method: "GET", path: "orders/:orderId/coupon", permission: "order.view", handler: async ({ ctx, params }) => ({ coupon: await orderCoupon(prisma, ctx, params.orderId) }) },
  { method: "POST", path: "orders/:orderId/coupon", permission: "order.discount", handler: ({ ctx, params, body }) => applyCoupon(ctx, params.orderId, z.object({ code: z.string().trim().min(1).max(40) }).parse(body).code) },
  { method: "POST", path: "orders/:orderId/coupon/remove", permission: "order.discount", handler: ({ ctx, params }) => removeCoupon(ctx, params.orderId) },

  { method: "GET", path: "customers/:id/consent", permission: "customer.view", handler: ({ ctx, params }) => getConsent(prisma, ctx, params.id) },
  { method: "POST", path: "customers/:id/consent", permission: "customer.manage", handler: ({ ctx, params, body }) => setConsent(ctx, params.id, z.array(z.unknown()).max(3).parse((body as { channels?: unknown }).channels) as never) },
  { method: "GET", path: "customers/:id/loyalty", permission: "customer.view", handler: ({ ctx, params }) => loyaltySummary(prisma, ctx, params.id) },
  { method: "GET", path: "customers/:id/referrals", permission: "customer.view", handler: ({ ctx, params }) => customerReferrals(prisma, ctx, params.id) },
  { method: "POST", path: "customers/:id/referral-code", permission: "customer.manage", handler: ({ ctx, params }) => getOrCreateReferralCode(ctx, params.id) },
  { method: "POST", path: "customers/:id/referral", permission: "customer.manage", handler: ({ ctx, params, body }) => attachReferral(ctx, params.id, z.object({ code: z.string().min(4).max(20) }).parse(body).code) },
  { method: "GET", path: "consent/summary", permission: "growth.view", handler: ({ ctx }) => consentSummary(prisma, ctx) },

  // Every referral with both guests' names: bulk loyalty data (Stage A5, D4), Owner only.
  { method: "GET", path: "referrals", permission: "customer.export", handler: ({ ctx, query }) => listReferrals(prisma, ctx, z.object({ status: z.enum(["PENDING", "REWARDED", "REJECTED"]).optional(), take }).parse(query)) },
  { method: "GET", path: "referrals/summary", permission: "growth.view", handler: ({ ctx }) => referralSummary(prisma, ctx) },

  { method: "GET", path: "campaigns", permission: "growth.view", handler: ({ ctx, query }) => listCampaigns(prisma, ctx, z.object({ status: z.string().max(20).optional(), take }).parse(query)) },
  { method: "POST", path: "campaigns", permission: "growth.manage", handler: ({ ctx, body }) => createCampaign(ctx, body as never) },
  { method: "POST", path: "campaigns/preview", permission: "growth.view", handler: ({ ctx, body }) => previewAudience(prisma, ctx, body as never) },
  { method: "GET", path: "campaigns/:id", permission: "growth.view", handler: ({ ctx, params }) => campaignDetail(prisma, ctx, params.id) },
  { method: "PATCH", path: "campaigns/:id", permission: "growth.manage", handler: ({ ctx, params, body }) => updateCampaign(ctx, params.id, body as never) },
  { method: "POST", path: "campaigns/:id/schedule", permission: "growth.manage", handler: ({ ctx, params, body }) => scheduleCampaign(ctx, params.id, (body as { at?: string } | undefined)?.at) },
  // WhatsApp from the owner's own WhatsApp: RESTORA prepares the links, a person sends (campaignHandSend.ts).
  { method: "POST", path: "campaigns/:id/hand-send", permission: "growth.manage", handler: ({ ctx, params }) => startHandSend(ctx, params.id) },
  { method: "GET", path: "campaigns/:id/hand-send", permission: "growth.manage", handler: ({ ctx, params }) => handSendList(prisma, ctx, params.id) },
  { method: "POST", path: "campaigns/:id/hand-send/finish", permission: "growth.manage", handler: ({ ctx, params }) => finishHandSend(ctx, params.id) },
  { method: "POST", path: "campaigns/:id/hand-send/:recipientId/sent", permission: "growth.manage", handler: ({ ctx, params }) => markHandSent(ctx, params.id, params.recipientId) },
  { method: "POST", path: "campaigns/:id/hand-send/:recipientId/undo", permission: "growth.manage", handler: ({ ctx, params }) => undoHandSent(ctx, params.id, params.recipientId) },
  { method: "POST", path: "campaigns/:id/hand-send/:recipientId/skip", permission: "growth.manage", handler: ({ ctx, params }) => skipHandSend(ctx, params.id, params.recipientId) },
  // Today's WhatsApp list: thank-yous, birthdays, anniversaries, win-backs, sent by hand (whatsappDaily.ts).
  { method: "GET", path: "whatsapp-today", permission: "growth.manage", handler: ({ ctx }) => dailyWhatsAppList(prisma, ctx) },
  { method: "POST", path: "whatsapp-today/sent", permission: "growth.manage", handler: ({ ctx, body }) => markDailySent(ctx, body as never) },
  { method: "POST", path: "whatsapp-today/undo", permission: "growth.manage", handler: ({ ctx, body }) => undoDailySent(ctx, body as never) },
  { method: "POST", path: "whatsapp-joins", permission: "customer.manage", handler: ({ ctx, body }) => recordWhatsAppJoin(ctx, body as never) },
  { method: "POST", path: "campaigns/:id/cancel", permission: "growth.manage", handler: ({ ctx, params }) => cancelCampaign(ctx, params.id) },

  { method: "GET", path: "feedback", permission: "customer.view", handler: ({ ctx, query }) => feedbackInbox(prisma, ctx, z.object({ outletId: z.string().optional(), status: z.enum(["NEW", "ACKNOWLEDGED", "RESOLVED"]).optional(), maxRating: z.coerce.number().int().min(1).max(5).optional(), source: z.enum(["STAFF", "GUEST"]).optional(), take, cursor: z.string().optional() }).parse(query)) },
  { method: "GET", path: "feedback/attention", permission: "growth.view", handler: ({ ctx }) => feedbackAttention(prisma, ctx) },
  { method: "GET", path: "feedback/trends", permission: "growth.view", handler: ({ ctx, query }) => feedbackTrends(prisma, ctx, query as never) },
  { method: "POST", path: "feedback/:id/handle", permission: "growth.manage", handler: ({ ctx, params, body }) => handleFeedback(ctx, params.id, body as never) },

  { method: "GET", path: "digest", permission: "reports.view", handler: ({ ctx, query }) => digestPreview(prisma, ctx, z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(query).date) },
], { feature: "growth" });
