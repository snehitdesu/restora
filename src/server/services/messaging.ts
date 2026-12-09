/**
 * Customer messaging (SMS / WhatsApp / e-mail) through the outbox.
 *
 *  - Order messages (below) are transactional: one per (template, order), off until the organization enables the type.
 *  - Every other message (campaigns, birthday / win-back, feedback requests, booking messages) goes through
 *    `queueCustomerMessage`, the one gate that checks the guest's consent for that channel and purpose, a
 *    connected provider for the channel, an address, quiet hours and the weekly marketing cap before anything is queued.
 *
 *  - Nothing is sent unless the organization connected a messaging provider
 *    AND enabled that message type (ORDER_CONFIRMED / ORDER_READY /
 *    PAYMENT_RECEIVED) — the default is off.
 *  - One message per (template, order): the IntegrationDelivery idempotency key
 *    makes repeated events / retries never send twice. Only the masked phone
 *    number and the message text are stored; no credentials, no full numbers.
 *  - Attempts are bounded (maxAttempts) with backoff; a failure is a FAILED
 *    delivery with a secret-free reason, never an order / payment error.
 *  - A timed-out send may still have reached the provider; it is retried only
 *    by an explicit retry (documented at-least-once risk).
 */
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { can } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { maskEmail, maskPhone, normalizeEmail, normalizePhone, parseResendEvent, verifyResendWebhook, type MessageChannel } from "@/integrations/messaging";
import { assertJsonBounds } from "@/server/api/jsonBounds";
import { IntegrationError, nextAttemptAt, safeMessage } from "@/integrations/http";
import { effectiveMode, messagingFor, messagingProviderFor, recordHealth } from "@/server/services/integrations";
import { WHATSAPP_CLOUD, parseWhatsAppStatuses, verifyWhatsAppWebhook, type WhatsAppCloudProvider } from "@/integrations/messaging/whatsappCloud";
import { mayMessage, setConsent, type Purpose } from "@/server/services/consent";
import { systemContext } from "@/server/auth/context";
import { getGrowthSettings } from "@/server/services/growthSettings";
import { orgTimeZone } from "@/server/services/businessDay";
import { localHour } from "@/domain/time";
import { money } from "@/domain/money";
import { log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";

export const MESSAGE_TEMPLATES = ["ORDER_CONFIRMED", "ORDER_READY", "PAYMENT_RECEIVED"] as const;
export type MessageTemplate = (typeof MESSAGE_TEMPLATES)[number];

const ref = (id: string) => id.slice(-6).toUpperCase();

function render(template: MessageTemplate, o: { id: string; total: unknown; outlet: string }): string {
  const total = `Rs.${money(o.total as never).toFixed(2)}`;
  if (template === "ORDER_CONFIRMED") return `${o.outlet}: your order #${ref(o.id)} is confirmed and sent to the kitchen. Total ${total}.`;
  if (template === "ORDER_READY") return `${o.outlet}: your order #${ref(o.id)} is ready.`;
  return `${o.outlet}: payment of ${total} received for order #${ref(o.id)}. Thank you!`;
}

/** DEFERRED: not now (quiet hours); the caller keeps the job and tries again later. */
export type QueueResult = { status: "QUEUED" | "SKIPPED" | "DUPLICATE" | "DEFERRED"; reason?: string; deliveryId?: string };

/**
 * Queue (and send) one customer message for an order. `auto` = triggered by an
 * event: requires the template to be enabled. A manual send (staff) only needs
 * a connected provider. Destination = the order's customer phone.
 */
export const TRAINING_NO_MESSAGES = "Practice order at a training outlet: no message is sent";
const atTrainingOutlet = async (db: PrismaClient, organizationId: string, outletId: string) => Boolean((await db.outlet.findFirst({ where: { id: outletId, organizationId }, select: { isTraining: true } }))?.isTraining);

export async function queueOrderMessage(ctx: AccessContext, input: { template: MessageTemplate; orderId: string; auto?: boolean; channel?: MessageChannel }, db: PrismaClient = prisma): Promise<QueueResult> {
  const m = await messagingFor(db, ctx.organizationId);
  if (!m) return { status: "SKIPPED", reason: "Messaging is not connected" };
  if (input.auto && !m.config.templates[input.template]) return { status: "SKIPPED", reason: `${input.template} messages are turned off` };
  const order = await db.order.findUnique({ where: { id: input.orderId }, select: { id: true, organizationId: true, outletId: true, total: true, customerId: true, customer: { select: { phone: true } } } });
  if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
  if (await atTrainingOutlet(db, ctx.organizationId, order.outletId)) return { status: "SKIPPED", reason: TRAINING_NO_MESSAGES };
  const phone = normalizePhone(order.customer?.phone);
  if (!phone) return { status: "SKIPPED", reason: "The order has no customer mobile number" };
  const outlet = await db.outlet.findUniqueOrThrow({ where: { id: order.outletId }, select: { name: true } });
  const channel = input.channel ?? m.config.channel;
  if (order.customerId && !(await mayMessage(db, ctx.organizationId, order.customerId, channel, "TRANSACTIONAL"))) return { status: "SKIPPED", reason: "The guest opted out of messages on this channel" };
  const key = `msg:${input.template}:${order.id}:${channel}`;
  const prior = await db.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } });
  if (prior) return { status: "DUPLICATE", deliveryId: prior.id };
  let delivery;
  try {
    delivery = await db.integrationDelivery.create({
      data: {
        organizationId: ctx.organizationId, outletId: order.outletId, kind: "MESSAGE", provider: m.connection.provider, mode: effectiveMode(m.connection),
        idempotencyKey: key, target: maskPhone(phone), payload: JSON.stringify({ template: input.template, channel, body: render(input.template, { id: order.id, total: order.total, outlet: outlet.name }) }),
        sourceType: "Order", sourceId: order.id, maxAttempts: 3,
      },
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") return { status: "DUPLICATE" };
    throw e;
  }
  await deliverMessage(ctx, delivery.id, db, phone);
  return { status: "QUEUED", deliveryId: delivery.id };
}

/** Where a stored delivery goes: re-read from the guest's own record at send time, never kept in the outbox. */
async function recipientFor(db: PrismaClient, d: { sourceType: string | null; sourceId: string | null }, channel: MessageChannel): Promise<string | undefined> {
  if (!d.sourceId) return undefined;
  if (d.sourceType === "Digest") {
    const g = await db.growthSettings.findUnique({ where: { organizationId: d.sourceId }, select: { digestPhone: true } });
    return channel === "EMAIL" ? undefined : normalizePhone(g?.digestPhone) ?? undefined;
  }
  let customer: { phone: string | null; email: string | null } | null | undefined;
  if (d.sourceType === "Order") customer = (await db.order.findUnique({ where: { id: d.sourceId }, select: { customer: { select: { phone: true, email: true } } } }))?.customer;
  else if (d.sourceType === "Reservation") customer = (await db.reservation.findUnique({ where: { id: d.sourceId }, select: { customer: { select: { phone: true, email: true } } } }))?.customer;
  else if (d.sourceType === "Customer" || d.sourceType === "Marketing") customer = await db.customer.findUnique({ where: { id: d.sourceId }, select: { phone: true, email: true } });
  if (!customer) return undefined;
  return (channel === "EMAIL" ? normalizeEmail(customer.email) : normalizePhone(customer.phone)) ?? undefined;
}

/**
 * Send (or re-send) a MESSAGE delivery. The full phone number / address is never stored:
 * a retry re-reads it from the customer behind the order, booking or guest the message is about.
 */
export async function deliverMessage(ctx: AccessContext, deliveryId: string, db: PrismaClient = prisma, phone?: string) {
  const d = await db.integrationDelivery.findUnique({ where: { id: deliveryId } });
  if (!d || d.organizationId !== ctx.organizationId || d.kind !== "MESSAGE") throw new NotFoundError("Delivery not found");
  if (d.status === "SENT" || d.status === "DELIVERED") return d;
  if (d.attempts >= d.maxAttempts) throw new ValidationError(`Gave up after ${d.maxAttempts} attempts`);
  const payload = JSON.parse(d.payload) as { channel: MessageChannel; body: string; subject?: string; html?: string };
  const m = await messagingFor(db, ctx.organizationId, payload.channel);
  const to = phone ?? (await recipientFor(db, d, payload.channel));
  const attempts = d.attempts + 1;
  if (!m || !to) {
    return db.integrationDelivery.update({ where: { id: d.id }, data: { status: "FAILED", attempts, lastError: !m ? "Messaging is not connected" : payload.channel === "EMAIL" ? "No customer e-mail address" : "No customer mobile number" } });
  }
  try {
    const statusCallbackUrl = process.env.PUBLIC_BASE_URL && m.provider.name !== "mock" ? `${process.env.PUBLIC_BASE_URL.replace(/\/$/, "")}/api/webhooks/messaging/${m.provider.name}` : undefined;
    const sent = await m.provider.send({ channel: payload.channel, to, body: payload.body, subject: payload.subject, html: payload.html }, { statusCallbackUrl, idempotencyKey: d.idempotencyKey });
    await recordHealth(db, m.connection.id, true);
    const updated = await db.integrationDelivery.update({ where: { id: d.id }, data: { status: "SENT", attempts, providerRef: sent.providerRef, sentAt: new Date(), lastError: null, nextAttemptAt: null } });
    await db.$transaction((tx) => writeAudit(tx, ctx, { action: "MESSAGE_SEND", entityType: "IntegrationDelivery", entityId: d.id, outletId: d.outletId ?? undefined, after: { provider: d.provider, mode: d.mode, target: d.target, status: "SENT", attempt: attempts } }));
    return updated;
  } catch (e) {
    const retryable = e instanceof IntegrationError ? e.retryable : true;
    inc("restora_integration_failures_total", { kind: "message" });
    log.warn("message delivery failed", { event: "integration_failed", kind: "MESSAGE", deliveryId: d.id, provider: d.provider, attempt: attempts, retryable, error: e });
    await recordHealth(db, m.connection.id, false, e);
    const updated = await db.integrationDelivery.update({
      where: { id: d.id },
      data: { status: "FAILED", attempts, lastError: safeMessage(e), nextAttemptAt: retryable && attempts < d.maxAttempts ? nextAttemptAt(attempts) : null },
    });
    await db.$transaction((tx) => writeAudit(tx, ctx, { action: "MESSAGE_SEND", entityType: "IntegrationDelivery", entityId: d.id, outletId: d.outletId ?? undefined, after: { provider: d.provider, mode: d.mode, target: d.target, status: "FAILED", attempt: attempts, error: safeMessage(e) } }));
    return updated;
  }
}

const statusRank: Record<string, number> = { PENDING: 0, FAILED: 1, SENT: 2, DELIVERED: 3 };

/**
 * Provider delivery-status callback (e.g. Twilio StatusCallback). The delivery
 * is found by the provider's message id; the signature is verified with THAT
 * organization's credentials (tenant binding through the outbox row, never a
 * tenant id in the request). Status only moves forward; repeats are no-ops.
 */
export async function handleMessagingStatus(db: PrismaClient, provider: string, url: string, params: Record<string, string>, signature: string | undefined): Promise<{ httpStatus: number; status: string }> {
  const sid = params.MessageSid;
  if (!sid) return { httpStatus: 400, status: "MALFORMED" };
  const d = await db.integrationDelivery.findFirst({ where: { provider, providerRef: sid, kind: "MESSAGE" } });
  if (!d) return { httpStatus: 404, status: "UNKNOWN_MESSAGE" };
  const m = await messagingFor(db, d.organizationId, (JSON.parse(d.payload) as { channel: MessageChannel }).channel);
  if (!m || m.provider.name !== provider || !m.provider.verifyStatusCallback(url, params, signature)) return { httpStatus: 401, status: "INVALID_SIGNATURE" };
  const update = m.provider.parseStatusCallback(params);
  if (!update) return { httpStatus: 200, status: "IGNORED" };
  if ((statusRank[update.status] ?? 0) <= (statusRank[d.status] ?? 0) && !(update.status === "FAILED" && d.status === "SENT")) return { httpStatus: 200, status: "DUPLICATE" };
  await db.integrationDelivery.update({ where: { id: d.id }, data: { status: update.status, lastError: update.error ?? null } });
  return { httpStatus: 200, status: "PROCESSED" };
}

/**
 * Resend delivery events (Svix-signed JSON). The delivery is found by the provider's e-mail id and the signature is
 * checked with THAT organization's webhook secret, so a forged event for another tenant's message is refused.
 */
export async function handleEmailWebhook(db: PrismaClient, rawBody: string, headers: { id?: string; timestamp?: string; signature?: string }): Promise<{ httpStatus: number; status: string }> {
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
    assertJsonBounds(payload);
  } catch (e) {
    if (e instanceof ValidationError || e instanceof SyntaxError) return { httpStatus: 400, status: "MALFORMED" };
    throw e;
  }
  const update = parseResendEvent(payload);
  if (!update) return { httpStatus: 200, status: "IGNORED" };
  const d = await db.integrationDelivery.findFirst({ where: { provider: "resend", providerRef: update.providerRef, kind: "MESSAGE" } });
  if (!d) return { httpStatus: 404, status: "UNKNOWN_MESSAGE" };
  const m = await messagingFor(db, d.organizationId, "EMAIL");
  const secret = m && m.provider.name === "resend" ? (m.provider as unknown as { webhookSecret?: string }).webhookSecret : undefined;
  if (!secret || !verifyResendWebhook(secret, rawBody, headers)) return { httpStatus: 401, status: "INVALID_SIGNATURE" };
  if ((statusRank[update.status] ?? 0) <= (statusRank[d.status] ?? 0) && !(update.status === "FAILED" && (d.status === "SENT" || d.status === "DELIVERED"))) return { httpStatus: 200, status: "DUPLICATE" };
  await db.integrationDelivery.update({ where: { id: d.id }, data: { status: update.status, lastError: update.error ?? null } });
  // A spam complaint is the strongest "stop": withdraw the guest's marketing consent on e-mail at once.
  if (update.error === "Marked as spam" && d.sourceType === "Marketing" && d.sourceId) {
    await setConsent(systemContext(d.organizationId), d.sourceId, [{ channel: "EMAIL", marketing: false }], "GUEST_REPLY", db).catch((e) => log.warn("could not withdraw consent after a spam complaint", { event: "consent_withdraw_failed", error: e }));
  }
  return { httpStatus: 200, status: "PROCESSED" };
}

