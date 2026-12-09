/**
 * The WhatsApp ideas of 2026-11-24 against the real services and database:
 *
 *  W1 today's WhatsApp list: first-visit thank-you (with the feedback link, marking it sent), birthday with the
 *     settings' coupon, win-back; consent, quiet hours, permissions; marking sent and "did not send"
 *  W2 campaign results: guests who came back within 14 days of their message, their bills, coupon uses
 *  W3 {referral}: refused while referrals are off; each guest's own code in their message
 *  W4 the bill on WhatsApp: the guest's number or a typed one; opted-out guests; tenants
 *  W5 a guest created at the counter with date of birth, anniversary and offers consent
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { prisma } from "@/server/db/client";
import { ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { setConsent } from "@/server/services/consent";
import { createCoupon } from "@/server/services/coupons";
import { campaignDetail, campaignResults, createCampaign } from "@/server/services/campaigns";
import { saveGrowthSettings } from "@/server/services/growthSettings";
import { handSendList, markHandSent, startHandSend } from "@/server/services/campaignHandSend";
import { dailyWhatsAppList, markDailySent, undoDailySent } from "@/server/services/whatsappDaily";
import { billWhatsAppLink } from "@/server/services/billWhatsApp";
import { createCustomer } from "@/server/services/crm";
import { localDate } from "@/domain/time";
import { makeEnv, guest, paidOrder, phone, uniq, type Env } from "./growthSupport";

const NIGHT = new Date("2026-10-07T17:30:00Z"); // 23:00 in Kolkata
const text = (link: string) => decodeURIComponent(link.split("text=")[1]);
/** No quiet hours: these tests run at whatever time it is. */
const anyHour = (e: Env, more: Record<string, unknown> = {}) => saveGrowthSettings(e.owner, { quietHoursStart: 0, quietHoursEnd: 0, ...more } as never);

beforeAll(() => { process.env.PUBLIC_BASE_URL = "https://restora.test"; });
afterEach(() => { process.env.PUBLIC_BASE_URL = "https://restora.test"; });
afterAll(async () => { await prisma.$disconnect(); });

