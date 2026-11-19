/**
 * The restaurant's own e-mail (Owner, 2026-11-19), end to end through the services and a real database: connect a
 * Gmail mailbox under Integrations, send a test e-mail, e-mail the bill when it is paid, e-mail it again from the bill,
 * and the account e-mail (password reset / confirmation) uses the same connection. The mail server is replaced by
 * nodemailer's stream transport: the real message is built, nothing leaves the machine.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import nodemailer from "nodemailer";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { createMenuItem } from "@/server/services/menu";
import { messagingFor, sendTestEmail, upsertIntegration } from "@/server/services/integrations";
import { queueBillEmail, sendBillEmail } from "@/server/services/messaging";
import { accountMailerFor } from "@/server/auth/accountMail";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { setSmtpTestHooks } from "@/integrations/messaging/smtp";
import { num } from "@/domain/money";

const RUN = Date.now().toString(36);
let sys: AccessContext, orgId: string, outletId: string, dosa: string, guestId: string;
type Sent = { to: string; subject: string; raw: string };
let outbox: Sent[] = [];
let failLogin = false;

beforeAll(async () => {
  setSmtpTestHooks({
    resolve: async () => ["142.250.4.108"],
    transport: () => {
      const stream = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "unix" });
      return {
        async sendMail(mail: Record<string, unknown>) {
          if (failLogin) throw Object.assign(new Error("535 5.7.8 Username and Password not accepted"), { code: "EAUTH", responseCode: 535 });
          const info = (await stream.sendMail(mail)) as unknown as { messageId: string; message: Buffer };
          outbox.push({ to: String(mail.to), subject: String(mail.subject), raw: info.message.toString("utf8") });
          return { messageId: info.messageId };
        },
        async verify() {
          if (failLogin) throw Object.assign(new Error("535"), { code: "EAUTH", responseCode: 535 });
          return true;
        },
      };
    },
  });
  orgId = (await prisma.organization.create({ data: { name: `Mail Org ${RUN}`, legalName: "Coders Cafe Pvt Ltd" } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ML${RUN}`, name: "Coders Cafe", address: "1 Road, Hyderabad", invoiceSeries: "MAIL" } })).id;
  sys = systemContext(orgId, [outletId]);
  dosa = (await createMenuItem(sys, { name: `Dosa ${RUN}`, price: 100, taxPct: 5 })).id;
  guestId = (await prisma.customer.create({ data: { organizationId: orgId, name: "Asha", phone: "9876543210", email: "Asha.Guest@Example.com" } })).id;
});

afterAll(async () => {
  setSmtpTestHooks(null);
  await prisma.$disconnect();
});

// Credentials travel as text (the connection form's write-only fields).
const gmail = { host: "smtp.gmail.com", port: "465", secure: "true", user: "coderscafe@gmail.com", pass: "abcd efgh ijkl mnop", from: "Coders Cafe <coderscafe@gmail.com>" };
const connect = (config: Record<string, unknown>) =>
  upsertIntegration(sys, { kind: "MESSAGING", provider: "smtp", mode: "LIVE", status: "CONNECTED", credentials: gmail, config } as never);

async function paidOrder(customerId: string | null = guestId) {
  const o = await placeOrder(sys, { outletId, channel: "TAKEAWAY", submit: true, customerId: customerId ?? undefined, items: [{ menuItemId: dosa, qty: 2 }] });
  const order = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
  const p = await createPayment(sys, o.id, { method: "CASH", amount: num(order.total) });
  await verifyPayment(sys, p.id);
  await settleAfterCommit();
  return o.id;
}

describe("connecting the restaurant's Gmail", () => {
  it("stores the mailbox encrypted and never returns the password; the connection carries e-mail", async () => {
    const c = await connect({ emailBill: false });
    expect(c).toMatchObject({ kind: "MESSAGING", provider: "smtp", configured: true, hasCredentials: true });
    expect(JSON.stringify(c)).not.toContain("abcd efgh");
    const row = await prisma.integrationConnection.findUniqueOrThrow({ where: { id: c.id } });
    expect(row.credentialsEnc).toBeTruthy();
    expect(row.credentialsEnc).not.toContain("abcd efgh");
    expect((await messagingFor(prisma, orgId, "EMAIL"))?.provider.name).toBe("smtp");
  });

  it("refuses a mailbox on a non-mail port", async () => {
    await expect(upsertIntegration(sys, { kind: "MESSAGING", provider: "smtp", mode: "LIVE", status: "CONNECTED", credentials: { ...gmail, port: "22", secure: "false" } } as never)).rejects.toThrow(/mail server settings/);
  });

  it("Send test e-mail: a real message to the address given, and the result is recorded", async () => {
    outbox = [];
    const c = await connect({ emailBill: false });
    const r = await sendTestEmail(sys, c.id, "Owner@Example.com");
    expect(r).toEqual({ ok: true, error: null, target: "o***@example.com" });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: "owner@example.com", subject: "RESTORA test e-mail" });
    expect((await prisma.integrationConnection.findUniqueOrThrow({ where: { id: c.id } })).lastSuccessAt).not.toBeNull();
  });

  it("a wrong password: the test says to use a Gmail App password and records the failure", async () => {
    const c = await connect({ emailBill: false });
    failLogin = true;
    try {
      const r = await sendTestEmail(sys, c.id, "owner@example.com");
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(/App password/);
      expect((await prisma.integrationConnection.findUniqueOrThrow({ where: { id: c.id } })).lastError).toMatch(/App password/);
    } finally {
      failLogin = false;
    }
  });
});

describe("e-mailing the bill", () => {
  it("off by default: paying sends no bill e-mail", async () => {
    await connect({ emailBill: false });
    outbox = [];
    await paidOrder();
    expect(outbox.filter((m) => m.subject.startsWith("Your bill"))).toHaveLength(0);
  });

  it("ticked: paying e-mails the guest their bill once, in the printed format; the outbox keeps a masked address", async () => {
    await connect({ emailBill: true });
    outbox = [];
    const orderId = await paidOrder();
    const bills = outbox.filter((m) => m.subject.startsWith("Your bill"));
    expect(bills).toHaveLength(1);
    expect(bills[0].to).toBe("asha.guest@example.com");
    expect(bills[0].subject).toMatch(/^Your bill from Coders Cafe Pvt Ltd - Bill No /);
    expect(bills[0].raw).toMatch(/TOTAL\s+210\.00/); // 2 x 100 + 5 % tax, the same lines as the paper bill
    expect(bills[0].raw).toContain("Content-Type: text/html");
    const delivery = await prisma.integrationDelivery.findFirstOrThrow({ where: { organizationId: orgId, sourceId: orderId, idempotencyKey: `msg:BILL_EMAIL:${orderId}` } });
    expect(delivery).toMatchObject({ status: "SENT", provider: "smtp", target: "a***@example.com" });
    // A repeated event never sends it twice.
    expect(await queueBillEmail(sys, { orderId, auto: true })).toMatchObject({ status: "DUPLICATE" });
    expect(outbox.filter((m) => m.subject.startsWith("Your bill"))).toHaveLength(1);
  });

  it("a guest without an e-mail address, or an order without a guest: nothing is sent", async () => {
    await connect({ emailBill: true });
    outbox = [];
    const noEmail = (await prisma.customer.create({ data: { organizationId: orgId, name: "Ravi", phone: "9876500000" } })).id;
    await paidOrder(noEmail);
    await paidOrder(null);
    expect(outbox).toHaveLength(0);
  });

  it("from the bill: e-mail it to the guest again, or to an address the guest gives at the counter", async () => {
    await connect({ emailBill: false });
    const orderId = await paidOrder();
    outbox = [];
    expect(await sendBillEmail(sys, orderId, undefined)).toMatchObject({ status: "SENT", target: "a***@example.com" });
    expect(await sendBillEmail(sys, orderId, "walkin@example.com")).toMatchObject({ status: "SENT", target: "w***@example.com" });
    expect(outbox.map((m) => m.to)).toEqual(["asha.guest@example.com", "walkin@example.com"]);
    await expect(sendBillEmail(sys, orderId, "not-an-address")).rejects.toThrow(/valid e-mail/);
  });
});

describe("account e-mail uses the same connection", () => {
  it("password reset and address confirmation e-mails go through the restaurant's Gmail", async () => {
    await connect({ emailBill: false });
    const mailer = await accountMailerFor(prisma, orgId, { ...process.env, RESEND_API_KEY: "", RESEND_FROM: "", AHAROS_EDITION: "desktop", PORT: "37310" } as NodeJS.ProcessEnv);
    expect(mailer?.source).toBe("organization");
    outbox = [];
    await mailer!.send({ to: "owner@example.com", subject: "Reset your RESTORA password", text: "code 123456", html: "<p>code 123456</p>" } as never);
    expect(outbox[0]).toMatchObject({ to: "owner@example.com", subject: "Reset your RESTORA password" });
  });
});