/**
 * WhatsApp Cloud delivery receipts (roadmap G-35): JSON signed X-Hub-Signature-256 with the app secret. Each receipt's
 * delivery is found by its WhatsApp message id, and the signature is checked with THAT organization's app secret before
 * anything changes, so a forged receipt for another restaurant's message is refused. Status only moves forward.
 */
export async function handleWhatsAppWebhook(db: PrismaClient, rawBody: string, signature: string | undefined): Promise<{ httpStatus: number; status: string }> {
  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
    assertJsonBounds(payload);
  } catch (e) {
    if (e instanceof ValidationError || e instanceof SyntaxError) return { httpStatus: 400, status: "MALFORMED" };
    throw e;
  }
  const updates = parseWhatsAppStatuses(payload);
  if (!updates.length) return { httpStatus: 200, status: "IGNORED" };
  const verified = new Map<string, boolean>();
  let processed = 0;
  for (const update of updates) {
    // tenant-scope: found by the provider's own message id; the organization is then bound by its signature check below
    const d = await db.integrationDelivery.findFirst({ where: { provider: WHATSAPP_CLOUD, providerRef: update.providerRef, kind: "MESSAGE" } });
    if (!d) continue;
    if (!verified.has(d.organizationId)) {
      const m = await messagingFor(db, d.organizationId, "WHATSAPP");
      const secret = m && m.provider.name === WHATSAPP_CLOUD ? (m.provider as WhatsAppCloudProvider).appSecret : undefined;
      verified.set(d.organizationId, Boolean(secret && verifyWhatsAppWebhook(secret, rawBody, signature)));
    }
    if (!verified.get(d.organizationId)) return { httpStatus: 401, status: "INVALID_SIGNATURE" };
    if ((statusRank[update.status] ?? 0) <= (statusRank[d.status] ?? 0) && !(update.status === "FAILED" && (d.status === "SENT" || d.status === "DELIVERED"))) continue;
    await db.integrationDelivery.update({ where: { id: d.id, organizationId: d.organizationId }, data: { status: update.status, lastError: update.error ?? null } });
    processed++;
  }
  return { httpStatus: 200, status: processed ? "PROCESSED" : verified.size ? "DUPLICATE" : "UNKNOWN_MESSAGE" };
}

