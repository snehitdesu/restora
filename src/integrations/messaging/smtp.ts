/**
 * E-mail over SMTP (Owner, 2026-11-19): the restaurant's own mailbox — Gmail / Google Workspace with an App
 * password, Outlook, Zoho Mail, or any mail server — so a café can send password resets, confirmations, campaigns
 * and the guest's bill without owning a domain or signing up for an e-mail API.
 *
 * Safety:
 *  - TLS always: port 465 is TLS from the first byte; 587 / 25 / 2525 must upgrade with STARTTLS (requireTLS), so the
 *    password never crosses the network in clear. Certificates are verified (TLS 1.2+).
 *  - The server address is resolved and checked BEFORE connecting, and the connection goes to that checked address
 *    (the certificate is still verified against the server name). On a shared (hosted) deployment private, loopback,
 *    link-local and other internal addresses are refused, so a tenant cannot use "send e-mail" to reach internal
 *    machines. The desktop edition (one restaurant, its own network) may use a LAN mail server.
 *  - Only mail ports: 465, 587, 25, 2525.
 *  - The password is the tenant's own, stored encrypted and decrypted only for the call; errors never carry it.
 */
import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";
import nodemailer from "nodemailer";
import { z } from "zod";
import { IntegrationError } from "@/integrations/http";
import type { IntegrationMode } from "@/integrations/payment/types";
import type { MessageChannel, MessagingProvider, OutboundMessage, SendOutcome, StatusUpdate } from "@/integrations/messaging";

export const SMTP_PORTS = [465, 587, 25, 2525] as const;

/** Well-known mailboxes: what the form fills in when the owner picks one (they can still edit it). */
export const SMTP_PRESETS = {
  gmail: { host: "smtp.gmail.com", port: 465, secure: true, label: "Gmail / Google Workspace" },
  outlook: { host: "smtp.office365.com", port: 587, secure: false, label: "Outlook / Microsoft 365" },
  zoho: { host: "smtp.zoho.in", port: 465, secure: true, label: "Zoho Mail (India)" },
} as const;

const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const FROM = /^(?:[^<>@\r\n]{1,100}\s)?<?[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+>?$/;

export const smtpCredentialsSchema = z
  .object({
    host: z.string().trim().toLowerCase().refine((h) => HOST.test(h) || net.isIP(h) !== 0, "A mail server name such as smtp.gmail.com"),
    // Stored credentials are text (integrations.ts upsertSchema): "465" / "true" are read as 465 / true.
    port: z.coerce.number().int().refine((p) => (SMTP_PORTS as readonly number[]).includes(p), "Mail ports are 465, 587, 25 or 2525"),
    /** true: TLS from the start (465). false: STARTTLS is required (587 / 25 / 2525). */
    secure: z.union([z.boolean(), z.enum(["true", "false"]).transform((v) => v === "true")]),
    user: z.string().trim().min(1).max(200),
    pass: z.string().min(1).max(200),
    from: z.string().trim().min(5).max(200).regex(FROM, "An address, or Name <address>"),
    replyTo: z.string().trim().email().max(200).optional(),
  })
  .strict()
  .refine((c) => (c.port === 465) === c.secure, { message: "Port 465 uses TLS from the start (secure); 587, 25 and 2525 use STARTTLS", path: ["secure"] });
export type SmtpCredentials = z.output<typeof smtpCredentialsSchema>;

/** Addresses a shared deployment must never connect to on a tenant's behalf. */
export function internalAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return internalAddress(v.slice(7));
  return v === "::" || v === "::1" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe8") || v.startsWith("fe9") || v.startsWith("fea") || v.startsWith("feb") || v.startsWith("ff");
}

export type Resolver = (host: string) => Promise<string[]>;
const systemResolver: Resolver = async (host) => (await dnsLookup(host, { all: true })).map((a) => a.address);

/**
 * The address to connect to: the server name resolved once and checked. Throws a non-retryable error for an address
 * a shared deployment may not reach; a name that does not resolve is retryable (DNS can be down for a moment).
 */
export async function resolveSmtpTarget(host: string, opts: { allowInternal: boolean; resolve?: Resolver }): Promise<string> {
  let addresses: string[];
  try {
    addresses = net.isIP(host) ? [host] : await (opts.resolve ?? systemResolver)(host);
  } catch {
    throw new IntegrationError("UNAVAILABLE", `The mail server name "${host}" could not be found`, true);
  }
  if (!addresses.length) throw new IntegrationError("UNAVAILABLE", `The mail server name "${host}" could not be found`, true);
  if (!opts.allowInternal && addresses.some(internalAddress)) {
    throw new IntegrationError("NOT_CONFIGURED", "This mail server is on a private or internal network address, which is not allowed here", false);
  }
  return addresses[0];
}

type MailInfo = { messageId?: string };
type Transport = { sendMail(mail: Record<string, unknown>): Promise<MailInfo>; verify(): Promise<unknown>; close?(): void };
export type TransportFactory = (options: Record<string, unknown>) => Transport;

