/**
 * WhatsApp campaigns sent from the restaurant's own WhatsApp, by hand (Owner request 2026-11-24: Coders' Cafe wants
 * guests to receive offers "through his WhatsApp only").
 *
 * WhatsApp does not let software send from an ordinary WhatsApp or WhatsApp Business app account, so RESTORA prepares
 * and a person sends:
 *  - A WhatsApp DRAFT is started "by hand" instead of being scheduled: the audience is resolved once (the same rules as
 *    any campaign: consent on WhatsApp, a mobile number, the audience filters) into recipient rows, and the campaign
 *    is HAND_SENDING. No messaging provider is needed, and the scheduled sender (runCampaigns) never picks it up.
 *  - For each waiting guest RESTORA builds a wa.me link with the personalised message and the unsubscribe link already
 *    written; the owner taps it, WhatsApp opens on his own phone or WhatsApp Web, and he presses Send there.
 *  - The same rules as automatic sending are checked when the list is built and again when a guest is marked sent:
 *    consent still given, quiet hours, the weekly cap per guest. A daily limit (HAND_SEND_DAILY_LIMIT in any 24 hours)
 *    protects the owner's number: WhatsApp bans numbers that send many messages to people who report them.
 *  - Marking a guest sent records an outbox row (provider owner_whatsapp, status SENT, masked number only), so the
 *    weekly cap, the campaign's counts and the outbox see hand-sent messages exactly like provider-sent ones.
 *    "Did not send" puts the guest back in the queue and the outbox row stops counting (SKIPPED).
 *
 * RESTORA cannot see whether the owner really pressed Send in WhatsApp: a guest counts as sent when the link is opened
 * (the cautious choice for the weekly cap), and the owner can undo it.
 */
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { type AccessContext, ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, type Tx, runInTx } from "@/server/services/_workflow";
import { marketingFooter, referralCodeFor, renderBody, resolveAudience, usesReferral, type Audience } from "@/server/services/campaigns";
import { mayMessage } from "@/server/services/consent";
import { getGrowthSettings } from "@/server/services/growthSettings";
import { orgTimeZone } from "@/server/services/businessDay";
import { inQuietHours } from "@/server/services/messaging";
import { maskPhone, normalizePhone } from "@/integrations/messaging";

export const HAND_SENDING = "HAND_SENDING";
export const HAND_SEND_PROVIDER = "owner_whatsapp";
/** Hand-sent WhatsApp messages per organization in any 24 hours. */
export const HAND_SEND_DAILY_LIMIT = 50;
/** Waiting guests returned per request (the list is worked through from the top). */
export const HAND_SEND_PAGE = 100;

const key = (campaignId: string, customerId: string) => `camp:${campaignId}:${customerId}`;

/** wa.me wants the number in international form without "+"; the text is the whole message. */
export function whatsAppLink(phoneE164: string, text: string): string {
  return `https://wa.me/${phoneE164.replace(/^\+/, "")}?text=${encodeURIComponent(text)}`;
}

async function loadCampaign(db: PrismaClient | Tx, ctx: AccessContext, id: string) {
  const c = await db.campaign.findFirst({ where: { id, organizationId: ctx.organizationId } });
  if (!c) throw new NotFoundError("Campaign not found");
  return c;
}

/** Hand-sent WhatsApp messages in the last 24 hours (campaigns and the daily list share HAND_SEND_DAILY_LIMIT). */
export async function dailyUsed(db: PrismaClient | Tx, organizationId: string, now: Date) {
  return db.integrationDelivery.count({ where: { organizationId, kind: "MESSAGE", provider: HAND_SEND_PROVIDER, status: { not: "SKIPPED" }, createdAt: { gte: new Date(now.getTime() - 86400_000) } } });
}