/**
 * The webhook subscription handshake: Meta calls GET with hub.mode=subscribe, hub.verify_token and hub.challenge. The
 * challenge is echoed when the token matches one of the connected WhatsApp Cloud numbers' verify tokens.
 */
export async function verifyWhatsAppSubscription(db: PrismaClient, q: { mode: string | null; token: string | null; challenge: string | null }): Promise<string | null> {
  if (q.mode !== "subscribe" || !q.token || !q.challenge || !/^[\w-]{1,128}$/.test(q.challenge)) return null;
  // tenant-scope: the handshake carries no tenant; it is answered only when a restaurant's own verify token matches
  const rows = await db.integrationConnection.findMany({ where: { kind: "MESSAGING", provider: WHATSAPP_CLOUD, status: "CONNECTED" }, take: 500 });
  const given = Buffer.from(q.token);
  for (const c of rows) {
    const h = messagingProviderFor(c);
    if (!h || h.provider.name !== WHATSAPP_CLOUD) continue;
    const expected = Buffer.from((h.provider as WhatsAppCloudProvider).verifyToken);
    if (expected.length === given.length && timingSafeEqual(expected, given)) return q.challenge;
  }
  return null;
}

export type CustomerMessageInput = {
  customerId: string;
  channel: MessageChannel;
  purpose: Purpose;
  /** Idempotency key: the same event never sends twice (e.g. `camp:<id>:<customer>`, `life:BIRTHDAY:<customer>:2026`). */
  key: string;
  /** What kind of message (stored with the delivery). */
  template: string;
  body: string;
  subject?: string;
  outletId?: string | null;
  /** Transactional messages name what they are about (Order, Reservation, FeedbackRequest ...). Marketing is always about the guest. */
  about?: { type: "Order" | "Reservation" | "Customer"; id: string };
  batchId?: string;
  now?: Date;
};

