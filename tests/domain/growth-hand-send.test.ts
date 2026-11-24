/**
 * WhatsApp campaigns sent from the owner's own WhatsApp (campaignHandSend.ts) and the "guest messaged us" join
 * (whatsappJoin.ts), against the real services and database.
 *
 *  H1 starting: WhatsApp drafts only, permissions, tenants, no provider needed, the scheduled sender leaves it alone
 *  H2 the list: wa.me links with the personalised message and unsubscribe link; masked numbers; withdrawn consent
 *  H3 marking sent: an outbox row (owner_whatsapp), idempotent, counted by the weekly cap
 *  H4 quiet hours and the daily limit
 *  H5 did not send, leave out, finish, cancel
 *  H6 the WhatsApp join: find-or-create by phone, consent source, validation, permission
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { prisma } from "@/server/db/client";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { setConsent } from "@/server/services/consent";
import { campaignDetail, cancelCampaign, createCampaign, runCampaigns } from "@/server/services/campaigns";
import { saveGrowthSettings } from "@/server/services/growthSettings";
import {
  HAND_SEND_DAILY_LIMIT, HAND_SEND_PROVIDER, finishHandSend, handSendList, markHandSent, skipHandSend, startHandSend, undoHandSent, whatsAppLink,
} from "@/server/services/campaignHandSend";
import { recordWhatsAppJoin, phoneVariants } from "@/server/services/whatsappJoin";
import { makeEnv, guest, deliveries, uniq, type Env } from "./growthSupport";

const NOON = new Date("2026-10-07T08:00:00Z"); // 13:30 in Kolkata
const NIGHT = new Date("2026-10-07T17:30:00Z"); // 23:00 in Kolkata

const waDraft = (e: Env, over: Record<string, unknown> = {}) =>
  createCampaign(e.manager, { name: `Hand ${uniq()}`, channel: "WHATSAPP", body: "Hi {name}, 20% off at {restaurant} this weekend!", audience: {}, ...over } as never);

beforeAll(() => { process.env.PUBLIC_BASE_URL = "https://restora.test"; });
afterEach(() => { process.env.PUBLIC_BASE_URL = "https://restora.test"; });
afterAll(async () => { await prisma.$disconnect(); });

describe("H1. starting", () => {
  it("H1 a WhatsApp draft becomes a hand-sent list of the consented guests; no provider is needed", async () => {
    const e = await makeEnv("Hs1");
    await guest(e, "Asha Rao", { marketing: ["WHATSAPP"] });
    await guest(e, "Ravi Kumar", { marketing: ["WHATSAPP"] });
    await guest(e, "Sms Only", { marketing: ["SMS"] });
    await guest(e, "No Consent");
    const sms = await createCampaign(e.manager, { name: "Sms", channel: "SMS", body: "Hello {name}", audience: {} } as never);
    await expect(startHandSend(e.manager, sms.id, prisma, NOON)).rejects.toBeInstanceOf(ValidationError);

    const c = await waDraft(e);
    await expect(startHandSend(e.cashier, c.id, prisma, NOON)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(startHandSend(e.foreign, c.id, prisma, NOON)).rejects.toBeInstanceOf(NotFoundError);
    delete process.env.PUBLIC_BASE_URL;
    await expect(startHandSend(e.manager, c.id, prisma, NOON)).rejects.toThrow(/PUBLIC_BASE_URL/);
    process.env.PUBLIC_BASE_URL = "https://restora.test";

    expect(await startHandSend(e.manager, c.id, prisma, NOON)).toMatchObject({ status: "HAND_SENDING", recipientCount: 2 });
    await expect(startHandSend(e.manager, c.id, prisma, NOON)).rejects.toBeInstanceOf(ConflictError);
    // The automatic sender never picks it up.
    expect(await runCampaigns(prisma, NOON, e.orgId)).toMatchObject({ campaigns: 0, sent: 0 });
    expect(await deliveries(e.orgId)).toHaveLength(0);
    const d = await campaignDetail(prisma, e.manager, c.id);
    expect(d.campaign).toMatchObject({ status: "HAND_SENDING", recipientCount: 2 });
    expect(d.recipients).toEqual({ QUEUED: 2 });
  }, 30000);

  it("H1 nobody to send to is refused", async () => {
    const e = await makeEnv("Hs2");
    await guest(e, "Nobody");
    const c = await waDraft(e);
    await expect(startHandSend(e.manager, c.id, prisma, NOON)).rejects.toThrow(/Nobody matches/);
  }, 20000);
});

describe("H2-H3. the list and marking sent", () => {
  it("H2 links carry the guest's number and the personalised message with the unsubscribe link; numbers are masked on screen", async () => {
    const e = await makeEnv("Hs3");
    const asha = await guest(e, "Asha Rao", { marketing: ["WHATSAPP"] });
    const ravi = await guest(e, "Ravi Kumar", { marketing: ["WHATSAPP"] });
    const c = await waDraft(e);
    await startHandSend(e.manager, c.id, prisma, NOON);
    await expect(handSendList(prisma, e.cashier, c.id, NOON)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(handSendList(prisma, e.foreign, c.id, NOON)).rejects.toBeInstanceOf(NotFoundError);

    const l = await handSendList(prisma, e.manager, c.id, NOON);
    expect(l).toMatchObject({ status: "HAND_SENDING", dailyLimit: HAND_SEND_DAILY_LIMIT, sentLast24h: 0, quietHours: { now: false }, counts: { QUEUED: 2 } });
    const row = l.waiting.find((r) => r.customerId === asha.id)!;
    expect(row.blocked).toBeNull();
    expect(row.phone).not.toContain(asha.phone!.slice(2, 8));
    expect(row.link!.startsWith(`https://wa.me/91${asha.phone}?text=`)).toBe(true);
    const text = decodeURIComponent(row.link!.split("text=")[1]);
    expect(text).toContain(`Hi Asha, 20% off at Hs3 `);
    expect(text).toMatch(/Unsubscribe: https:\/\/restora\.test\/u\//);

    // A guest who unsubscribed since the list was made gets no link and cannot be marked sent.
    await setConsent(e.manager, ravi.id, [{ channel: "WHATSAPP", marketing: false }]);
    const l2 = await handSendList(prisma, e.manager, c.id, NOON);
    const r2 = l2.waiting.find((r) => r.customerId === ravi.id)!;
    expect(r2).toMatchObject({ link: null, blocked: "No longer agrees to WhatsApp offers" });
    await expect(markHandSent(e.manager, c.id, r2.recipientId, prisma, NOON)).rejects.toThrow(/no longer agrees/);
  }, 30000);

  it("H3 marking sent records an owner_whatsapp outbox row once, and the weekly cap counts it", async () => {
    const e = await makeEnv("Hs4");
    const asha = await guest(e, "Asha Rao", { marketing: ["WHATSAPP"] });
    await saveGrowthSettings(e.owner, { marketingWeeklyCap: 1 });
    const c = await waDraft(e);
    await startHandSend(e.manager, c.id, prisma, NOON);
    const [row] = (await handSendList(prisma, e.manager, c.id, NOON)).waiting;
    await expect(markHandSent(e.cashier, c.id, row.recipientId, prisma, NOON)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(markHandSent(e.foreign, c.id, row.recipientId, prisma, NOON)).rejects.toBeInstanceOf(NotFoundError);
    expect(await markHandSent(e.manager, c.id, row.recipientId, prisma, NOON)).toEqual({ status: "SENT", duplicate: false });
    expect(await markHandSent(e.manager, c.id, row.recipientId, prisma, NOON)).toEqual({ status: "SENT", duplicate: true });

    const out = await deliveries(e.orgId);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ provider: HAND_SEND_PROVIDER, status: "SENT", sourceType: "Marketing", sourceId: asha.id, batchId: c.id, idempotencyKey: `camp:${c.id}:${asha.id}` });
    expect(out[0].target).not.toContain(asha.phone!.slice(2, 8));
    expect(JSON.parse(out[0].payload)).toMatchObject({ channel: "WHATSAPP", purpose: "MARKETING", sentBy: "hand" });
    expect(await prisma.auditLog.count({ where: { organizationId: e.orgId, action: "MESSAGE_SEND", entityId: out[0].id } })).toBe(1);
    expect((await campaignDetail(prisma, e.manager, c.id)).recipients).toEqual({ SENT: 1 });

    // A second campaign the same week: the guest has had their 1 message.
    const c2 = await waDraft(e);
    await startHandSend(e.manager, c2.id, prisma, NOON);
    const [row2] = (await handSendList(prisma, e.manager, c2.id, NOON)).waiting;
    expect(row2).toMatchObject({ link: null, blocked: "Weekly message limit reached for this guest" });
    await expect(markHandSent(e.manager, c2.id, row2.recipientId, prisma, NOON)).rejects.toThrow(/Weekly message limit/);
  }, 30000);
});

describe("H4. quiet hours and the daily limit", () => {
  it("H4 at night there are no links and nobody can be marked sent", async () => {
    const e = await makeEnv("Hs5");
    await guest(e, "Night Owl", { marketing: ["WHATSAPP"] });
    const c = await waDraft(e);
    await startHandSend(e.manager, c.id, prisma, NOON);
    const l = await handSendList(prisma, e.manager, c.id, NIGHT);
    expect(l.quietHours.now).toBe(true);
    expect(l.waiting[0]).toMatchObject({ link: null, blocked: "Quiet hours (21:00 to 9:00)" });
    await expect(markHandSent(e.manager, c.id, l.waiting[0].recipientId, prisma, NIGHT)).rejects.toThrow(/Quiet hours/);
  }, 20000);

  it(`H4 after ${HAND_SEND_DAILY_LIMIT} hand-sent messages in 24 hours the rest wait`, async () => {
    const e = await makeEnv("Hs6");
    await guest(e, "One More", { marketing: ["WHATSAPP"] });
    await prisma.integrationDelivery.createMany({
      data: Array.from({ length: HAND_SEND_DAILY_LIMIT }, (_, i) => ({ organizationId: e.orgId, kind: "MESSAGE", provider: HAND_SEND_PROVIDER, mode: "LIVE", status: "SENT", idempotencyKey: `seed:${i}`, payload: "{}", createdAt: new Date(NOON.getTime() - 3600_000) })),
    });
    const c = await waDraft(e);
    await startHandSend(e.manager, c.id, prisma, NOON);
    const l = await handSendList(prisma, e.manager, c.id, NOON);
    expect(l.sentLast24h).toBe(HAND_SEND_DAILY_LIMIT);
    expect(l.waiting[0]).toMatchObject({ link: null, blocked: `Today's limit of ${HAND_SEND_DAILY_LIMIT} WhatsApp messages is reached` });
    await expect(markHandSent(e.manager, c.id, l.waiting[0].recipientId, prisma, NOON)).rejects.toThrow(/Today's limit/);
    // A day later the limit has room again.
    const tomorrow = new Date(NOON.getTime() + 86400_000);
    expect((await handSendList(prisma, e.manager, c.id, tomorrow)).waiting[0].link).not.toBeNull();
  }, 20000);
});

describe("H5. did not send, leave out, finish, cancel", () => {
  it("H5 undo puts the guest back and the message stops counting; finish leaves the rest out", async () => {
    const e = await makeEnv("Hs7");
    for (const n of ["Asha Rao", "Ravi Kumar", "Meena Iyer"]) await guest(e, n, { marketing: ["WHATSAPP"] });
    const c = await waDraft(e);
    await startHandSend(e.manager, c.id, prisma, NOON);
    const [a, b] = (await handSendList(prisma, e.manager, c.id, NOON)).waiting;
    await markHandSent(e.manager, c.id, a.recipientId, prisma, NOON);
    await expect(undoHandSent(e.manager, c.id, b.recipientId)).rejects.toBeInstanceOf(ConflictError);
    expect(await undoHandSent(e.manager, c.id, a.recipientId)).toEqual({ status: "QUEUED" });
    expect((await deliveries(e.orgId))[0]).toMatchObject({ status: "SKIPPED" });
    expect((await handSendList(prisma, e.manager, c.id, NOON)).sentLast24h).toBe(0);
    // Marked again: the same outbox row is reused (one message per guest per campaign).
    await markHandSent(e.manager, c.id, a.recipientId, prisma, NOON);
    expect(await deliveries(e.orgId)).toHaveLength(1);
    expect((await deliveries(e.orgId))[0].status).toBe("SENT");

    expect(await skipHandSend(e.manager, c.id, b.recipientId)).toEqual({ status: "SKIPPED" });
    await expect(markHandSent(e.manager, c.id, b.recipientId, prisma, NOON)).rejects.toThrow(/skipped/);
    expect(await finishHandSend(e.manager, c.id, prisma, NOON)).toEqual({ status: "SENT", notSent: 1 });
    const d = await campaignDetail(prisma, e.manager, c.id);
    expect(d.campaign.status).toBe("SENT");
    expect(d.recipients).toEqual({ SENT: 1, SKIPPED: 2 });
    expect(d.skippedBecause.map((s) => s.reason).sort()).toEqual(["Not sent before the campaign was finished", "Skipped by staff"]);
    await expect(markHandSent(e.manager, c.id, a.recipientId, prisma, NOON)).rejects.toBeInstanceOf(ConflictError);
    expect((await handSendList(prisma, e.manager, c.id, NOON)).waiting).toEqual([]);
  }, 30000);

  it("H5 a hand-sent campaign can be cancelled", async () => {
    const e = await makeEnv("Hs8");
    await guest(e, "Asha Rao", { marketing: ["WHATSAPP"] });
    const c = await waDraft(e);
    await startHandSend(e.manager, c.id, prisma, NOON);
    expect((await cancelCampaign(e.manager, c.id)).status).toBe("CANCELLED");
    expect((await campaignDetail(prisma, e.manager, c.id)).recipients).toEqual({ SKIPPED: 1 });
  }, 20000);
});

describe("H6. the guest messaged us on WhatsApp", () => {
  it("H6 an existing guest is found however the number is typed; only WhatsApp offers change", async () => {
    const e = await makeEnv("Hs9");
    const asha = await guest(e, "Asha Rao");
    const r = await recordWhatsAppJoin(e.manager, { phone: `+91 ${asha.phone!.slice(0, 5)} ${asha.phone!.slice(5)}`, name: "Someone Else" });
    expect(r).toMatchObject({ customerId: asha.id, name: "Asha Rao", created: false, alreadyAgreed: false });
    const consents = await prisma.customerConsent.findMany({ where: { customerId: asha.id } });
    expect(consents).toHaveLength(1);
    expect(consents[0]).toMatchObject({ channel: "WHATSAPP", marketing: true, source: "GUEST_WHATSAPP" });
    expect((await recordWhatsAppJoin(e.manager, { phone: asha.phone! })).alreadyAgreed).toBe(true);
  }, 20000);

  it("H6 a new number becomes a new guest; bad numbers, missing permission and other tenants are refused", async () => {
    const e = await makeEnv("Hs10");
    const r = await recordWhatsAppJoin(e.manager, { phone: "+91 91234 56789" });
    expect(r).toMatchObject({ created: true, name: "WhatsApp guest" });
    expect(await prisma.customer.findUniqueOrThrow({ where: { id: r.customerId } })).toMatchObject({ organizationId: e.orgId, phone: "9123456789" });
    await expect(recordWhatsAppJoin(e.manager, { phone: "12345" })).rejects.toBeInstanceOf(ValidationError);
    await expect(recordWhatsAppJoin(e.kitchen, { phone: "+91 91234 56780" })).rejects.toBeInstanceOf(ForbiddenError);
    // Another restaurant with the same number gets its own guest.
    const f = await recordWhatsAppJoin(e.foreign, { phone: "9123456789" });
    expect(f.customerId).not.toBe(r.customerId);
    expect(phoneVariants("+919123456789").sort()).toEqual(["+919123456789", "9123456789", "919123456789"].sort());
    expect(whatsAppLink("+919123456789", "Hi & bye")).toBe("https://wa.me/919123456789?text=Hi%20%26%20bye");
  }, 20000);
});
