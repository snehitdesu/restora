/**
 * Roadmap G-35: the Meta WhatsApp Cloud API provider.
 *
 *  W1 credentials: digits-only phone number id, hexadecimal app secret, template name rules; nothing else accepted.
 *  W2 sending: the documented Graph request (Bearer token, the template with our text as its one variable, flattened as
 *     Meta requires; plain text when no template is named), the message id back; refusals and odd answers mapped.
 *  W3 receipts: X-Hub-Signature-256 checked in constant time; sent / delivered / read / failed mapped; other events left.
 *  W4 the webhook: a receipt moves its delivery forward only with THAT restaurant's signature; a forged or another
 *     restaurant's signature is refused and nothing changes; the subscription handshake echoes the challenge only for a
 *     connected restaurant's verify token.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { createHmac, randomBytes } from "node:crypto";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { IntegrationError } from "@/integrations/http";
import { WhatsAppCloudProvider, parseWhatsAppStatuses, templateVariable, verifyWhatsAppWebhook, whatsAppCloudCredentialsSchema, type WhatsAppCloudCredentials } from "@/integrations/messaging/whatsappCloud";
import { upsertIntegration } from "@/server/services/integrations";
import { handleWhatsAppWebhook, verifyWhatsAppSubscription } from "@/server/services/messaging";
import * as Webhooks from "@/app/api/webhooks/[kind]/[provider]/route";
import { makeEnv, uniq, type Env } from "../domain/growthSupport";

const secret = () => randomBytes(16).toString("hex");
const creds = (over: Partial<WhatsAppCloudCredentials> = {}): WhatsAppCloudCredentials => ({ phoneNumberId: "109876543210", accessToken: "EAAG-test-access-token-0000000000", appSecret: secret(), verifyToken: `verify-${uniq()}`, ...over });
const sign = (appSecret: string, body: string) => `sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}`;
const receipt = (id: string, status: string, errors?: unknown[]) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "waba", changes: [{ field: "messages", value: { messaging_product: "whatsapp", statuses: [{ id, status, timestamp: "1700000000", recipient_id: "919876543210", ...(errors ? { errors } : {}) }] } }] }] });

let requests: Array<{ url: string; init: RequestInit }> = [];
function stubFetch(answer: () => Response) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    requests.push({ url: String(url), init });
    return answer();
  }));
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
afterEach(() => { vi.unstubAllGlobals(); requests = []; });
afterAll(async () => { await prisma.$disconnect(); });

describe("W1. credentials", () => {
  it("accepts a Meta number's settings and refuses anything else", () => {
    expect(whatsAppCloudCredentialsSchema.safeParse(creds({ templateName: "restora_update", templateLanguage: "en_US" })).success).toBe(true);
    for (const bad of [{ phoneNumberId: "+91 98765" }, { appSecret: "not-hex-secret!" }, { accessToken: "short" }, { verifyToken: "x" }, { templateName: "Has Spaces" }, { templateLanguage: "english" }]) {
      expect(whatsAppCloudCredentialsSchema.safeParse(creds(bad as never)).success, JSON.stringify(bad)).toBe(false);
    }
    expect(whatsAppCloudCredentialsSchema.safeParse({ ...creds(), extra: "x" }).success).toBe(false);
  });
});

describe("W2. sending", () => {
  it("sends the approved template with our text as its one variable, flattened as Meta requires", async () => {
    stubFetch(() => json({ messaging_product: "whatsapp", contacts: [{ input: "919876543210", wa_id: "919876543210" }], messages: [{ id: "wamid.ABC123" }] }));
    const p = new WhatsAppCloudProvider(creds({ templateName: "restora_update", templateLanguage: "en" }), "SANDBOX");
    const out = await p.send({ channel: "WHATSAPP", to: "+919876543210", body: "Coders Cafe summary\nAndheri: 12 orders\t  done" });
    expect(out).toEqual({ providerRef: "wamid.ABC123", status: "QUEUED" });
    expect(requests[0].url).toBe("https://graph.facebook.com/v21.0/109876543210/messages");
    expect((requests[0].init.headers as Record<string, string>).Authorization).toBe("Bearer EAAG-test-access-token-0000000000");
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      messaging_product: "whatsapp", recipient_type: "individual", to: "919876543210", type: "template",
      template: { name: "restora_update", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Coders Cafe summary · Andheri: 12 orders done" }] }] },
    });
  });

  it("sends plain text when no template is named; refuses other channels and bad numbers; maps odd answers", async () => {
    stubFetch(() => json({ messages: [{ id: "wamid.T1" }] }));
    const p = new WhatsAppCloudProvider(creds(), "SANDBOX");
    await p.send({ channel: "WHATSAPP", to: "+919876543210", body: "Hello" });
    expect(JSON.parse(String(requests[0].init.body))).toMatchObject({ type: "text", text: { preview_url: false, body: "Hello" } });
    await expect(p.send({ channel: "SMS", to: "+919876543210", body: "x" })).rejects.toBeInstanceOf(IntegrationError);
    await expect(p.send({ channel: "WHATSAPP", to: "12ab", body: "x" })).rejects.toThrow(/Not a WhatsApp number/);
    stubFetch(() => json({ unexpected: true }));
    await expect(p.send({ channel: "WHATSAPP", to: "+919876543210", body: "x" })).rejects.toThrow(/unexpected response/);
    expect(p.supports("WHATSAPP")).toBe(true);
    expect(p.supports("SMS")).toBe(false);
    expect(templateVariable("a".repeat(1200))).toHaveLength(1000);
  });
});

describe("W3. receipts", () => {
  it("checks the signature in constant time and maps the statuses", () => {
    const s = secret();
    const body = receipt("wamid.X", "delivered");
    expect(verifyWhatsAppWebhook(s, body, sign(s, body))).toBe(true);
    expect(verifyWhatsAppWebhook(s, body + " ", sign(s, body))).toBe(false);
    expect(verifyWhatsAppWebhook(secret(), body, sign(s, body))).toBe(false);
    expect(verifyWhatsAppWebhook(s, body, sign(s, body).replace("sha256=", "sha1="))).toBe(false);
    expect(verifyWhatsAppWebhook(s, body, "sha256=abc")).toBe(false);
    expect(verifyWhatsAppWebhook(s, body, undefined)).toBe(false);
    expect(parseWhatsAppStatuses(JSON.parse(receipt("w1", "sent")))).toEqual([{ providerRef: "w1", status: "SENT" }]);
    expect(parseWhatsAppStatuses(JSON.parse(receipt("w2", "read")))).toEqual([{ providerRef: "w2", status: "DELIVERED" }]);
    expect(parseWhatsAppStatuses(JSON.parse(receipt("w3", "failed", [{ code: 131026, title: "Message undeliverable" }])))).toEqual([{ providerRef: "w3", status: "FAILED", error: "WhatsApp error 131026: Message undeliverable" }]);
    expect(parseWhatsAppStatuses({ object: "page", entry: [] })).toEqual([]);
    expect(parseWhatsAppStatuses({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { messages: [{ from: "91", text: { body: "hi" } }] } }] }] })).toEqual([]);
  });
});

describe("W4. the webhook", () => {
  let a: Env, b: Env;
  const credsA = creds();
  const credsB = creds();
  beforeAll(async () => {
    a = await makeEnv("WaA");
    b = await makeEnv("WaB");
    await upsertIntegration(a.owner, { kind: "MESSAGING", provider: "whatsapp_cloud", mode: "SANDBOX", credentials: credsA, config: { channel: "WHATSAPP", templates: {} } });
    await upsertIntegration(b.owner, { kind: "MESSAGING", provider: "whatsapp_cloud", mode: "SANDBOX", credentials: credsB, config: { channel: "WHATSAPP", templates: {} } });
  });
  const delivery = (env: Env, ref: string, status = "SENT") => prisma.integrationDelivery.create({ data: { organizationId: env.orgId, kind: "MESSAGE", provider: "whatsapp_cloud", mode: "SANDBOX", idempotencyKey: `wa-${uniq()}`, payload: JSON.stringify({ channel: "WHATSAPP", body: "x" }), status, providerRef: ref } });
  const statusOf = (id: string) => prisma.integrationDelivery.findUniqueOrThrow({ where: { id } }).then((d) => d.status);

  it("a signed receipt moves its delivery forward; repeats change nothing", async () => {
    const d = await delivery(a, `wamid.${uniq()}`);
    const body = receipt(d.providerRef!, "delivered");
    expect(await handleWhatsAppWebhook(prisma, body, sign(credsA.appSecret, body))).toEqual({ httpStatus: 200, status: "PROCESSED" });
    expect(await statusOf(d.id)).toBe("DELIVERED");
    expect((await handleWhatsAppWebhook(prisma, body, sign(credsA.appSecret, body))).status).toBe("DUPLICATE");
  });

  it("a forged signature, or another restaurant's, is refused and nothing changes", async () => {
    const d = await delivery(a, `wamid.${uniq()}`);
    const body = receipt(d.providerRef!, "failed");
    expect(await handleWhatsAppWebhook(prisma, body, sign(credsB.appSecret, body))).toEqual({ httpStatus: 401, status: "INVALID_SIGNATURE" });
    expect(await handleWhatsAppWebhook(prisma, body, "sha256=" + "0".repeat(64))).toEqual({ httpStatus: 401, status: "INVALID_SIGNATURE" });
    expect(await statusOf(d.id)).toBe("SENT");
    expect((await handleWhatsAppWebhook(prisma, "{not json", "x")).httpStatus).toBe(400);
    expect((await handleWhatsAppWebhook(prisma, receipt("wamid.unknown", "delivered"), "x")).status).toBe("UNKNOWN_MESSAGE");
  });

  it("the subscription handshake echoes the challenge only for a connected restaurant's verify token", async () => {
    expect(await verifyWhatsAppSubscription(prisma, { mode: "subscribe", token: credsB.verifyToken, challenge: "1158201444" })).toBe("1158201444");
    expect(await verifyWhatsAppSubscription(prisma, { mode: "subscribe", token: "wrong-token-value", challenge: "1158201444" })).toBeNull();
    expect(await verifyWhatsAppSubscription(prisma, { mode: "unsubscribe", token: credsB.verifyToken, challenge: "1158201444" })).toBeNull();
    expect(await verifyWhatsAppSubscription(prisma, { mode: "subscribe", token: credsB.verifyToken, challenge: "<script>" })).toBeNull();
    const get = (q: string) => (Webhooks as unknown as { GET: (r: NextRequest, c: unknown) => Promise<Response> }).GET(new NextRequest(new URL(`http://localhost/api/webhooks/messaging/whatsapp_cloud?${q}`), { headers: { host: "localhost", "x-forwarded-for": "203.0.113.77" } }), { params: Promise.resolve({ kind: "messaging", provider: "whatsapp_cloud" }) });
    const ok = await get(`hub.mode=subscribe&hub.verify_token=${encodeURIComponent(credsA.verifyToken)}&hub.challenge=42`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("42");
    expect((await get("hub.mode=subscribe&hub.verify_token=nope-nope-nope&hub.challenge=42")).status).toBe(403);
  });
});
