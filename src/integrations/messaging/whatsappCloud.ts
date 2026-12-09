/**
 * Meta WhatsApp Cloud API provider (roadmap G-35), next to Twilio: the restaurant's own WhatsApp Business number,
 * talked to directly through Meta's Graph API. Written from Meta's public API documentation; no third-party code is
 * reused (see the wacrm decision in the 2026-12-05 audit).
 *
 *  - Messages a business starts (bills, booking reminders, the morning summary) must use a template Meta has approved.
 *    The connection names one UTILITY template with a single body variable {{1}}; our text goes into it (new lines and
 *    long runs of spaces become " · " / one space, which Meta requires of template variables). Without a template the
 *    message is sent as plain text, which Meta only delivers inside the 24-hour window after the guest wrote to you.
 *  - Delivery receipts arrive as JSON webhooks signed X-Hub-Signature-256 = "sha256=" + hex HMAC-SHA256 of the raw body
 *    keyed with the app secret; the subscription handshake echoes hub.challenge when hub.verify_token matches.
 *  - Nothing here logs or returns the access token or app secret.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { IntegrationError, requestJson, type FetchLike } from "@/integrations/http";
import type { IntegrationMode } from "@/integrations/payment/types";
import type { MessageChannel, MessagingProvider, OutboundMessage, SendOutcome, StatusUpdate } from "@/integrations/messaging";

export const WHATSAPP_CLOUD = "whatsapp_cloud";
export const GRAPH_API = "https://graph.facebook.com/v21.0";
/** Meta's limit for one template variable is 1024 characters; the rest of the template needs room too. */
export const TEMPLATE_VARIABLE_MAX = 1000;

export type WhatsAppCloudCredentials = { phoneNumberId: string; accessToken: string; appSecret: string; verifyToken: string; templateName?: string; templateLanguage?: string };
export const whatsAppCloudCredentialsSchema = z.object({
  phoneNumberId: z.string().regex(/^\d{6,20}$/, "The phone number ID is the number Meta shows for your WhatsApp number (digits only)"),
  accessToken: z.string().min(20).max(1000),
  appSecret: z.string().regex(/^[a-f0-9]{16,128}$/i, "The app secret is the hexadecimal secret of your Meta app"),
  verifyToken: z.string().min(8).max(128),
  templateName: z.string().regex(/^[a-z0-9_]{1,512}$/, "Template names use lower-case letters, digits and _").optional(),
  templateLanguage: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/, "A language code such as en, en_US or hi").optional(),
}).strict();

/** Template variables may not hold new lines, tabs or more than four spaces in a row. */
export function templateVariable(text: string): string {
  const flat = text.replace(/\s*\n+\s*/g, " · ").replace(/\t/g, " ").replace(/ {2,}/g, " ").trim();
  return flat.length > TEMPLATE_VARIABLE_MAX ? `${flat.slice(0, TEMPLATE_VARIABLE_MAX - 1)}…` : flat;
}

const sendResponse = z.object({ messages: z.array(z.object({ id: z.string().min(1) })).min(1) }).passthrough();

export class WhatsAppCloudProvider implements MessagingProvider {
  readonly name = WHATSAPP_CLOUD;
  private readonly fetchImpl: FetchLike;
  constructor(private readonly creds: WhatsAppCloudCredentials, readonly mode: IntegrationMode, fetchImpl?: FetchLike) {
    this.fetchImpl = fetchImpl ?? ((url, init) => fetch(url, init));
  }

  /** The app secret that signs this number's webhooks (read by the webhook handler; never sent anywhere). */
  get appSecret(): string {
    return this.creds.appSecret;
  }
  get verifyToken(): string {
    return this.creds.verifyToken;
  }

  supports(channel: MessageChannel): boolean {
    return channel === "WHATSAPP";
  }

