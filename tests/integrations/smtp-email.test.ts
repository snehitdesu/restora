/**
 * E-mail over SMTP (Gmail / any mailbox): safety of the connection, the message nodemailer really builds, and the
 * reasons an owner sees. No network: the transport is nodemailer's own stream transport (the real MIME message,
 * not sent anywhere) and DNS is a stub.
 */
import { describe, expect, it } from "vitest";
import nodemailer from "nodemailer";
import { internalAddress, resolveSmtpTarget, smtpCredentialsSchema, smtpError, SmtpEmailProvider, type SmtpCredentials } from "@/integrations/messaging";
import { IntegrationError } from "@/integrations/http";

const gmail: SmtpCredentials = { host: "smtp.gmail.com", port: 465, secure: true, user: "coderscafe@gmail.com", pass: "abcd efgh ijkl mnop", from: "Coders Cafe <coderscafe@gmail.com>" };
const publicDns = async () => ["142.250.4.108"];

/** Records the options the provider asks for and builds the real message with nodemailer (nothing is sent). */
function capture() {
  const seen: { options?: Record<string, unknown>; raw?: string; verified: number } = { verified: 0 };
  const factory = (options: Record<string, unknown>) => {
    seen.options = options;
    const stream = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
    return {
      async sendMail(mail: Record<string, unknown>) {
        const info = (await stream.sendMail(mail)) as unknown as { messageId: string; message: Buffer };
        seen.raw = info.message.toString("utf8");
        return { messageId: info.messageId };
      },
      async verify() {
        seen.verified++;
        return true;
      },
      close() {},
    };
  };
  return { seen, factory };
}

describe("credentials", () => {
  it("accept a Gmail App password setup and the standard STARTTLS ports; refuse anything else", () => {
    expect(smtpCredentialsSchema.safeParse(gmail).success).toBe(true);
    expect(smtpCredentialsSchema.safeParse({ ...gmail, port: 587, secure: false }).success).toBe(true);
    expect(smtpCredentialsSchema.safeParse({ ...gmail, port: 587, secure: true }).success).toBe(false); // 587 is STARTTLS
    expect(smtpCredentialsSchema.safeParse({ ...gmail, port: 465, secure: false }).success).toBe(false); // 465 is TLS from the start
    expect(smtpCredentialsSchema.safeParse({ ...gmail, port: 22, secure: false }).success).toBe(false); // not a mail port
    expect(smtpCredentialsSchema.safeParse({ ...gmail, host: "smtp gmail" }).success).toBe(false);
    expect(smtpCredentialsSchema.safeParse({ ...gmail, from: "not an address" }).success).toBe(false);
    expect(smtpCredentialsSchema.safeParse({ ...gmail, extra: 1 }).success).toBe(false);
  });
});

describe("where the provider may connect", () => {
  it("knows internal addresses (private, loopback, link-local, CGNAT, multicast, IPv6 local)", () => {
    for (const ip of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "172.16.0.1", "192.168.1.20", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) expect(internalAddress(ip), ip).toBe(true);
    for (const ip of ["142.250.4.108", "52.96.0.1", "2607:f8b0:4004::1"]) expect(internalAddress(ip), ip).toBe(false);
  });

  it("a shared deployment refuses a mail server that resolves to an internal address (no reaching internal machines)", async () => {
    await expect(resolveSmtpTarget("mail.evil.example", { allowInternal: false, resolve: async () => ["169.254.169.254"] })).rejects.toMatchObject({ code: "NOT_CONFIGURED", retryable: false });
    await expect(resolveSmtpTarget("10.0.0.5", { allowInternal: false })).rejects.toBeInstanceOf(IntegrationError);
    // The desktop (one restaurant, its own network) may use a LAN mail server.
    expect(await resolveSmtpTarget("mail.local.lan", { allowInternal: true, resolve: async () => ["192.168.1.5"] })).toBe("192.168.1.5");
    // A name that does not resolve may resolve later: retryable.
    await expect(resolveSmtpTarget("smtp.gmail.com", { allowInternal: false, resolve: async () => { throw new Error("ENOTFOUND"); } })).rejects.toMatchObject({ retryable: true });
  });

  it("connects to the CHECKED address and verifies the certificate against the real server name; TLS always", async () => {
    const { seen, factory } = capture();
    await new SmtpEmailProvider(gmail, "LIVE", { allowInternal: false, resolve: publicDns, transport: factory }).send({ channel: "EMAIL", to: "guest@example.com", subject: "s", body: "b" });
    expect(seen.options).toMatchObject({ host: "142.250.4.108", port: 465, secure: true, requireTLS: false, auth: { user: "coderscafe@gmail.com", pass: "abcd efgh ijkl mnop" }, tls: { servername: "smtp.gmail.com", minVersion: "TLSv1.2", rejectUnauthorized: true } });
    const { seen: s587, factory: f587 } = capture();
    await new SmtpEmailProvider({ ...gmail, host: "smtp.office365.com", port: 587, secure: false }, "LIVE", { allowInternal: false, resolve: async () => ["52.96.0.1"], transport: f587 }).send({ channel: "EMAIL", to: "guest@example.com", body: "b" });
    expect(s587.options).toMatchObject({ port: 587, secure: false, requireTLS: true }); // STARTTLS is required, never plain text
  });
});

