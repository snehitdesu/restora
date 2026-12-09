/**
 * Today's WhatsApp list (Owner request 2026-11-24): the personal messages worth sending today, each ready to send from
 * the restaurant's own WhatsApp with one tap, the way hand-sent campaigns work (campaignHandSend.ts).
 *
 *  - THANKYOU: a guest whose FIRST paid visit was in the last 24 hours. "Thank you for visiting", with the feedback
 *    link when feedback requests are on (the same link and request the automatic sender would use; sending it here
 *    marks the request sent, so the guest never gets it twice). About their own visit, so it is transactional: allowed
 *    unless the guest opted out of WhatsApp. A happy guest is then offered the review link by the feedback page.
 *  - BIRTHDAY / ANNIVERSARY: today (the organization's local date), WhatsApp offers agreed. The settings' coupon is
 *    included when one is chosen. Same idempotency key as the automatic offer, so a guest is wished once a year.
 *  - WINBACK: no paid visit for the settings' win-back days, WhatsApp offers agreed; one per cooldown window (the
 *    automatic win-back's key).
 * Offers obey the marketing rules (consent, quiet hours, the weekly cap); every hand-sent message counts towards
 * HAND_SEND_DAILY_LIMIT. The message is always rebuilt on the server: a client never supplies the text.
 */
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { type Client, type Tx, runInTx } from "@/server/services/_workflow";
import { getGrowthSettings, type GrowthSettingsView } from "@/server/services/growthSettings";
import { orgTimeZone } from "@/server/services/businessDay";
import { mayMessage } from "@/server/services/consent";
import { marketingFooter, renderBody } from "@/server/services/campaigns";
import { dateMatchesToday } from "@/server/services/lifecycle";
import { HAND_SEND_DAILY_LIMIT, HAND_SEND_PROVIDER, dailyUsed, quietNow, recordHandDelivery, weeklyCounts, whatsAppLink } from "@/server/services/campaignHandSend";
import { localDate } from "@/domain/time";
import { maskPhone, normalizePhone } from "@/integrations/messaging";

export const DAILY_KINDS = ["THANKYOU", "BIRTHDAY", "ANNIVERSARY", "WINBACK"] as const;
export type DailyKind = (typeof DAILY_KINDS)[number];
/** Guests listed per kind (the oldest-lapsed win-backs first). */
export const DAILY_PER_KIND = 30;

export type DailyItem = { kind: DailyKind; customerId: string; name: string; phone: string; link: string | null; blocked: string | null };
export type DailyList = { dailyLimit: number; sentLast24h: number; quietHours: { now: boolean; start: number; end: number }; items: DailyItem[]; done: Array<{ kind: DailyKind; customerId: string; name: string }> };

type Candidate = { kind: DailyKind; customerId: string; orderId?: string; outletId?: string };
type Env = { settings: GrowthSettingsView; today: string; now: Date; restaurant: string; base: string; coupons: Partial<Record<DailyKind, string>> };

const day = 86400_000;
const purposeOf = (k: DailyKind) => (k === "THANKYOU" ? "TRANSACTIONAL" : "MARKETING") as "TRANSACTIONAL" | "MARKETING";

async function envFor(db: PrismaClient | Tx, ctx: AccessContext, now: Date): Promise<Env> {
  const settings = await getGrowthSettings(db as PrismaClient, ctx.organizationId);
  const tz = await orgTimeZone(db as PrismaClient, ctx);
  // tenant-scope: the organization row of the caller's own organization
  const org = await db.organization.findUnique({ where: { id: ctx.organizationId }, select: { name: true } });
  const codes = await db.coupon.findMany({ where: { organizationId: ctx.organizationId, active: true, id: { in: [settings.birthdayCouponId, settings.anniversaryCouponId, settings.winbackCouponId].filter((x): x is string => Boolean(x)) } }, select: { id: true, code: true } });
  const code = (id: string | null) => codes.find((c) => c.id === id)?.code;
  return {
    settings, now, today: localDate(now, tz), restaurant: org?.name ?? "", base: (process.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, ""),
    coupons: { BIRTHDAY: code(settings.birthdayCouponId), ANNIVERSARY: code(settings.anniversaryCouponId), WINBACK: code(settings.winbackCouponId) },
  };
}