describe("W1. today's WhatsApp list", () => {
  it("W1 a first visit gets a thank-you with the feedback link; marking it sent closes the feedback request; a returning guest is not thanked", async () => {
    const e = await makeEnv("Wd1");
    await anyHour(e, { feedbackEnabled: true });
    const first = await guest(e, "Asha Rao");
    const regular = await guest(e, "Ravi Kumar");
    await paidOrder(e, e.outletA, regular.id, 200);
    await prisma.order.updateMany({ where: { customerId: regular.id }, data: { paidAt: new Date(Date.now() - 10 * 86400_000) } });
    await paidOrder(e, e.outletA, regular.id, 300);
    await paidOrder(e, e.outletA, first.id, 250);

    await expect(dailyWhatsAppList(prisma, e.cashier)).rejects.toBeInstanceOf(ForbiddenError);
    const l = await dailyWhatsAppList(prisma, e.manager);
    const thanks = l.items.filter((i) => i.kind === "THANKYOU");
    expect(thanks.map((i) => i.customerId)).toEqual([first.id]);
    const msg = text(thanks[0].link!);
    expect(msg).toContain("Hi Asha, thank you for visiting Wd1");
    const req = await prisma.feedbackRequest.findFirstOrThrow({ where: { organizationId: e.orgId, customerId: first.id } });
    expect(msg).toContain(`https://restora.test/f/${req.token}`);
    expect(msg).not.toContain("Unsubscribe"); // about their own visit, not an offer

    expect(await markDailySent(e.manager, { kind: "THANKYOU", customerId: first.id })).toEqual({ status: "SENT", duplicate: false });
    expect((await prisma.feedbackRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("SENT");
    const after = await dailyWhatsAppList(prisma, e.manager);
    expect(after.items.filter((i) => i.kind === "THANKYOU")).toEqual([]);
    expect(after.done).toContainEqual({ kind: "THANKYOU", customerId: first.id, name: "Asha Rao" });
    expect(after.sentLast24h).toBe(1);

    await undoDailySent(e.manager, { kind: "THANKYOU", customerId: first.id });
    expect((await prisma.feedbackRequest.findUniqueOrThrow({ where: { id: req.id } })).status).toBe("PENDING");
    expect((await dailyWhatsAppList(prisma, e.manager)).items.filter((i) => i.kind === "THANKYOU")).toHaveLength(1);
    await expect(markDailySent(e.manager, { kind: "THANKYOU", customerId: regular.id })).rejects.toBeInstanceOf(NotFoundError);
    await expect(markDailySent(e.foreign, { kind: "THANKYOU", customerId: first.id })).rejects.toBeInstanceOf(NotFoundError);
  }, 60000);

  it("W1 birthdays today (with the settings' coupon) and lapsed guests; only those who agreed to WhatsApp offers; quiet hours", async () => {
    const e = await makeEnv("Wd2");
    const coupon = await createCoupon(e.owner, { code: `BDAY${uniq()}`.toUpperCase(), name: "Birthday", kind: "PERCENT", value: 15 } as never);
    await anyHour(e, { birthdayCouponId: coupon.id });
    const today = localDate(new Date(), "Asia/Kolkata");
    const bday = await guest(e, "Meena Iyer", { marketing: ["WHATSAPP"], birthday: `1992-${today.slice(5)}` });
    await guest(e, "No Consent", { birthday: `1990-${today.slice(5)}` });
    const lapsed = await guest(e, "Long Gone", { marketing: ["WHATSAPP"] });
    await paidOrder(e, e.outletA, lapsed.id, 100);
    await prisma.order.updateMany({ where: { customerId: lapsed.id }, data: { paidAt: new Date(Date.now() - 60 * 86400_000), createdAt: new Date(Date.now() - 60 * 86400_000) } });

    const l = await dailyWhatsAppList(prisma, e.manager);
    const b = l.items.find((i) => i.kind === "BIRTHDAY")!;
    expect(b.customerId).toBe(bday.id);
    expect(l.items.filter((i) => i.kind === "BIRTHDAY")).toHaveLength(1);
    expect(text(b.link!)).toContain(`Happy birthday, Meena! Here is a treat from Wd2`);
    expect(text(b.link!)).toContain(`use code ${coupon.code}`);
    expect(text(b.link!)).toMatch(/Unsubscribe: https:\/\/restora\.test\/u\//);
    const w = l.items.find((i) => i.kind === "WINBACK")!;
    expect(w.customerId).toBe(lapsed.id);
    expect(text(w.link!)).toContain("we have missed you at Wd2");

    await markDailySent(e.manager, { kind: "BIRTHDAY", customerId: bday.id });
    const d = await prisma.integrationDelivery.findFirstOrThrow({ where: { organizationId: e.orgId, sourceId: bday.id } });
    expect(d).toMatchObject({ provider: "owner_whatsapp", status: "SENT", sourceType: "Marketing", idempotencyKey: `life:BIRTHDAY:${bday.id}:${today.slice(0, 4)}` });
    expect(await markDailySent(e.manager, { kind: "BIRTHDAY", customerId: bday.id })).toEqual({ status: "SENT", duplicate: true });

    // A guest who withdraws stays off; at night nothing can be sent.
    await setConsent(e.manager, lapsed.id, [{ channel: "WHATSAPP", marketing: false }]);
    expect((await dailyWhatsAppList(prisma, e.manager)).items.find((i) => i.kind === "WINBACK")).toBeUndefined();
    await saveGrowthSettings(e.owner, { quietHoursStart: 21, quietHoursEnd: 9 } as never);
    const night = await dailyWhatsAppList(prisma, e.manager, NIGHT);
    expect(night.quietHours.now).toBe(true);
    for (const i of night.items) expect(i.link).toBeNull();
  }, 60000);
});

describe("W2. campaign results", () => {
  it("W2 counts guests who paid within 14 days of their own message, their bills and coupon uses", async () => {
    const e = await makeEnv("Wd3");
    await anyHour(e);
    const coupon = await createCoupon(e.owner, { code: `CAMP${uniq()}`.toUpperCase(), name: "Camp", kind: "FIXED", value: 20 } as never);
    const back = await guest(e, "Came Back", { marketing: ["WHATSAPP"] });
    await guest(e, "Stayed Home", { marketing: ["WHATSAPP"] });
    const c = await createCampaign(e.manager, { name: "Results", channel: "WHATSAPP", body: "Hi {name}, use {code}", couponId: coupon.id, audience: {} } as never);
    await startHandSend(e.manager, c.id);
    for (const r of (await handSendList(prisma, e.manager, c.id)).waiting) await markHandSent(e.manager, c.id, r.recipientId);
    // A paid visit after the message counts.
    await paidOrder(e, e.outletA, back.id, 500, { couponCode: coupon.code });
    const r = await campaignResults(prisma, e.orgId, { id: c.id, couponId: coupon.id });
    expect(r).toMatchObject({ windowDays: 14, messaged: 2, cameBack: 1, revenue: 480, couponUses: 1, couponDiscount: 20, measuring: true });
    expect((await campaignDetail(prisma, e.manager, c.id)).results).toMatchObject({ cameBack: 1 });
    // Fifteen days on, a new visit is outside the window.
    const later = new Date(Date.now() + 15 * 86400_000);
    expect((await campaignResults(prisma, e.orgId, { id: c.id, couponId: coupon.id }, later)).measuring).toBe(false);
  }, 60000);
});

describe("W3. {referral}", () => {
  it("W3 refused while referrals are off; each guest gets their own code", async () => {
    const e = await makeEnv("Wd4");
    await anyHour(e);
    const a = await guest(e, "Asha Rao", { marketing: ["WHATSAPP"] });
    await expect(createCampaign(e.manager, { name: "Ref", channel: "WHATSAPP", body: "Share {referral} with a friend", audience: {} } as never)).rejects.toThrow(/referrals are turned off/);
    await saveGrowthSettings(e.owner, { referralEnabled: true } as never);
    const c = await createCampaign(e.manager, { name: "Ref", channel: "WHATSAPP", body: "Share {referral} with a friend", audience: {} } as never);
    await startHandSend(e.manager, c.id);
    const code = (await prisma.referralCode.findFirstOrThrow({ where: { organizationId: e.orgId, customerId: a.id } })).code;
    const [row] = (await handSendList(prisma, e.manager, c.id)).waiting;
    expect(text(row.link!)).toContain(`Share ${code} with a friend`);
    await markHandSent(e.manager, c.id, row.recipientId);
    expect(JSON.parse((await prisma.integrationDelivery.findFirstOrThrow({ where: { organizationId: e.orgId, batchId: c.id } })).payload).body).toContain(code);
  }, 60000);
});

describe("W4. the bill on WhatsApp", () => {
  it("W4 to the guest's number with the printed bill; a typed number; opted-out guests and other tenants refused", async () => {
    const e = await makeEnv("Wd5");
    const a = await guest(e, "Asha Rao");
    const { orderId } = await paidOrder(e, e.outletA, a.id, 350);
    const r = await billWhatsAppLink(prisma, e.owner, orderId, {});
    expect(r.link.startsWith(`https://wa.me/91${a.phone}?text=`)).toBe(true);
    expect(r.target).not.toContain(a.phone!.slice(2, 8));
    const msg = text(r.link);
    expect(msg).toMatch(/^Thank you for visiting Wd5 [^\n]*! Your bill:\n```\n/);
    expect(msg).toContain("Meal");
    expect(msg).toContain("350.00");
    expect(msg).not.toContain("[QR code]");

    const typed = await billWhatsAppLink(prisma, e.owner, orderId, { to: "+91 91234 00000" });
    expect(typed.link.startsWith("https://wa.me/919123400000?")).toBe(true);
    await expect(billWhatsAppLink(prisma, e.owner, orderId, { to: "123" })).rejects.toBeInstanceOf(ValidationError);
    await setConsent(e.manager, a.id, [{ channel: "WHATSAPP", transactional: false }]);
    await expect(billWhatsAppLink(prisma, e.owner, orderId, {})).rejects.toThrow(/opted out/);
    await expect(billWhatsAppLink(prisma, e.foreign, orderId, {})).rejects.toBeInstanceOf(NotFoundError);
  }, 60000);
});

describe("W5. a guest created at the counter", () => {
  it("W5 date of birth, anniversary and the offers they agreed to are saved together; future dates are refused", async () => {
    const e = await makeEnv("Wd6");
    const c = await createCustomer(e.cashier, { name: "Asha Rao", phone: phone(), birthday: "1995-03-14", anniversary: "2020-12-01", consent: { WHATSAPP: true, SMS: false } } as never);
    expect(c).toMatchObject({ birthday: new Date("1995-03-14"), anniversary: new Date("2020-12-01") });
    const rows = await prisma.customerConsent.findMany({ where: { customerId: c.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ channel: "WHATSAPP", marketing: true, source: "STAFF" });
    await expect(createCustomer(e.cashier, { name: "Future", phone: phone(), birthday: "2999-01-01" } as never)).rejects.toThrow(/future/);
    await expect(createCustomer(e.cashier, { name: "Odd", phone: phone(), consent: { TELEGRAM: true } } as never)).rejects.toThrow();
    const plain = await createCustomer(e.cashier, { name: "No Consent", phone: phone() } as never);
    expect(await prisma.customerConsent.count({ where: { customerId: plain.id } })).toBe(0);
  }, 30000);
});