/**
 * The 9 AM summary to the number the owner configured (Digest source = the organization; the number is re-read from
 * the settings on every attempt). One per organization per day. Not a guest message: no consent applies.
 */
export async function queueDigestMessage(ctx: AccessContext, input: { date: string; channel: "SMS" | "WHATSAPP"; body: string }, db: PrismaClient = prisma): Promise<QueueResult> {
  const settings = await getGrowthSettings(db, ctx.organizationId);
  const phone = normalizePhone(settings.digestPhone);
  if (!phone) return { status: "SKIPPED", reason: "No summary number is configured" };
  const m = await messagingFor(db, ctx.organizationId, input.channel);
  if (!m) return { status: "SKIPPED", reason: `No ${input.channel} provider is connected` };
  const key = `digest:${ctx.organizationId}:${input.date}`;
  if (await db.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } })) return { status: "DUPLICATE" };
  let delivery;
  try {
    delivery = await db.integrationDelivery.create({
      data: { organizationId: ctx.organizationId, kind: "MESSAGE", provider: m.connection.provider, mode: effectiveMode(m.connection), idempotencyKey: key, target: maskPhone(phone), payload: JSON.stringify({ template: "DAILY_SUMMARY", channel: input.channel, purpose: "TRANSACTIONAL", body: input.body }), sourceType: "Digest", sourceId: ctx.organizationId, maxAttempts: 3 },
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") return { status: "DUPLICATE" };
    throw e;
  }
  await deliverMessage(ctx, delivery.id, db, phone);
  return { status: "QUEUED", deliveryId: delivery.id };
}

/**
 * Roadmap G-32: the morning summary by e-mail to each active Owner of the organization (their sign-in address), when
 * e-mail is connected (Integrations > Messaging). Once per Owner per day; the address is masked in the outbox.
 */
export async function queueDigestEmails(ctx: AccessContext, input: { date: string; subject: string; body: string }, db: PrismaClient = prisma): Promise<{ queued: number; reason?: string }> {
  const m = await messagingFor(db, ctx.organizationId, "EMAIL");
  if (!m) return { queued: 0, reason: "E-mail is not connected" };
  const owners = await db.membership.findMany({
    where: { organizationId: ctx.organizationId, role: "OWNER", active: true, user: { active: true } },
    select: { user: { select: { id: true, email: true } } },
  });
  let queued = 0;
  for (const { user } of owners) {
    const address = normalizeEmail(user.email);
    if (!address) continue;
    const key = `digest-email:${ctx.organizationId}:${input.date}:${user.id}`;
    if (await db.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } })) continue;
    let delivery;
    try {
      delivery = await db.integrationDelivery.create({
        data: { organizationId: ctx.organizationId, kind: "MESSAGE", provider: m.connection.provider, mode: effectiveMode(m.connection), idempotencyKey: key, target: maskEmail(address), payload: JSON.stringify({ template: "DAILY_SUMMARY", channel: "EMAIL", purpose: "TRANSACTIONAL", subject: input.subject, body: input.body }), sourceType: "Digest", sourceId: ctx.organizationId, maxAttempts: 3 },
      });
    } catch (e) {
      if ((e as { code?: string })?.code === "P2002") continue;
      throw e;
    }
    await deliverMessage(ctx, delivery.id, db, address);
    queued++;
  }
  return { queued };
}