/** Who is due today, by kind (optionally one guest only). Phone and consent are checked when the item is built. */
async function candidates(db: PrismaClient | Tx, ctx: AccessContext, env: Env, only?: string): Promise<Candidate[]> {
  const org = ctx.organizationId;
  const out: Candidate[] = [];
  const idFilter = only ? { customerId: only } : {};

  // First visits in the last 24 hours.
  const recent = await db.order.findMany({ where: { organizationId: org, status: "PAID", customerId: { not: null }, paidAt: { gte: new Date(env.now.getTime() - day), lte: env.now }, ...idFilter }, orderBy: { paidAt: "desc" }, select: { id: true, customerId: true, outletId: true }, take: 500 });
  const recentIds = [...new Set(recent.map((o) => o.customerId as string))];
  if (recentIds.length) {
    const counts = await db.order.groupBy({ by: ["customerId"], where: { organizationId: org, status: "PAID", customerId: { in: recentIds } }, _count: { _all: true } });
    const first = new Set(counts.filter((c) => c._count._all === 1).map((c) => c.customerId as string));
    for (const o of recent) if (first.has(o.customerId as string)) out.push({ kind: "THANKYOU", customerId: o.customerId as string, orderId: o.id, outletId: o.outletId });
  }

  // Offers: guests who agreed to WhatsApp offers.
  const consented = (await db.customerConsent.findMany({ where: { organizationId: org, channel: "WHATSAPP", marketing: true, ...idFilter }, select: { customerId: true }, take: 5000 })).map((c) => c.customerId);
  for (let i = 0; i < consented.length; i += 500) {
    const slice = consented.slice(i, i + 500);
    const people = await db.customer.findMany({ where: { organizationId: org, id: { in: slice } }, select: { id: true, birthday: true, anniversary: true } });
    for (const p of people) {
      if (p.birthday && dateMatchesToday(p.birthday, env.today)) out.push({ kind: "BIRTHDAY", customerId: p.id });
      if (p.anniversary && dateMatchesToday(p.anniversary, env.today)) out.push({ kind: "ANNIVERSARY", customerId: p.id });
    }
    const last = await db.order.groupBy({ by: ["customerId"], where: { organizationId: org, status: "PAID", customerId: { in: slice } }, _max: { paidAt: true, createdAt: true } });
    const cutoff = env.now.getTime() - env.settings.winbackAfterDays * day;
    const lapsed = last
      .map((r) => ({ id: r.customerId as string, at: (r._max.paidAt ?? r._max.createdAt ?? env.now).getTime() }))
      .filter((r) => r.id && r.at < cutoff)
      .sort((a, b) => a.at - b.at);
    for (const r of lapsed) out.push({ kind: "WINBACK", customerId: r.id });
  }
  return out;
}

/** The idempotency key: the automatic sender's own key for the same message, so nobody gets it twice. */
async function keyFor(db: PrismaClient | Tx, ctx: AccessContext, c: Candidate, env: Env): Promise<{ key: string; feedbackToken: string | null; feedbackRequestId: string | null } | null> {
  if (c.kind === "THANKYOU") {
    const fr = await db.feedbackRequest.findFirst({ where: { organizationId: ctx.organizationId, orderId: c.orderId }, select: { id: true, token: true, status: true } });
    if (fr && fr.status !== "PENDING") {
      // Sent already: listed as done only when it went from WhatsApp (by hand or by the provider); otherwise not ours.
      const wa = fr.status === "SENT" ? await db.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: `fbreq:${fr.id}:WHATSAPP` } }, select: { status: true } }) : null;
      if (!wa || wa.status === "SKIPPED") return null;
    }
    return fr ?{ key: `fbreq:${fr.id}:WHATSAPP`, feedbackToken: fr.token, feedbackRequestId: fr.id } : { key: `thanks:${c.orderId}`, feedbackToken: null, feedbackRequestId: null };
  }
  if (c.kind === "WINBACK") return { key: `life:WINBACK:${c.customerId}:${Math.floor(env.now.getTime() / (env.settings.winbackCooldownDays * day))}`, feedbackToken: null, feedbackRequestId: null };
  return { key: `life:${c.kind}:${c.customerId}:${env.today.slice(0, 4)}`, feedbackToken: null, feedbackRequestId: null };
}

