/**
 * The invitation e-mail for new team members (PA-03): the one-time link goes to the person through the connected e-mail provider
 * (here the mock one), is never written to the outbox or the audit trail, and a failed send never costs the creator the link.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { ForbiddenError, ValidationError } from "@/server/db/scope";
import { createStaff } from "@/server/services/staff";
import { emailPasswordLink, inviteOptions, passwordLinkBase, sendStaffInvite } from "@/server/services/staffInvite";
import { findUsablePasswordToken } from "@/server/auth/passwordTokens";
import { MockMessagingProvider } from "@/integrations/messaging";
import { makeEnv, connectMock, uniq, type Env } from "./growthSupport";

let env: Env;
const email = (name: string) => `${name}-${uniq()}@invite.test`.toLowerCase();
const invites = (userId: string) => prisma.integrationDelivery.findMany({ where: { organizationId: env.orgId, sourceType: "User", sourceId: userId }, orderBy: { createdAt: "asc" } });
const usable = (token: string) => findUsablePasswordToken(prisma, token).then(() => true, () => false);
const sentBodies = (spy: { mock: { calls: unknown[][] } }) => spy.mock.calls.map((c) => c[0] as { to: string; subject?: string; body: string; channel: string });

beforeAll(async () => { env = await makeEnv("Gsi"); }, 60000);
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("I. invitation e-mail", () => {
  it("I1 the e-mail carries a working one-time link; the outbox row and the audit trail do not", async () => {
    vi.stubEnv("PUBLIC_BASE_URL", "https://app.restora.test/");
    await connectMock(env.orgId);
    const spy = vi.spyOn(MockMessagingProvider.prototype, "send");
    const to = email("Priya");
    const created = await createStaff(env.owner, { email: to, name: "Priya", role: "CASHIER", outletId: env.outletA });
    const outcome = await emailPasswordLink(env.owner, { userId: created.id, email: created.email, name: created.name, ...created.setup });
    expect(outcome).toMatchObject({ sent: true, status: "SENT", to: expect.stringMatching(/^p\*\*\*@invite\.test$/) });

    const [mail] = sentBodies(spy);
    expect(mail).toMatchObject({ channel: "EMAIL", to });
    expect(mail.subject).toMatch(/account is ready/);
    expect(mail.body).toContain(`https://app.restora.test/set-password#token=${encodeURIComponent(created.setup.token)}`);
    expect(mail.body).toMatch(/works once and expires/);
    // The link in the e-mail is the one that works.
    expect(await usable(created.setup.token)).toBe(true);

    const [row] = await invites(created.id);
    expect(row).toMatchObject({ kind: "MESSAGE", status: "SENT", mode: "MOCK", attempts: 1, maxAttempts: 1, target: expect.stringContaining("***@") });
    const everything = JSON.stringify([row, await prisma.auditLog.findMany({ where: { organizationId: env.orgId, entityId: created.id, action: "MESSAGE_SEND" } })]);
    expect(everything).not.toContain(created.setup.token);
    expect(everything).not.toContain(to);
    expect(await prisma.auditLog.count({ where: { organizationId: env.orgId, entityType: "User", entityId: created.id, action: "MESSAGE_SEND" } })).toBe(1);
  });

  it("I2 sending a fresh invitation retires the old link and returns the new one either way; only someone who may manage that person can", async () => {
    vi.stubEnv("PUBLIC_BASE_URL", "https://app.restora.test");
    await connectMock(env.orgId);
    const created = await createStaff(env.owner, { email: email("Ravi"), name: "Ravi", role: "CAPTAIN", outletId: env.outletA });
    const r = await sendStaffInvite(env.owner, created.id);
    expect(r.invite).toMatchObject({ sent: true, status: "SENT" });
    expect(r.link.purpose).toBe("SETUP");
    expect(await usable(created.setup.token)).toBe(false); // the first link no longer works
    expect(await usable(r.link.token)).toBe(true);
    await expect(sendStaffInvite(env.cashier, created.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(sendStaffInvite(env.foreign, created.id)).rejects.toThrow();
    expect(await invites(created.id)).toHaveLength(1);
  });

  it("I3 when the provider fails the creator keeps the link; the failure is recorded without the link and is not retried by the worker", async () => {
    vi.stubEnv("PUBLIC_BASE_URL", "https://app.restora.test");
    await connectMock(env.orgId);
    vi.spyOn(MockMessagingProvider.prototype, "send").mockRejectedValue(new Error("Resend is down"));
    const created = await createStaff(env.owner, { email: email("Sana"), name: "Sana", role: "CAPTAIN", outletId: env.outletA });
    const outcome = await emailPasswordLink(env.owner, { userId: created.id, email: created.email, name: created.name, ...created.setup });
    expect(outcome).toMatchObject({ sent: false, status: "FAILED", reason: expect.stringContaining("Resend is down") });
    const [row] = await invites(created.id);
    expect(row).toMatchObject({ status: "FAILED", attempts: 1, maxAttempts: 1, nextAttemptAt: null });
    expect(JSON.stringify(row)).not.toContain(created.setup.token);
    expect(await usable(created.setup.token)).toBe(true); // still copyable and valid
    // A manual retry of the stored message would send a placeholder, so it is refused.
    const { deliverMessage } = await import("@/server/services/messaging");
    await expect(deliverMessage(env.owner, row.id)).rejects.toThrow(/Gave up/);
  });

  it("I4 nothing is sent, and the old link is kept, when no e-mail provider is connected or the app has no public address", async () => {
    const lone = await makeEnv("Gsj");
    const created = await createStaff(lone.owner, { email: email("Tara"), name: "Tara", role: "CAPTAIN", outletId: lone.outletA });
    vi.stubEnv("PUBLIC_BASE_URL", "https://app.restora.test");
    await expect(sendStaffInvite(lone.owner, created.id)).rejects.toThrow(/No e-mail provider/);
    expect(await usable(created.setup.token)).toBe(true);
    expect(await emailPasswordLink(lone.owner, { userId: created.id, email: created.email, ...created.setup })).toMatchObject({ sent: false, status: "NOT_SENT", reason: expect.stringMatching(/No e-mail provider/) });

    await connectMock(lone.orgId);
    vi.stubEnv("PUBLIC_BASE_URL", "");
    await expect(sendStaffInvite(lone.owner, created.id)).rejects.toBeInstanceOf(ValidationError);
    await expect(sendStaffInvite(lone.owner, created.id)).rejects.toThrow(/PUBLIC_BASE_URL/);
    expect(await usable(created.setup.token)).toBe(true);
    expect(await prisma.integrationDelivery.count({ where: { organizationId: lone.orgId } })).toBe(0);
  });

  it("I6 the installed desktop app (no public address): the e-mail carries the link on this computer AND the setup code to paste", async () => {
    vi.stubEnv("PUBLIC_BASE_URL", "");
    vi.stubEnv("AHAROS_DESKTOP", "1");
    vi.stubEnv("PORT", "37310");
    await connectMock(env.orgId);
    expect(await inviteOptions(env.owner)).toEqual({ linkBase: null, linkLocalOnly: true, email: { available: true } });
    const spy = vi.spyOn(MockMessagingProvider.prototype, "send");
    const to = email("Kiran");
    const created = await createStaff(env.owner, { email: to, name: "Kiran", role: "CASHIER", outletId: env.outletA });
    const outcome = await emailPasswordLink(env.owner, { userId: created.id, email: created.email, name: created.name, ...created.setup });
    expect(outcome).toMatchObject({ sent: true, status: "SENT" });
    const mail = spy.mock.calls[0][0] as { to: string; subject?: string; body: string; html?: string };
    expect(mail.to).toBe(to);
    expect(mail.body).toContain(`http://localhost:37310/set-password#token=${encodeURIComponent(created.setup.token)}`);
    expect(mail.body).toContain("Setup code");
    expect(mail.body).toContain(created.setup.token); // to paste in RESTORA: Forgot password > Enter a reset code
    expect(mail.body).toMatch(/Enter a reset code/);
    expect(mail.html).toContain(created.setup.token);
    // The code works where it is pasted.
    expect(await usable(created.setup.token)).toBe(true);
    // Still never written to the outbox or the audit trail.
    const everything = JSON.stringify([await invites(created.id), await prisma.auditLog.findMany({ where: { organizationId: env.orgId, entityId: created.id } })]);
    expect(everything).not.toContain(created.setup.token);
  });

  it("I7 a shared (hosted) deployment without a public address still refuses: no link it could build would work", async () => {
    vi.stubEnv("PUBLIC_BASE_URL", "");
    vi.stubEnv("AHAROS_DESKTOP", "");
    await connectMock(env.orgId);
    expect((await inviteOptions(env.owner)).email).toEqual({ available: false, reason: expect.stringMatching(/PUBLIC_BASE_URL/) });
  });

  it("I5 the same link is never e-mailed twice", async () => {
    vi.stubEnv("PUBLIC_BASE_URL", "https://app.restora.test");
    await connectMock(env.orgId);
    const spy = vi.spyOn(MockMessagingProvider.prototype, "send");
    const created = await createStaff(env.owner, { email: email("Uma"), name: "Uma", role: "CAPTAIN", outletId: env.outletA });
    const link = { userId: created.id, email: created.email, name: created.name, ...created.setup };
    await emailPasswordLink(env.owner, link);
    const again = await emailPasswordLink(env.owner, link);
    expect(again).toMatchObject({ sent: true });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

describe("J. what the Team screen is told before anyone clicks", () => {
  it("J1 the link origin is the operator's PUBLIC_BASE_URL, reduced to its origin, and never anything else", () => {
    const base = (v: string | undefined) => passwordLinkBase({ PUBLIC_BASE_URL: v } as unknown as NodeJS.ProcessEnv);
    expect(base("https://restora-download.antideploy.app")).toBe("https://restora-download.antideploy.app");
    expect(base("https://restora-download.antideploy.app/")).toBe("https://restora-download.antideploy.app");
    expect(base("  https://app.restora.test/some/path?x=1  ")).toBe("https://app.restora.test");
    expect(base("http://localhost:3210")).toBe("http://localhost:3210");
    // Not usable for a credential link: plain http on a public host, embedded credentials, not a URL, unset.
    expect(base("http://app.restora.test")).toBeNull();
    expect(base("https://user:secret@app.restora.test")).toBeNull();
    expect(base("javascript:alert(1)")).toBeNull();
    expect(base("app.restora.test")).toBeNull();
    expect(base("")).toBeNull();
    expect(base(undefined)).toBeNull();
  });

  it("J2 with a public address and a connected provider, e-mail is offered", async () => {
    vi.stubEnv("PUBLIC_BASE_URL", "https://app.restora.test/");
    await connectMock(env.orgId);
    expect(await inviteOptions(env.owner)).toEqual({ linkBase: "https://app.restora.test", linkLocalOnly: false, email: { available: true } });
  });

  it("J3 without an e-mail provider it says so, and the copyable link still has its public address", async () => {
    const lone = await makeEnv("Gsk");
    vi.stubEnv("PUBLIC_BASE_URL", "https://app.restora.test");
    const o = await inviteOptions(lone.owner);
    expect(o.linkBase).toBe("https://app.restora.test");
    expect(o.email).toEqual({ available: false, reason: expect.stringMatching(/No e-mail provider is connected/) });
    // Adding the person still yields a working one-time link to copy.
    const created = await createStaff(lone.owner, { email: email("Uma"), name: "Uma", role: "CASHIER", outletId: lone.outletA });
    expect(await usable(created.setup.token)).toBe(true);
  });

  it("J4 without a public address it names the setting (never a value) and marks a desktop link as this-computer-only", async () => {
    vi.stubEnv("PUBLIC_BASE_URL", "");
    const hosted = await inviteOptions(env.owner);
    expect(hosted).toMatchObject({ linkBase: null, linkLocalOnly: false, email: { available: false, reason: expect.stringMatching(/PUBLIC_BASE_URL/) } });
    vi.stubEnv("AHAROS_DESKTOP", "1");
    expect(await inviteOptions(env.owner)).toMatchObject({ linkBase: null, linkLocalOnly: true, email: { available: false } });
  });

  it("J5 only people who may manage staff accounts are told (the service refuses by itself, not only the route)", async () => {
    await expect(inviteOptions(env.cashier)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(inviteOptions(env.kitchen)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(inviteOptions(env.manager)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