/** Marketing quiet hours in the organization's time zone: start inclusive, end exclusive, wrapping midnight. */
export function inQuietHours(now: Date, tz: string, start: number, end: number): boolean {
  if (start === end) return false;
  const h = localHour(now, tz);
  return start < end ? h >= start && h < end : h >= start || h < end;
}

/**
 * The one gate for every message that is not an order receipt. Nothing is queued unless: a provider for the channel
 * is connected; the guest has an address on that channel; the guest agreed (marketing: explicit yes; transactional:
 * not opted out); for marketing, it is outside quiet hours and the guest is under the weekly cap. Internal: callers
 * authorized the action themselves.
 */
export async function queueCustomerMessage(ctx: AccessContext, input: CustomerMessageInput, db: PrismaClient = prisma): Promise<QueueResult> {
  const now = input.now ?? new Date();
  const m = await messagingFor(db, ctx.organizationId, input.channel);
  if (!m) return { status: "SKIPPED", reason: `No ${input.channel} provider is connected` };
  const customer = await db.customer.findUnique({ where: { id: input.customerId }, select: { id: true, organizationId: true, phone: true, email: true } });
  if (!customer || customer.organizationId !== ctx.organizationId) throw new NotFoundError("Customer not found");
  const address = input.channel === "EMAIL" ? normalizeEmail(customer.email) : normalizePhone(customer.phone);
  if (!address) return { status: "SKIPPED", reason: input.channel === "EMAIL" ? "The guest has no e-mail address" : "The guest has no mobile number" };
  if (!(await mayMessage(db, ctx.organizationId, customer.id, input.channel, input.purpose))) {
    return { status: "SKIPPED", reason: input.purpose === "MARKETING" ? "The guest has not agreed to offers on this channel" : "The guest opted out of messages on this channel" };
  }
  const prior = await db.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: input.key } } });
  if (prior) return { status: "DUPLICATE", deliveryId: prior.id };
  if (input.purpose === "MARKETING") {
    const settings = await getGrowthSettings(db, ctx.organizationId);
    const tz = await orgTimeZone(db, ctx);
    if (inQuietHours(now, tz, settings.quietHoursStart, settings.quietHoursEnd)) return { status: "DEFERRED", reason: "Quiet hours" };
    const recent = await db.integrationDelivery.count({ where: { organizationId: ctx.organizationId, kind: "MESSAGE", sourceType: "Marketing", sourceId: customer.id, createdAt: { gte: new Date(now.getTime() - 7 * 86400_000) }, status: { not: "SKIPPED" } } });
    if (recent >= settings.marketingWeeklyCap) return { status: "SKIPPED", reason: "Weekly message limit reached for this guest" };
  }
  const about = input.purpose === "MARKETING" ? { type: "Marketing", id: customer.id } : input.about ?? { type: "Customer", id: customer.id };
  let delivery;
  try {
    delivery = await db.integrationDelivery.create({
      data: {
        organizationId: ctx.organizationId, outletId: input.outletId ?? null, kind: "MESSAGE", provider: m.connection.provider, mode: effectiveMode(m.connection),
        idempotencyKey: input.key, target: input.channel === "EMAIL" ? maskEmail(address) : maskPhone(address),
        payload: JSON.stringify({ template: input.template, channel: input.channel, purpose: input.purpose, subject: input.subject, body: input.body }),
        sourceType: about.type, sourceId: about.id, batchId: input.batchId, maxAttempts: 3,
      },
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") return { status: "DUPLICATE" };
    throw e;
  }
  await deliverMessage(ctx, delivery.id, db, address);
  return { status: "QUEUED", deliveryId: delivery.id };
}

// ---------------- staff-facing ----------------

const listSchema = z.object({ kind: z.enum(["MESSAGE", "AGGREGATOR_STATUS", "AGGREGATOR_ITEM", "ACCOUNTING_VOUCHER"]).optional(), status: z.enum(["PENDING", "SENT", "DELIVERED", "FAILED", "SKIPPED"]).optional(), take: z.coerce.number().int().min(1).max(200).default(50) });

/** Outbox (integration.manage): what was sent where, status, attempts, last error. */
export async function listDeliveries(db: PrismaClient, ctx: AccessContext, input: z.input<typeof listSchema> = {}) {
  if (!can(ctx, "integration.manage")) throw new ForbiddenError('Missing permission "integration.manage"');
  const f = listSchema.parse(input);
  const rows = await db.integrationDelivery.findMany({ where: { organizationId: ctx.organizationId, ...(f.kind ? { kind: f.kind } : {}), ...(f.status ? { status: f.status } : {}) }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: f.take });
  return rows.map((r) => ({ id: r.id, kind: r.kind, provider: r.provider, mode: r.mode, target: r.target, status: r.status, attempts: r.attempts, maxAttempts: r.maxAttempts, lastError: r.lastError, providerRef: r.providerRef, sourceType: r.sourceType, sourceId: r.sourceId, createdAt: r.createdAt, sentAt: r.sentAt, nextAttemptAt: r.nextAttemptAt }));
}

/** Staff send of a receipt / status message for one order (customer must have a mobile number). */
export async function sendOrderMessage(ctx: AccessContext, orderId: string, template: MessageTemplate, db: PrismaClient = prisma) {
  const order = await db.order.findUnique({ where: { id: orderId }, select: { organizationId: true, outletId: true } });
  if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
  assertOutletAccess(ctx, order.outletId);
  if (!can(ctx, "customer.view", order.outletId) || !can(ctx, "order.view", order.outletId)) throw new ForbiddenError("Missing permission to message customers");
  return queueOrderMessage(ctx, { template, orderId }, db);
}

// ---------------------------------------------------------------- the bill by e-mail (Owner, 2026-11-19)

const escHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * The bill e-mail: exactly the lines the bill printer prints (printing.ts thermalBillDoc → escpos.ts receiptDoc, same
 * template and columns), as plain text and as a monospace HTML block, so the e-mailed bill and the paper bill never
 * disagree about a line or an amount.
 */
export async function billEmailContent(db: PrismaClient, ctx: AccessContext, orderId: string): Promise<{ subject: string; body: string; html: string; outletId: string }> {
  const { getOrderBill } = await import("@/server/services/bill");
  const { thermalBillDoc } = await import("@/server/services/printing");
  const { plain } = await import("@/integrations/printer/escpos");
  const bill = await getOrderBill(db, ctx, orderId);
  const order = await db.order.findFirstOrThrow({ where: { id: orderId, organizationId: ctx.organizationId }, select: { outletId: true } });
  const { lines } = await thermalBillDoc(db, ctx, bill, order.outletId);
  const text = plain(lines);
  const name = bill.restaurant.name;
  const subject = `Your bill from ${name} - Bill No ${bill.billNo}`.slice(0, 200);
  const body = `Thank you for visiting ${name}. Your bill is below.\n\n${text}\n`;
  const rows = lines
    .map((l) => {
      const t = escHtml(l.text ?? "") || "&nbsp;";
      const style = [l.center ? "text-align:center" : "", l.bold ? "font-weight:bold" : ""].filter(Boolean).join(";");
      return style ? `<div style="${style}">${t}</div>` : `<div>${t}</div>`;
    })
    .join("");
  const html =
    `<!doctype html><html><body style="margin:0;padding:16px;background:#f4f1ea">` +
    `<p style="font-family:Arial,sans-serif;font-size:14px;color:#231915">Thank you for visiting ${escHtml(name)}. Your bill is below.</p>` +
    `<div style="display:inline-block;background:#fff;padding:16px 20px;border:1px solid #e5ded2;border-radius:8px">` +
    `<div style="font-family:'Courier New',Courier,monospace;font-size:13px;line-height:1.35;white-space:pre;color:#000">${rows}</div></div>` +
    `</body></html>`;
  return { subject, body, html, outletId: order.outletId };
}

/**
 * E-mail the guest their bill.
 *  - `auto` (after the bill is paid): only when the organization ticked "E-mail the bill" on its e-mail connection, the
 *    order's guest has an e-mail address and has not opted out of e-mail. Once per order, ever.
 *  - Manual (staff, from the bill): to the guest's address or an address the guest gave at the counter (`to`); a
 *    second manual send is a new message (the guest asked again).
 * The full address is never stored (masked in the outbox); a retry of a counter-typed address therefore cannot re-read
 * it and the cashier sends again.
 */
export async function queueBillEmail(ctx: AccessContext, input: { orderId: string; auto?: boolean; to?: string }, db: PrismaClient = prisma): Promise<QueueResult> {
  const m = await messagingFor(db, ctx.organizationId, "EMAIL");
  if (!m) return { status: "SKIPPED", reason: "E-mail is not connected (Integrations > Messaging)" };
  if (input.auto && !m.config.emailBill) return { status: "SKIPPED", reason: "E-mailing the bill is turned off" };
  const order = await db.order.findFirst({ where: { id: input.orderId, organizationId: ctx.organizationId }, select: { id: true, organizationId: true, outletId: true, customerId: true, customer: { select: { email: true } } } });
  if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
  if (await atTrainingOutlet(db, ctx.organizationId, order.outletId)) return { status: "SKIPPED", reason: TRAINING_NO_MESSAGES };
  const typed = input.to !== undefined;
  const address = typed ? normalizeEmail(input.to) : normalizeEmail(order.customer?.email);
  if (!address) return { status: "SKIPPED", reason: typed ? "That is not a valid e-mail address" : "The guest has no e-mail address" };
  if (input.auto && order.customerId && !(await mayMessage(db, ctx.organizationId, order.customerId, "EMAIL", "TRANSACTIONAL"))) {
    return { status: "SKIPPED", reason: "The guest opted out of e-mail" };
  }
  const base = `msg:BILL_EMAIL:${order.id}`;
  const prior = await db.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: base } } });
  if (prior && input.auto) return { status: "DUPLICATE", deliveryId: prior.id };
  const key = prior ? `${base}:${randomUUID()}` : base;
  const content = await billEmailContent(db, ctx, order.id);
  let delivery;
  try {
    delivery = await db.integrationDelivery.create({
      data: {
        organizationId: ctx.organizationId, outletId: order.outletId, kind: "MESSAGE", provider: m.connection.provider, mode: effectiveMode(m.connection),
        idempotencyKey: key, target: maskEmail(address),
        payload: JSON.stringify({ template: "BILL_EMAIL", channel: "EMAIL", subject: content.subject, body: content.body, html: content.html }),
        sourceType: "Order", sourceId: order.id, maxAttempts: 3,
      },
    });
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") return { status: "DUPLICATE" };
    throw e;
  }
  const sent = await deliverMessage(ctx, delivery.id, db, address);
  if (sent.status === "FAILED") return { status: "QUEUED", deliveryId: delivery.id, reason: sent.lastError ?? "Not sent" };
  return { status: "QUEUED", deliveryId: delivery.id };
}

/** Staff action from the bill: e-mail it now (needs order access and permission to contact guests). */
export async function sendBillEmail(ctx: AccessContext, orderId: string, to: string | undefined, db: PrismaClient = prisma) {
  const order = await db.order.findFirst({ where: { id: orderId, organizationId: ctx.organizationId }, select: { organizationId: true, outletId: true } });
  if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
  assertOutletAccess(ctx, order.outletId);
  if (!can(ctx, "order.view", order.outletId)) throw new ForbiddenError("Missing permission to send this bill");
  const r = await queueBillEmail(ctx, { orderId, to }, db);
  if (r.status === "SKIPPED") throw new ValidationError(r.reason ?? "The bill was not e-mailed");
  const d = r.deliveryId ? await db.integrationDelivery.findFirst({ where: { id: r.deliveryId, organizationId: ctx.organizationId }, select: { status: true, lastError: true, target: true } }) : null;
  return { status: d?.status ?? "QUEUED", target: d?.target ?? null, error: d?.status === "FAILED" ? d.lastError : null };
}