export async function quietNow(db: PrismaClient | Tx, ctx: AccessContext, now: Date) {
  const s = await getGrowthSettings(db as PrismaClient, ctx.organizationId);
  const tz = await orgTimeZone(db as PrismaClient, ctx);
  return { quiet: inQuietHours(now, tz, s.quietHoursStart, s.quietHoursEnd), start: s.quietHoursStart, end: s.quietHoursEnd, weeklyCap: s.marketingWeeklyCap };
}

/**
 * Record one hand-sent WhatsApp message in the outbox (status SENT, masked number only). A key put back with
 * "Did not send" (SKIPPED) is reused, so a key is still one message.
 */
export async function recordHandDelivery(tx: Tx, ctx: AccessContext, m: { key: string; phone: string; body: string; template: string; subject: string; purpose: "MARKETING" | "TRANSACTIONAL"; sourceType: string; sourceId: string; batchId?: string | null; outletId?: string | null; now: Date }) {
  const data = {
    provider: HAND_SEND_PROVIDER, mode: "LIVE", status: "SENT", attempts: 1, maxAttempts: 1, target: maskPhone(m.phone), sentAt: m.now, lastError: null,
    payload: JSON.stringify({ template: m.template, channel: "WHATSAPP", purpose: m.purpose, subject: m.subject, body: m.body, sentBy: "hand" }),
  };
  const prior = await tx.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: m.key } } });
  if (prior && prior.status !== "SKIPPED") return { delivery: prior, duplicate: true };
  const delivery = prior
    ? await tx.integrationDelivery.update({ where: { id: prior.id, organizationId: ctx.organizationId }, data: { ...data, createdAt: m.now } })
    : await tx.integrationDelivery.create({ data: { ...data, organizationId: ctx.organizationId, outletId: m.outletId ?? null, kind: "MESSAGE", idempotencyKey: m.key, sourceType: m.sourceType, sourceId: m.sourceId, batchId: m.batchId ?? null, createdAt: m.now } });
  await writeAudit(tx, ctx, { action: "MESSAGE_SEND", entityType: "IntegrationDelivery", entityId: delivery.id, after: { provider: HAND_SEND_PROVIDER, target: delivery.target, status: "SENT", template: m.template } });
  return { delivery, duplicate: false };
}

export async function weeklyCounts(db: PrismaClient | Tx, organizationId: string, customerIds: string[], now: Date) {
  if (!customerIds.length) return new Map<string, number>();
  const g = await db.integrationDelivery.groupBy({
    by: ["sourceId"],
    where: { organizationId, kind: "MESSAGE", sourceType: "Marketing", sourceId: { in: customerIds }, status: { not: "SKIPPED" }, createdAt: { gte: new Date(now.getTime() - 7 * 86400_000) } },
    _count: { _all: true },
  });
  return new Map(g.map((x) => [x.sourceId ?? "", x._count._all]));
}

/** What every message of this campaign is built from (read once per request). */
async function messageParts(db: PrismaClient | Tx, c: { organizationId: string; body: string; couponId: string | null }) {
  const coupon = c.couponId ? await db.coupon.findFirst({ where: { id: c.couponId, organizationId: c.organizationId }, select: { code: true, active: true } }) : null;
  const org = await db.organization.findUnique({ where: { id: c.organizationId }, select: { name: true } });
  return { body: c.body, code: coupon?.active ? coupon.code : "", restaurant: org?.name ?? "" };
}

const messageFor = (p: { body: string; code: string; restaurant: string }, customer: { id: string; name: string }, referral: string | null = null) =>
  renderBody(p.body, { name: customer.name, code: p.code, restaurant: p.restaurant, referral }) + marketingFooter(customer.id, "WHATSAPP");

/** Referral codes for a {referral} message, read (they are created when the campaign starts). */
async function referralCodes(db: PrismaClient | Tx, organizationId: string, body: string, customerIds: string[]) {
  if (!usesReferral(body) || !customerIds.length) return new Map<string, string>();
  return new Map((await db.referralCode.findMany({ where: { organizationId, customerId: { in: customerIds } }, select: { customerId: true, code: true } })).map((r) => [r.customerId, r.code]));
}