  /** Not retried inside the call: a request whose answer was lost may have been delivered; the outbox decides. */
  async send(msg: OutboundMessage): Promise<SendOutcome> {
    if (msg.channel !== "WHATSAPP") throw new IntegrationError("NOT_CONFIGURED", "The WhatsApp Cloud connection only sends WhatsApp messages", false);
    const to = msg.to.replace(/^\+/, "");
    if (!/^\d{8,15}$/.test(to)) throw new IntegrationError("REJECTED", "Not a WhatsApp number", false);
    const body = this.creds.templateName
      ? { messaging_product: "whatsapp", recipient_type: "individual", to, type: "template", template: { name: this.creds.templateName, language: { code: this.creds.templateLanguage ?? "en" }, components: [{ type: "body", parameters: [{ type: "text", text: templateVariable(msg.body) }] }] } }
      : { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body: msg.body.slice(0, 4096) } };
    const raw = await requestJson<unknown>(this.fetchImpl, `${GRAPH_API}/${encodeURIComponent(this.creds.phoneNumberId)}/messages`, {
      method: "POST", attempts: 1, timeoutMs: 10000,
      headers: { Authorization: `Bearer ${this.creds.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const r = sendResponse.safeParse(raw);
    if (!r.success) throw new IntegrationError("MALFORMED", "WhatsApp returned an unexpected response", false);
    return { providerRef: r.data.messages[0].id, status: "QUEUED" };
  }

  /** Meta posts JSON receipts to its own webhook (verifyWhatsAppWebhook / parseWhatsAppStatuses), not form callbacks. */
  verifyStatusCallback(): boolean {
    return false;
  }
  parseStatusCallback(): StatusUpdate | null {
    return null;
  }

  async healthCheck(): Promise<boolean> {
    try {
      await requestJson<unknown>(this.fetchImpl, `${GRAPH_API}/${encodeURIComponent(this.creds.phoneNumberId)}?fields=id`, { headers: { Authorization: `Bearer ${this.creds.accessToken}` }, attempts: 2 });
      return true;
    } catch {
      return false;
    }
  }
}

/** X-Hub-Signature-256: "sha256=" + hex HMAC-SHA256(appSecret, raw body), compared in constant time. */
export function verifyWhatsAppWebhook(appSecret: string, rawBody: string, header: string | undefined | null): boolean {
  if (!appSecret || !header || !header.startsWith("sha256=")) return false;
  const given = header.slice("sha256=".length);
  if (!/^[a-f0-9]{64}$/i.test(given)) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(given.toLowerCase(), "hex"));
}

const webhookPayload = z.object({
  object: z.string(),
  entry: z.array(z.object({
    changes: z.array(z.object({
      field: z.string(),
      value: z.object({
        statuses: z.array(z.object({ id: z.string().min(1), status: z.string(), errors: z.array(z.object({ code: z.number().optional(), title: z.string().optional() }).passthrough()).optional() }).passthrough()).optional(),
      }).passthrough(),
    }).passthrough()),
  }).passthrough()),
}).passthrough();

/** The delivery receipts in one webhook (sent / delivered / read / failed); other events (incoming messages) are not read. */
export function parseWhatsAppStatuses(payload: unknown): StatusUpdate[] {
  const p = webhookPayload.safeParse(payload);
  if (!p.success || p.data.object !== "whatsapp_business_account") return [];
  const out: StatusUpdate[] = [];
  for (const e of p.data.entry) {
    for (const c of e.changes) {
      if (c.field !== "messages") continue;
      for (const s of c.value.statuses ?? []) {
        const st = s.status.toLowerCase();
        if (st === "sent") out.push({ providerRef: s.id, status: "SENT" });
        else if (st === "delivered" || st === "read") out.push({ providerRef: s.id, status: "DELIVERED" });
        else if (st === "failed") {
          const err = s.errors?.[0];
          out.push({ providerRef: s.id, status: "FAILED", error: err ? `WhatsApp error ${err.code ?? ""}${err.title ? `: ${err.title}` : ""}`.trim().slice(0, 200) : "Not delivered" });
        }
      }
    }
  }
  return out;
}