describe("the message", () => {
  it("is a real e-mail: from, to, subject, text and HTML parts, reply-to; a stable Message-ID per delivery", async () => {
    const { seen, factory } = capture();
    const p = new SmtpEmailProvider({ ...gmail, replyTo: "owner@coderscafe.in" }, "LIVE", { allowInternal: false, resolve: publicDns, transport: factory });
    const r = await p.send({ channel: "EMAIL", to: "guest@example.com", subject: "Your bill from Coders Cafe - Bill No 1042", body: "TOTAL 530.26", html: "<div>TOTAL 530.26</div>" }, { idempotencyKey: "msg:BILL_EMAIL:o1" });
    expect(r.status).toBe("SENT");
    const raw = seen.raw!;
    expect(raw).toContain("From: Coders Cafe <coderscafe@gmail.com>");
    expect(raw).toContain("To: guest@example.com");
    expect(raw).toContain("Subject: Your bill from Coders Cafe - Bill No 1042");
    expect(raw).toContain("Reply-To: owner@coderscafe.in");
    expect(raw).toContain("Content-Type: text/plain");
    expect(raw).toContain("Content-Type: text/html");
    expect(raw).not.toContain("abcd efgh"); // the password is never in the message
    const again = capture();
    const r2 = await new SmtpEmailProvider(gmail, "LIVE", { allowInternal: false, resolve: publicDns, transport: again.factory }).send({ channel: "EMAIL", to: "guest@example.com", body: "x" }, { idempotencyKey: "msg:BILL_EMAIL:o1" });
    expect(r2.providerRef).toBe(r.providerRef); // the same delivery keeps its Message-ID on a retry
    expect(r.providerRef).toMatch(/^<[0-9a-f]{32}@gmail\.com>$/);
  });

  it("only carries e-mail", async () => {
    const p = new SmtpEmailProvider(gmail, "LIVE", { allowInternal: false, resolve: publicDns, transport: capture().factory });
    expect(p.supports("EMAIL")).toBe(true);
    expect(p.supports("SMS")).toBe(false);
    await expect(p.send({ channel: "SMS", to: "+919876543210", body: "x" })).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
  });

  it("Test logs in without sending anything", async () => {
    const { seen, factory } = capture();
    expect(await new SmtpEmailProvider(gmail, "LIVE", { allowInternal: false, resolve: publicDns, transport: factory }).healthCheck()).toBe(true);
    expect(seen.verified).toBe(1);
    expect(seen.raw).toBeUndefined();
  });
});

describe("what the owner is told", () => {
  it("a wrong Gmail password says to use an App password; nothing leaks the password", () => {
    const e = smtpError(Object.assign(new Error("Invalid login: 535-5.7.8 Username and Password not accepted. pass=abcd"), { code: "EAUTH", responseCode: 535 }));
    expect(e).toMatchObject({ code: "REJECTED", retryable: false });
    expect(e.message).toMatch(/App password/);
    expect(e.message).not.toContain("abcd");
  });
  it("an unreachable server is retried; a refused address is not; a busy server is retried", () => {
    expect(smtpError(Object.assign(new Error("connect ETIMEDOUT"), { code: "ETIMEDOUT" }))).toMatchObject({ retryable: true });
    expect(smtpError(Object.assign(new Error("550 no such user"), { code: "EENVELOPE", responseCode: 550 }))).toMatchObject({ code: "REJECTED", retryable: false });
    expect(smtpError(Object.assign(new Error("421 try later"), { responseCode: 421 }))).toMatchObject({ retryable: true });
  });
  it("a failed login during Test is reported with its reason (not just 'failed')", async () => {
    const factory = () => ({ sendMail: async () => ({}), verify: async () => { throw Object.assign(new Error("535 auth"), { code: "EAUTH", responseCode: 535 }); } });
    await expect(new SmtpEmailProvider(gmail, "LIVE", { allowInternal: false, resolve: publicDns, transport: factory }).healthCheck()).rejects.toThrow(/App password/);
  });
});