/** Start a WhatsApp draft as a hand-sent campaign: the guests who match now become its list. */
export async function startHandSend(ctx: AccessContext, id: string, db: Client = prisma, now = new Date()) {
  assertCan(ctx, "growth.manage");
  return runInTx(db, async (tx) => {
    const c = await loadCampaign(tx, ctx, id);
    if (c.status !== "DRAFT") throw new ConflictError("Only a draft can be started");
    if (c.channel !== "WHATSAPP") throw new ValidationError("Only a WhatsApp campaign can be sent from your own WhatsApp");
    if (!(process.env.PUBLIC_BASE_URL ?? "").trim()) throw new ValidationError("PUBLIC_BASE_URL must be set so every marketing message can carry an unsubscribe link");
    const members = await resolveAudience(tx as unknown as PrismaClient, ctx.organizationId, "WHATSAPP", JSON.parse(c.audience) as Audience, now);
    if (!members.length) throw new ValidationError("Nobody matches this audience (guests must have agreed to WhatsApp offers)");
    // A {referral} message: every guest's code exists before the first link is built.
    if (usesReferral(c.body)) for (const m of members) await referralCodeFor(tx, ctx.organizationId, m.customerId);
    for (let i = 0; i < members.length; i += 500) await tx.campaignRecipient.createMany({ data: members.slice(i, i + 500).map((m) => ({ organizationId: ctx.organizationId, campaignId: id, customerId: m.customerId })) });
    await tx.campaign.updateMany({ where: { id, organizationId: ctx.organizationId }, data: { status: HAND_SENDING, startedAt: now, recipientCount: members.length } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Campaign", entityId: id, before: { status: "DRAFT" }, after: { status: HAND_SENDING, recipients: members.length } });
    return { id, status: HAND_SENDING, recipientCount: members.length };
  });
}

export type HandSendRow = { recipientId: string; customerId: string; name: string; phone: string; status: string; link: string | null; blocked: string | null };
export type HandSendList = {
  status: string; dailyLimit: number; sentLast24h: number; quietHours: { now: boolean; start: number; end: number };
  counts: Record<string, number>; waiting: HandSendRow[]; recentlySent: HandSendRow[];
};

/**
 * The owner's list: waiting guests with their links (or why not now), and the latest guests marked sent (to undo).
 * Read-only. Needs growth.manage and customer.view: the links carry the guests' numbers.
 */
export async function handSendList(db: PrismaClient, ctx: AccessContext, id: string, now = new Date()): Promise<HandSendList> {
  assertCan(ctx, "growth.manage");
  assertCan(ctx, "customer.view");
  const c = await loadCampaign(db, ctx, id);
  if (c.channel !== "WHATSAPP") throw new ValidationError("This is not a WhatsApp campaign");
  const g = await db.campaignRecipient.groupBy({ by: ["status"], where: { organizationId: ctx.organizationId, campaignId: id }, _count: { _all: true } });
  const counts = Object.fromEntries(g.map((x) => [x.status, x._count._all]));
  const q = await quietNow(db, ctx, now);
  const used = await dailyUsed(db, ctx.organizationId, now);
  const active = c.status === HAND_SENDING;
  const waitingRows = active ? await db.campaignRecipient.findMany({ where: { organizationId: ctx.organizationId, campaignId: id, status: "QUEUED" }, orderBy: { id: "asc" }, take: HAND_SEND_PAGE }) : [];
  const sentRows = await db.campaignRecipient.findMany({ where: { organizationId: ctx.organizationId, campaignId: id, status: "SENT" }, orderBy: { id: "desc" }, take: 20 });
  const ids = [...waitingRows, ...sentRows].map((r) => r.customerId);
  const customers = new Map((await db.customer.findMany({ where: { organizationId: ctx.organizationId, id: { in: ids } }, select: { id: true, name: true, phone: true } })).map((x) => [x.id, x]));
  const weekly = await weeklyCounts(db, ctx.organizationId, waitingRows.map((r) => r.customerId), now);
  const consents = new Map((await db.customerConsent.findMany({ where: { organizationId: ctx.organizationId, channel: "WHATSAPP", customerId: { in: waitingRows.map((r) => r.customerId) } }, select: { customerId: true, marketing: true } })).map((x) => [x.customerId, x.marketing]));
  const parts = waitingRows.length ? await messageParts(db, c) : null;
  const codes = await referralCodes(db, ctx.organizationId, c.body, waitingRows.map((r) => r.customerId));
  let budget = HAND_SEND_DAILY_LIMIT - used;
  const waiting: HandSendRow[] = [];
  for (const r of waitingRows) {
    const cust = customers.get(r.customerId);
    const phone = normalizePhone(cust?.phone);
    let blocked: string | null = null;
    if (!cust || !phone) blocked = "No mobile number";
    else if (consents.get(r.customerId) !== true) blocked = "No longer agrees to WhatsApp offers";
    else if ((weekly.get(r.customerId) ?? 0) >= q.weeklyCap) blocked = "Weekly message limit reached for this guest";
    else if (q.quiet) blocked = `Quiet hours (${q.start}:00 to ${q.end}:00)`;
    else if (budget <= 0) blocked = `Today's limit of ${HAND_SEND_DAILY_LIMIT} WhatsApp messages is reached`;
    let link: string | null = null;
    if (!blocked) {
      link = whatsAppLink(phone!, messageFor(parts!, cust!, codes.get(r.customerId) ?? null));
      budget--;
    }
    waiting.push({ recipientId: r.id, customerId: r.customerId, name: cust?.name ?? "Guest", phone: phone ? maskPhone(phone) : "", status: r.status, link, blocked });
  }
  const recentlySent: HandSendRow[] = sentRows.map((r) => {
    const cust = customers.get(r.customerId);
    const phone = normalizePhone(cust?.phone);
    return { recipientId: r.id, customerId: r.customerId, name: cust?.name ?? "Guest", phone: phone ? maskPhone(phone) : "", status: r.status, link: null, blocked: null };
  });
  return { status: c.status, dailyLimit: HAND_SEND_DAILY_LIMIT, sentLast24h: used, quietHours: { now: q.quiet, start: q.start, end: q.end }, counts, waiting, recentlySent };
}

async function loadRecipient(tx: Tx, ctx: AccessContext, campaignId: string, recipientId: string) {
  const c = await loadCampaign(tx, ctx, campaignId);
  if (c.status !== HAND_SENDING) throw new ConflictError("This campaign is not being sent by hand");
  const r = await tx.campaignRecipient.findFirst({ where: { id: recipientId, organizationId: ctx.organizationId, campaignId: c.id } });
  if (!r) throw new NotFoundError("Guest not found in this campaign");
  return { c, r };
}

/** The owner opened the guest's WhatsApp link: the guest counts as sent (rules re-checked first). */
export async function markHandSent(ctx: AccessContext, campaignId: string, recipientId: string, db: Client = prisma, now = new Date()) {
  assertCan(ctx, "growth.manage");
  return runInTx(db, async (tx) => {
    const { c, r } = await loadRecipient(tx, ctx, campaignId, recipientId);
    if (r.status === "SENT") return { status: "SENT" as const, duplicate: true };
    if (r.status !== "QUEUED") throw new ConflictError("This guest was skipped");
    const cust = await tx.customer.findFirst({ where: { id: r.customerId, organizationId: ctx.organizationId }, select: { id: true, name: true, phone: true } });
    const phone = normalizePhone(cust?.phone);
    if (!cust || !phone) throw new ValidationError("The guest has no mobile number");
    if (!(await mayMessage(tx, ctx.organizationId, cust.id, "WHATSAPP", "MARKETING"))) throw new ValidationError("The guest no longer agrees to WhatsApp offers");
    const q = await quietNow(tx, ctx, now);
    if (q.quiet) throw new ValidationError(`Quiet hours (${q.start}:00 to ${q.end}:00): send in the morning`);
    if (((await weeklyCounts(tx, ctx.organizationId, [cust.id], now)).get(cust.id) ?? 0) >= q.weeklyCap) throw new ValidationError("Weekly message limit reached for this guest");
    if ((await dailyUsed(tx, ctx.organizationId, now)) >= HAND_SEND_DAILY_LIMIT) throw new ValidationError(`Today's limit of ${HAND_SEND_DAILY_LIMIT} WhatsApp messages is reached`);
    const body = messageFor(await messageParts(tx, c), cust, usesReferral(c.body) ? await referralCodeFor(tx, ctx.organizationId, cust.id) : null);
    // A guest put back with "Did not send" reuses the row: one message per guest per campaign, as with automatic sending.
    const { delivery: d } = await recordHandDelivery(tx, ctx, { key: key(c.id, cust.id), phone, body, template: `CAMPAIGN_${c.kind}`, subject: c.name, purpose: "MARKETING", sourceType: "Marketing", sourceId: cust.id, batchId: c.id, now });
    await tx.campaignRecipient.updateMany({ where: { id: r.id, organizationId: ctx.organizationId }, data: { status: "SENT", deliveryId: d.id } });
    return { status: "SENT" as const, duplicate: false };
  });
}

/** "Did not send": the guest goes back to the list and the message stops counting towards the limits. */
export async function undoHandSent(ctx: AccessContext, campaignId: string, recipientId: string, db: Client = prisma) {
  assertCan(ctx, "growth.manage");
  return runInTx(db, async (tx) => {
    const { r } = await loadRecipient(tx, ctx, campaignId, recipientId);
    if (r.status !== "SENT") throw new ConflictError("This guest is not marked sent");
    if (r.deliveryId) await tx.integrationDelivery.updateMany({ where: { id: r.deliveryId, organizationId: ctx.organizationId, provider: HAND_SEND_PROVIDER }, data: { status: "SKIPPED", lastError: "Not sent (undone by staff)" } });
    await tx.campaignRecipient.updateMany({ where: { id: r.id, organizationId: ctx.organizationId }, data: { status: "QUEUED" } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "CampaignRecipient", entityId: r.id, before: { status: "SENT" }, after: { status: "QUEUED", reason: "not sent" } });
    return { status: "QUEUED" as const };
  });
}

/** Leave this guest out of the campaign. */
export async function skipHandSend(ctx: AccessContext, campaignId: string, recipientId: string, db: Client = prisma) {
  assertCan(ctx, "growth.manage");
  return runInTx(db, async (tx) => {
    const { r } = await loadRecipient(tx, ctx, campaignId, recipientId);
    if (r.status !== "QUEUED") throw new ConflictError("Only a waiting guest can be skipped");
    await tx.campaignRecipient.updateMany({ where: { id: r.id, organizationId: ctx.organizationId }, data: { status: "SKIPPED", skipReason: "Skipped by staff" } });
    return { status: "SKIPPED" as const };
  });
}

/** Done: whoever is still waiting is left out, and the campaign becomes a record (SENT). */
export async function finishHandSend(ctx: AccessContext, campaignId: string, db: Client = prisma, now = new Date()) {
  assertCan(ctx, "growth.manage");
  return runInTx(db, async (tx) => {
    const c = await loadCampaign(tx, ctx, campaignId);
    if (c.status !== HAND_SENDING) throw new ConflictError("This campaign is not being sent by hand");
    const left = await tx.campaignRecipient.updateMany({ where: { organizationId: ctx.organizationId, campaignId, status: "QUEUED" }, data: { status: "SKIPPED", skipReason: "Not sent before the campaign was finished" } });
    await tx.campaign.updateMany({ where: { id: campaignId, organizationId: ctx.organizationId }, data: { status: "SENT", completedAt: now } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Campaign", entityId: campaignId, before: { status: HAND_SENDING }, after: { status: "SENT", notSent: left.count } });
    return { status: "SENT" as const, notSent: left.count };
  });
}