function bodyFor(c: Candidate, name: string, env: Env, feedbackToken: string | null): string {
  const v = { name, restaurant: env.restaurant, code: env.coupons[c.kind] ?? "" };
  if (c.kind === "THANKYOU") {
    const ask = feedbackToken && env.base ? ` How was it? Tell us in 20 seconds: ${env.base}/f/${feedbackToken}` : "";
    return renderBody("Hi {name}, thank you for visiting {restaurant} for the first time! We hope to see you again soon.", v) + ask;
  }
  const text = {
    BIRTHDAY: v.code ? "Happy birthday, {name}! Here is a treat from {restaurant}: use code {code} on your next visit." : "Happy birthday, {name}! Wishing you a wonderful day from all of us at {restaurant}.",
    ANNIVERSARY: v.code ? "Happy anniversary, {name}! Celebrate with us at {restaurant}: use code {code}." : "Happy anniversary, {name}! Warm wishes from all of us at {restaurant}.",
    WINBACK: v.code ? "Hi {name}, we have missed you at {restaurant}. Come back and use code {code}." : "Hi {name}, we have missed you at {restaurant}. Come by soon, we would love to see you!",
  }[c.kind];
  return renderBody(text, v) + marketingFooter(c.customerId, "WHATSAPP");
}

type Built = { item: DailyItem; key: string; body: string; phone: string | null; feedbackRequestId: string | null; done: boolean };

async function build(db: PrismaClient | Tx, ctx: AccessContext, c: Candidate, env: Env, rules: { quiet: { quiet: boolean; start: number; end: number; weeklyCap: number }; weekly: Map<string, number>; budget: number }): Promise<Built | null> {
  const cust = await db.customer.findFirst({ where: { id: c.customerId, organizationId: ctx.organizationId }, select: { id: true, name: true, phone: true } });
  const phone = normalizePhone(cust?.phone);
  if (!cust || !phone) return null;
  const k = await keyFor(db, ctx, c, env);
  if (!k) return null;
  const prior = await db.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: k.key } }, select: { status: true } });
  const done = Boolean(prior && prior.status !== "SKIPPED");
  const purpose = purposeOf(c.kind);
  if (c.kind !== "THANKYOU" && purpose === "MARKETING" && !env.base) return null; // no unsubscribe link possible
  let blocked: string | null = null;
  if (!(await mayMessage(db, ctx.organizationId, cust.id, "WHATSAPP", purpose))) blocked = purpose === "MARKETING" ? "No longer agrees to WhatsApp offers" : "Opted out of WhatsApp messages";
  else if (purpose === "MARKETING" && (rules.weekly.get(cust.id) ?? 0) >= rules.quiet.weeklyCap) blocked = "Weekly message limit reached for this guest";
  else if (rules.quiet.quiet) blocked = `Quiet hours (${rules.quiet.start}:00 to ${rules.quiet.end}:00)`;
  else if (rules.budget <= 0) blocked = `Today's limit of ${HAND_SEND_DAILY_LIMIT} WhatsApp messages is reached`;
  const body = bodyFor(c, cust.name, env, k.feedbackToken);
  return {
    item: { kind: c.kind, customerId: cust.id, name: cust.name, phone: maskPhone(phone), link: blocked || done ? null : whatsAppLink(phone, body), blocked },
    key: k.key, body, phone, feedbackRequestId: k.feedbackRequestId, done,
  };
}

/** Today's list. Read-only; needs growth.manage and customer.view (the links carry the guests' numbers). */
export async function dailyWhatsAppList(db: PrismaClient, ctx: AccessContext, now = new Date()): Promise<DailyList> {
  assertCan(ctx, "growth.manage");
  assertCan(ctx, "customer.view");
  const env = await envFor(db, ctx, now);
  const q = await quietNow(db, ctx, now);
  const used = await dailyUsed(db, ctx.organizationId, now);
  const all = await candidates(db, ctx, env);
  const perKind = new Map<DailyKind, number>();
  const picked = all.filter((c) => {
    const n = perKind.get(c.kind) ?? 0;
    perKind.set(c.kind, n + 1);
    return n < DAILY_PER_KIND;
  });
  const weekly = await weeklyCounts(db, ctx.organizationId, [...new Set(picked.map((c) => c.customerId))], now);
  const rules = { quiet: q, weekly, budget: HAND_SEND_DAILY_LIMIT - used };
  const items: DailyItem[] = [];
  const done: DailyList["done"] = [];
  for (const c of picked) {
    const b = await build(db, ctx, c, env, rules);
    if (!b) continue;
    if (b.done) { done.push({ kind: c.kind, customerId: c.customerId, name: b.item.name }); continue; }
    if (b.item.link) rules.budget--;
    items.push(b.item);
  }
  return { dailyLimit: HAND_SEND_DAILY_LIMIT, sentLast24h: used, quietHours: { now: q.quiet, start: q.start, end: q.end }, items, done };
}