/** nodemailer / socket errors → what the owner sees (never the password). */
export function smtpError(e: unknown): IntegrationError {
  if (e instanceof IntegrationError) return e;
  const err = e as { code?: string; responseCode?: number; message?: string };
  const code = err?.code ?? "";
  if (code === "EAUTH" || err?.responseCode === 535 || err?.responseCode === 534) {
    return new IntegrationError("REJECTED", "The mail server refused the user name or password. For Gmail, use an App password (Google Account > Security > App passwords), not your normal password.", false);
  }
  if (code === "EENVELOPE" || (err?.responseCode && err.responseCode >= 550 && err.responseCode < 560)) {
    return new IntegrationError("REJECTED", "The mail server refused the sender or the recipient address", false);
  }
  if (code === "ETLS" || /certificate|TLS|SSL/i.test(err?.message ?? "")) {
    return new IntegrationError("REJECTED", "A secure (TLS) connection to the mail server could not be made: check the server name and port", false);
  }
  if (code === "ETIMEDOUT" || code === "ECONNECTION" || code === "ESOCKET" || code === "ECONNREFUSED" || code === "EDNS") {
    return new IntegrationError("UNAVAILABLE", "Could not reach the mail server (internet down, or the server name / port is wrong)", true);
  }
  if (err?.responseCode && err.responseCode >= 400 && err.responseCode < 500) {
    return new IntegrationError("UNAVAILABLE", "The mail server is busy; it will be tried again", true);
  }
  return new IntegrationError("UNAVAILABLE", "The mail server did not accept the message", true);
}

/** A stable Message-ID for a delivery, so a retried send of the same message is recognisable as the same e-mail. */
const messageIdFor = (key: string, from: string) => {
  const domain = /@([A-Za-z0-9.-]+)>?\s*$/.exec(from)?.[1] ?? "restora.local";
  return `<${createHash("sha256").update(key).digest("hex").slice(0, 32)}@${domain}>`;
};

/**
 * Tests only: replace the network transport / DNS for providers built from stored connections (the services build
 * them, so a test cannot pass options). Refused in production so it can never redirect real mail.
 */
const testHooks: { transport?: TransportFactory; resolve?: Resolver } = {};
export function setSmtpTestHooks(hooks: { transport?: TransportFactory; resolve?: Resolver } | null): void {
  if (process.env.NODE_ENV === "production") throw new Error("SMTP test hooks are not available in production");
  testHooks.transport = hooks?.transport;
  testHooks.resolve = hooks?.resolve;
}

export class SmtpEmailProvider implements MessagingProvider {
  readonly name = "smtp";
  private readonly factory: TransportFactory;
  constructor(
    private readonly creds: SmtpCredentials,
    readonly mode: IntegrationMode,
    private readonly opts: { allowInternal: boolean; resolve?: Resolver; transport?: TransportFactory } = { allowInternal: false },
  ) {
    this.factory = opts.transport ?? testHooks.transport ?? ((o) => nodemailer.createTransport(o) as unknown as Transport);
  }

  supports(channel: MessageChannel): boolean {
    return channel === "EMAIL";
  }

  private async transport(): Promise<Transport> {
    const ip = await resolveSmtpTarget(this.creds.host, { allowInternal: this.opts.allowInternal, resolve: this.opts.resolve ?? testHooks.resolve });
    return this.factory({
      host: ip,
      port: this.creds.port,
      secure: this.creds.secure,
      requireTLS: !this.creds.secure,
      auth: { user: this.creds.user, pass: this.creds.pass },
      // Connect to the checked address, verify the certificate against the real server name.
      tls: { servername: net.isIP(this.creds.host) ? undefined : this.creds.host, minVersion: "TLSv1.2", rejectUnauthorized: true },
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  }

  /** Not retried inside the call: the outbox decides (a message whose answer was lost may have been sent). */
  async send(msg: OutboundMessage, opts: { idempotencyKey?: string } = {}): Promise<SendOutcome> {
    if (msg.channel !== "EMAIL") throw new IntegrationError("NOT_CONFIGURED", "This provider only sends e-mail", false);
    let t: Transport | null = null;
    try {
      t = await this.transport();
      const info = await t.sendMail({
        from: this.creds.from,
        to: msg.to,
        subject: msg.subject ?? "A message from the restaurant",
        text: msg.body,
        ...(msg.html ? { html: msg.html } : {}),
        ...(this.creds.replyTo ? { replyTo: this.creds.replyTo } : {}),
        ...(opts.idempotencyKey ? { messageId: messageIdFor(opts.idempotencyKey, this.creds.from) } : {}),
      });
      return { providerRef: (info.messageId ?? `smtp_${Date.now().toString(36)}`).slice(0, 190), status: "SENT" };
    } catch (e) {
      throw smtpError(e);
    } finally {
      t?.close?.();
    }
  }

  verifyStatusCallback(): boolean {
    return false; // SMTP has no delivery callbacks: SENT means the mail server accepted the message
  }
  parseStatusCallback(): StatusUpdate | null {
    return null;
  }

  /** Logs in to the mail server (no e-mail is sent). Throws the reason when it fails, so "Test" can say why. */
  async healthCheck(): Promise<boolean> {
    let t: Transport | null = null;
    try {
      t = await this.transport();
      await t.verify();
      return true;
    } catch (e) {
      throw smtpError(e);
    } finally {
      t?.close?.();
    }
  }
}