const markSchema = z.object({ kind: z.enum(DAILY_KINDS), customerId: z.string().min(1).max(64) });

/** The owner opened one item's WhatsApp link: it counts as sent (re-checked first). */
export async function markDailySent(ctx: AccessContext, input: z.input<typeof markSchema>, db: Client = prisma, now = new Date()) {
  assertCan(ctx, "growth.manage");
  const m = markSchema.parse(input);
  return runInTx(db, async (tx) => {
    const env = await envFor(tx, ctx, now);
    const c = (await candidates(tx, ctx, env, m.customerId)).find((x) => x.kind === m.kind);
    if (!c) throw new NotFoundError("This guest is not on today's list");
    const q = await quietNow(tx, ctx, now);
    const weekly = await weeklyCounts(tx, ctx.organizationId, [c.customerId], now);
    const b = await build(tx, ctx, c, env, { quiet: q, weekly, budget: HAND_SEND_DAILY_LIMIT - (await dailyUsed(tx, ctx.organizationId, now)) });
    if (!b || !b.phone) throw new ValidationError("The guest has no mobile number");
    if (b.done) return { status: "SENT" as const, duplicate: true };
    if (b.item.blocked) throw new ValidationError(b.item.blocked);
    const purpose = purposeOf(c.kind);
    await recordHandDelivery(tx, ctx, {
      key: b.key, phone: b.phone, body: b.body, template: c.kind === "THANKYOU" ? (b.feedbackRequestId ? "FEEDBACK_REQUEST" : "THANK_YOU") : `LIFECYCLE_${c.kind}`,
      subject: c.kind === "THANKYOU" ? "Thank you for visiting" : c.kind === "WINBACK" ? "We miss you" : c.kind === "BIRTHDAY" ? "Happy birthday!" : "Happy anniversary!",
      purpose, sourceType: purpose === "MARKETING" ? "Marketing" : "Customer", sourceId: c.customerId, outletId: c.outletId ?? null, now,
    });
    if (b.feedbackRequestId) await tx.feedbackRequest.updateMany({ where: { id: b.feedbackRequestId, organizationId: ctx.organizationId, status: "PENDING" }, data: { status: "SENT", sentAt: now } });
    return { status: "SENT" as const, duplicate: false };
  });
}

/** "Did not send": the item comes back to the list and stops counting towards the limits. */
export async function undoDailySent(ctx: AccessContext, input: z.input<typeof markSchema>, db: Client = prisma, now = new Date()) {
  assertCan(ctx, "growth.manage");
  const m = markSchema.parse(input);
  return runInTx(db, async (tx) => {
    const env = await envFor(tx, ctx, now);
    const c = (await candidates(tx, ctx, env, m.customerId)).find((x) => x.kind === m.kind);
    if (!c) throw new NotFoundError("This guest is not on today's list");
    // The thank-you key depends on the feedback request, which is SENT after marking: look it up by order.
    const fr = c.kind === "THANKYOU" ? await tx.feedbackRequest.findFirst({ where: { organizationId: ctx.organizationId, orderId: c.orderId }, select: { id: true } }) : null;
    const k = c.kind === "THANKYOU" ? (fr ? `fbreq:${fr.id}:WHATSAPP` : `thanks:${c.orderId}`) : (await keyFor(tx, ctx, c, env))!.key;
    const d = await tx.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: k } } });
    if (!d || d.provider !== HAND_SEND_PROVIDER || d.status === "SKIPPED") throw new ConflictError("This message is not marked sent from your WhatsApp");
    await tx.integrationDelivery.updateMany({ where: { id: d.id, organizationId: ctx.organizationId }, data: { status: "SKIPPED", lastError: "Not sent (undone by staff)" } });
    if (fr) await tx.feedbackRequest.updateMany({ where: { id: fr.id, organizationId: ctx.organizationId, status: "SENT" }, data: { status: "PENDING", sentAt: null } });
    return { status: "QUEUED" as const };
  });
}
