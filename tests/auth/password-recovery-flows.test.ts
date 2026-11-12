/**
 * Password recovery, the parts added for the complete recovery system:
 *
 *  - manager-issued links: who may issue and cancel one for whom, link status (waiting / used / expired /
 *    cancelled) as the Team list shows it, single use and expiry;
 *  - reset email through the restaurant's own connected e-mail provider (how an installed desktop sends mail),
 *    the branded message, the pasted reset code, and honest handling of a provider that rejects the message;
 *  - the public forgot-password answer never depends on the account;
 *  - a password change by any recovery path signs out every session.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { buildAccessContext } from "@/server/auth/context";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { createSession, validateToken } from "@/server/auth/session";
import { loginWithPassword } from "@/server/auth/login";

const login = loginWithPassword;
import { ForbiddenError, ValidationError } from "@/server/db/scope";
import { issuePasswordLink, revokePasswordLink, listStaff } from "@/server/services/staff";
import { upsertIntegration } from "@/server/services/integrations";
import { findUsablePasswordToken, passwordLinkStatus, INVALID_TOKEN_MESSAGE } from "@/server/auth/passwordTokens";
import { completePasswordToken, requestPasswordReset, resetRequestOutcome, setPasswordLinkDelivery, RESET_ACCEPTED_MESSAGE, RESET_MANAGER_MESSAGE } from "@/server/auth/account";
import { accountMailerFor, desktopOrigin, emailDeliveryStatusFor, resetEmailAvailable } from "@/server/auth/accountMail";
import { passwordResetMessage } from "@/server/auth/passwordResetMail";
import { brandedEmail } from "@/server/auth/mailTemplate";
import { requestEmailVerification, confirmEmailVerification } from "@/server/auth/emailVerification";
import { setSecurityMailer } from "@/server/auth/securityMail";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { resetRateLimitStoreForTests } from "@/server/api/rateLimit";
import { grantReauth } from "@/server/auth/reauth";
import { SESSION_COOKIE } from "@/constants/auth";
import { GET as staffGet, POST as staffPost, DELETE as staffDelete } from "@/app/api/staff/[[...path]]/route";

const RUN = Date.now().toString(36);
const GOOD = "Kitchen#Pass42";
const NEW = "Tandoor!Night77";
let orgId: string, outletA: string, outletB: string;
let n = 0;

async function makeUser(tag: string, memberships: Array<{ role: string; outletId: string | null }>, opts: { verified?: boolean; org?: string; neverSignedIn?: boolean } = {}) {
  const organizationId = opts.org ?? orgId;
  const u = await prisma.user.create({
    data: { organizationId, email: `${tag}-${RUN}-${++n}@flows.test`, name: tag, passwordHash: await hashPassword(GOOD), lastLoginAt: opts.neverSignedIn ? null : new Date(), emailVerifiedAt: opts.verified ? new Date() : null },
  });
  for (const m of memberships) await prisma.membership.create({ data: { organizationId, userId: u.id, outletId: m.outletId, role: m.role } });
  return u;
}
const ctxOf = (id: string) => buildAccessContext(prisma, id);
const audits = (userId: string, action: string) => prisma.auditLog.findMany({ where: { entityId: userId, action }, orderBy: { createdAt: "asc" } });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Flows Org ${RUN}` } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `FA${RUN}`, name: "A" } })).id;
  outletB = (await prisma.outlet.create({ data: { organizationId: orgId, code: `FB${RUN}`, name: "B" } })).id;
});
afterEach(async () => {
  await settleAfterCommit();
  setSecurityMailer(undefined);
  setPasswordLinkDelivery(null);
  resetRateLimitStoreForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
afterAll(async () => { await prisma.$disconnect(); });

describe("manager-issued password links: authority", () => {
  it("owner, admin and area manager may issue for people below them; outlet roles may not; nobody for themselves", async () => {
    const own = await makeUser("own", [{ role: "OWNER", outletId: null }]);
    const admin = await makeUser("admin", [{ role: "ADMIN", outletId: null }]);
    const area = await makeUser("area", [{ role: "AREA_MANAGER", outletId: null }]);
    const mgr = await makeUser("mgr", [{ role: "MANAGER", outletId: outletA }]);
    const cashierA = await makeUser("cashA", [{ role: "CASHIER", outletId: outletA }]);
    const chefA = await makeUser("chefA", [{ role: "KITCHEN", outletId: outletA }]);
    const cashierB = await makeUser("cashB", [{ role: "CASHIER", outletId: outletB }]);
    const ownCtx = await ctxOf(own.id);
    const adminCtx = await ctxOf(admin.id);
    const areaCtx = await ctxOf(area.id);
    const mgrCtx = await ctxOf(mgr.id);
    const cashierCtx = await ctxOf(cashierA.id);

    // The Owner: everyone else, at every outlet.
    for (const target of [admin, area, mgr, cashierA, chefA, cashierB]) await expect(issuePasswordLink(ownCtx, target.id), target.name).resolves.toMatchObject({ purpose: "RESET" });
    // An Admin: everyone below Admin, never the Owner.
    for (const target of [area, mgr, cashierA, chefA]) await expect(issuePasswordLink(adminCtx, target.id), target.name).resolves.toMatchObject({ purpose: "RESET" });
    await expect(issuePasswordLink(adminCtx, own.id)).rejects.toBeInstanceOf(ForbiddenError);
    // An Area manager: outlet staff (manager, cashier, chef), never an organization-wide account.
    for (const target of [mgr, cashierA, chefA, cashierB]) await expect(issuePasswordLink(areaCtx, target.id), target.name).resolves.toMatchObject({ purpose: "RESET" });
    for (const target of [own, admin]) await expect(issuePasswordLink(areaCtx, target.id), target.name).rejects.toBeInstanceOf(ForbiddenError);
    // Outlet roles (Stage A: staff accounts belong to the Owner): a Manager, Cashier or Chef issues no links at all.
    for (const target of [own, admin, cashierA, chefA, cashierB]) await expect(issuePasswordLink(mgrCtx, target.id), target.name).rejects.toBeInstanceOf(ForbiddenError);
    for (const target of [own, mgr, chefA]) await expect(issuePasswordLink(cashierCtx, target.id), target.name).rejects.toBeInstanceOf(ForbiddenError);
    // Nobody for themselves (that is what change-password and the recovery paths are for).
    for (const [ctx, self] of [[ownCtx, own], [adminCtx, admin], [areaCtx, area], [mgrCtx, mgr]] as const) await expect(issuePasswordLink(ctx, self.id), self.name).rejects.toBeInstanceOf(ForbiddenError);
    // The same rules decide who may cancel one.
    await issuePasswordLink(ownCtx, admin.id);
    await expect(revokePasswordLink(areaCtx, admin.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(revokePasswordLink(mgrCtx, cashierA.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(revokePasswordLink(cashierCtx, chefA.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(revokePasswordLink(areaCtx, cashierA.id)).resolves.toMatchObject({ revoked: 1 });
  });

  it("another organization's user is not found, whoever asks", async () => {
    const otherOrg = (await prisma.organization.create({ data: { name: `Flows Other ${RUN}` } })).id;
    const foreign = await makeUser("foreign", [{ role: "OWNER", outletId: null }], { org: otherOrg });
    const own = await makeUser("own2", [{ role: "OWNER", outletId: null }]);
    await expect(issuePasswordLink(await ctxOf(own.id), foreign.id)).rejects.toThrow("User not found");
    await expect(revokePasswordLink(await ctxOf(own.id), foreign.id)).rejects.toThrow("User not found");
  });
});

describe("manager-issued password links: lifecycle and status", () => {
  it("waiting → used: the link sets the password once, signs out every session, and the Team list says so", async () => {
    const own = await makeUser("lown", [{ role: "OWNER", outletId: null }]);
    const chef = await makeUser("lchef", [{ role: "KITCHEN", outletId: outletA }]);
    const ownCtx = await ctxOf(own.id);
    const session = await createSession(prisma, chef.id);
    const link = await issuePasswordLink(ownCtx, chef.id);
    expect(link.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Only the hash is stored.
    expect(await prisma.passwordToken.count({ where: { tokenHash: link.token } })).toBe(0);
    const row = async () => (await listStaff(prisma, ownCtx, { outletId: outletA })).items.find((u) => u.id === chef.id)!.passwordLink;
    expect(await row()).toMatchObject({ purpose: "RESET", status: "PENDING", issuedBy: "manager" });
    expect(JSON.stringify(await row())).not.toContain(link.token);

    await completePasswordToken(prisma, { token: link.token, password: NEW });
    expect(await row()).toMatchObject({ status: "USED" });
    expect((await row())!.usedAt).toBeInstanceOf(Date);
    expect(await validateToken(prisma, session.token)).toBeNull();
    await expect(login(prisma, { email: chef.email, password: GOOD })).rejects.toThrow();
    await expect(login(prisma, { email: chef.email, password: NEW })).resolves.toBeTruthy();
    await expect(completePasswordToken(prisma, { token: link.token, password: "Another#Pass99" })).rejects.toThrow(INVALID_TOKEN_MESSAGE);
  });

  it("cancelled: the link stops working at once, the password is untouched, it is audited, and there is nothing left to cancel", async () => {
    const own = await makeUser("cown", [{ role: "OWNER", outletId: null }]);
    const cashier = await makeUser("ccash", [{ role: "CASHIER", outletId: outletA }]);
    const ownCtx = await ctxOf(own.id);
    const link = await issuePasswordLink(ownCtx, cashier.id);
    await expect(revokePasswordLink(ownCtx, cashier.id)).resolves.toEqual({ userId: cashier.id, revoked: 1 });
    await expect(findUsablePasswordToken(prisma, link.token)).rejects.toThrow(INVALID_TOKEN_MESSAGE);
    await expect(completePasswordToken(prisma, { token: link.token, password: NEW })).rejects.toThrow(INVALID_TOKEN_MESSAGE);
    expect(await verifyPassword(GOOD, (await prisma.user.findUniqueOrThrow({ where: { id: cashier.id } })).passwordHash)).toBe(true);
    const stored = await prisma.passwordToken.findFirstOrThrow({ where: { userId: cashier.id } });
    expect(stored.revokedById).toBe(own.id);
    expect((await listStaff(prisma, ownCtx, {})).items.find((u) => u.id === cashier.id)!.passwordLink).toMatchObject({ status: "REVOKED", usedAt: null });
    expect(await audits(cashier.id, "PASSWORD_LINK_REVOKED")).toHaveLength(1);
    await expect(revokePasswordLink(ownCtx, cashier.id)).rejects.toThrow("no outstanding password link");
  });

  it("expired: an old link is refused and shown as expired; issuing a new one cancels the previous one", async () => {
    const own = await makeUser("eown", [{ role: "OWNER", outletId: null }]);
    const cashier = await makeUser("ecash", [{ role: "CASHIER", outletId: outletA }]);
    const fresh = await makeUser("efresh", [{ role: "CASHIER", outletId: outletA }], { neverSignedIn: true });
    const ownCtx = await ctxOf(own.id);
    const first = await issuePasswordLink(ownCtx, cashier.id);
    await prisma.passwordToken.updateMany({ where: { userId: cashier.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(completePasswordToken(prisma, { token: first.token, password: NEW })).rejects.toThrow(INVALID_TOKEN_MESSAGE);
    expect((await listStaff(prisma, ownCtx, {})).items.find((u) => u.id === cashier.id)!.passwordLink).toMatchObject({ status: "EXPIRED" });
    await expect(revokePasswordLink(ownCtx, cashier.id)).rejects.toThrow("no outstanding password link");

    // Someone who never signed in gets a SETUP link (72 h); a second link retires the first.
    const a = await issuePasswordLink(ownCtx, fresh.id);
    expect(a.purpose).toBe("SETUP");
    const b = await issuePasswordLink(ownCtx, fresh.id);
    await expect(completePasswordToken(prisma, { token: a.token, password: NEW })).rejects.toThrow(INVALID_TOKEN_MESSAGE);
    await expect(completePasswordToken(prisma, { token: b.token, password: NEW })).resolves.toMatchObject({ purpose: "SETUP" });
    expect(passwordLinkStatus({ usedAt: new Date(), revokedAt: new Date(), expiresAt: new Date(0) })).toBe("REVOKED");
    expect(passwordLinkStatus({ usedAt: null, revokedAt: null, expiresAt: new Date(Date.now() + 1000) })).toBe("PENDING");
  });

  it("link status is only shown for people the viewer may manage", async () => {
    const own = await makeUser("vown", [{ role: "OWNER", outletId: null }]);
    const area = await makeUser("varea", [{ role: "AREA_MANAGER", outletId: null }]);
    const mgr = await makeUser("vmgr", [{ role: "MANAGER", outletId: outletA }]);
    const cashier = await makeUser("vcash", [{ role: "CASHIER", outletId: outletA }]);
    const ownCtx = await ctxOf(own.id);
    await issuePasswordLink(ownCtx, area.id);
    await issuePasswordLink(ownCtx, mgr.id);
    await issuePasswordLink(ownCtx, cashier.id);
    const asArea = (await listStaff(prisma, await ctxOf(area.id), { outletId: outletA })).items;
    expect(asArea.find((u) => u.id === cashier.id)!.passwordLink).toMatchObject({ status: "PENDING" });
    expect(asArea.find((u) => u.id === mgr.id)!.passwordLink).toMatchObject({ status: "PENDING" });
    expect(asArea.find((u) => u.id === area.id)?.passwordLink ?? null).toBeNull(); // not their own
    expect(asArea.find((u) => u.id === own.id)?.passwordLink ?? null).toBeNull(); // never an owner's
    // An outlet manager sees the team for scheduling, without anyone's link status.
    const asManager = (await listStaff(prisma, await ctxOf(mgr.id), { outletId: outletA })).items;
    expect(asManager.length).toBeGreaterThan(0);
    for (const r of asManager) expect(r.passwordLink).toBeNull();
  });

  it("routes: issuing and cancelling need a session, the permission and a fresh password confirmation", async () => {
    const own = await makeUser("rown", [{ role: "OWNER", outletId: null }]);
    const cashier = await makeUser("rcash", [{ role: "CASHIER", outletId: outletA }]);
    const call = (handler: typeof staffPost, method: string, userPath: string, token?: string) =>
      handler(new NextRequest(`http://localhost/api/staff/${userPath}`, { method, headers: { host: "localhost", origin: "http://localhost", ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}) } }), { params: Promise.resolve({ path: userPath ? userPath.split("/") : undefined }) });
    expect((await call(staffPost, "POST", `users/${cashier.id}/password-link`)).status).toBe(401);
    const cashierSession = await createSession(prisma, cashier.id);
    expect((await call(staffPost, "POST", `users/${own.id}/password-link`, cashierSession.token)).status).toBe(403);
    expect((await call(staffDelete, "DELETE", `users/${own.id}/password-link`, cashierSession.token)).status).toBe(403);

    const ownerSession = await createSession(prisma, own.id);
    const stale = await call(staffPost, "POST", `users/${cashier.id}/password-link`, ownerSession.token);
    expect(stale.status).toBe(403); // no fresh re-authentication yet
    const session = await prisma.session.findFirstOrThrow({ where: { userId: own.id, revokedAt: null } });
    await grantReauth(prisma, { id: session.id, userId: own.id }, { password: GOOD, scope: "staff.manage" });
    const issued = await call(staffPost, "POST", `users/${cashier.id}/password-link`, ownerSession.token);
    expect(issued.status).toBe(200);
    const list = await (await call(staffGet, "GET", "", ownerSession.token)).json();
    expect(list.data.items.find((u: { id: string }) => u.id === cashier.id).passwordLink.status).toBe("PENDING");
    expect((await call(staffDelete, "DELETE", `users/${cashier.id}/password-link`, ownerSession.token)).status).toBe(200);
    expect((await call(staffDelete, "DELETE", `users/${cashier.id}/password-link`, ownerSession.token)).status).toBe(422);
  });
});

describe("reset email", () => {
  it("the message is branded, escapes what it shows, and carries the pasteable code only for a desktop", () => {
    const token = "A".repeat(43);
    const hosted = passwordResetMessage({ to: "ada@example.com", name: "Ada <script>", token, expiresAt: new Date("2026-11-12T10:00:00Z"), baseUrl: "https://restora.example" });
    expect(hosted.subject).toBe("Reset your RESTORA password");
    expect(hosted.text).toContain(`https://restora.example/set-password#token=${token}`);
    expect(hosted.text).toContain("12 Nov 2026, 10:00 UTC");
    expect(hosted.html).toContain("RESTORA");
    expect(hosted.html).toContain("Choose a new password");
    expect(hosted.html).toContain("Ada &lt;script&gt;");
    expect(hosted.html).not.toContain("<script");
    expect(hosted.html).not.toMatch(/<img|<link|src=/); // nothing is fetched when the message is opened
    expect(hosted.text).not.toContain("Reset code");
    const desktop = passwordResetMessage({ to: "ada@example.com", name: "Ada", token, expiresAt: new Date(), baseUrl: "http://localhost:37310", localOnly: true });
    expect(desktop.text).toContain(`Reset code:\n${token}`);
    expect(desktop.text).toContain("Enter a reset code");
    expect(brandedEmail({ title: "T", lines: ["a & b"] }).html).toContain("a &amp; b");
  });

  it("desktop: the restaurant's connected provider sends the reset; the emailed code sets the password once", async () => {
    vi.stubEnv("AHAROS_DESKTOP", "1");
    vi.stubEnv("PORT", "37310");
    for (const k of ["RESEND_API_KEY", "RESEND_FROM", "PUBLIC_BASE_URL"]) vi.stubEnv(k, "");
    expect(desktopOrigin()).toBe("http://localhost:37310");
    const own = await makeUser("down", [{ role: "OWNER", outletId: null }], { verified: true });
    const cashier = await makeUser("dcash", [{ role: "CASHIER", outletId: outletA }], { verified: true });
    const session = await createSession(prisma, cashier.id);
    expect(await accountMailerFor(prisma, orgId)).toBeNull();
    expect(await emailDeliveryStatusFor(prisma, orgId)).toMatchObject({ configured: false, source: null });

    await upsertIntegration(await ctxOf(own.id), { kind: "MESSAGING", provider: "resend", status: "CONNECTED", mode: "LIVE", credentials: { apiKey: `re_${"k".repeat(24)}`, from: "RESTORA <reset@restaurant.example>" } } as never);
    const posts: Array<{ url: string; auth: string; body: { to: string[]; subject: string; text: string; html: string; from: string } }> = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      posts.push({ url: String(url), auth: String((init.headers as Record<string, string>).Authorization), body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ id: "email_1" }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    const mailer = await accountMailerFor(prisma, orgId);
    expect(mailer).toMatchObject({ source: "organization", baseUrl: "http://localhost:37310", localOnly: true });
    expect(await emailDeliveryStatusFor(prisma, orgId)).toMatchObject({ configured: true, source: "organization", problems: [] });
    // One restaurant on the computer: the public page may offer email. Several: it may not (it would depend on the account).
    // (The shared test database holds many organizations; a desktop holds one. `oneOrg` is this database seen as a desktop's.)
    const oneOrg = new Proxy(prisma, { get: (target, key, receiver) => (key === "organization" ? { findMany: async () => [{ id: orgId }] } : Reflect.get(target, key, receiver)) }) as PrismaClient;
    expect(await resetEmailAvailable(oneOrg)).toBe(true);
    expect(await resetEmailAvailable(prisma)).toBe(false);
    expect(await resetRequestOutcome(oneOrg)).toMatchObject({ delivery: "email" });
    // Where the page says email is not set up, nothing is sent: the promise and the behaviour agree.
    expect(await resetRequestOutcome(prisma)).toMatchObject({ delivery: "manager" });
    await requestPasswordReset(prisma, { email: cashier.email });
    expect(posts).toHaveLength(0);
    expect(await prisma.passwordToken.count({ where: { userId: cashier.id } })).toBe(0);

    await requestPasswordReset(oneOrg, { email: cashier.email });
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toBe("https://api.resend.com/emails");
    expect(posts[0].body).toMatchObject({ to: [cashier.email], subject: "Reset your RESTORA password", from: "RESTORA <reset@restaurant.example>" });
    expect(posts[0].body.html).toContain("Choose a new password");
    const code = /Reset code:\n([A-Za-z0-9_-]{43})/.exec(posts[0].body.text)?.[1];
    expect(code).toBeTruthy();
    expect(await audits(cashier.id, "PASSWORD_RESET_DELIVERED")).toHaveLength(1);
    // The audit trail never holds the code.
    expect(JSON.stringify(await prisma.auditLog.findMany({ where: { entityId: cashier.id } }))).not.toContain(code!);

    await completePasswordToken(prisma, { token: code!, password: NEW });
    expect(await validateToken(prisma, session.token)).toBeNull();
    await expect(login(prisma, { email: cashier.email, password: NEW })).resolves.toBeTruthy();
    await expect(completePasswordToken(prisma, { token: code!, password: "Another#Pass99" })).rejects.toThrow(INVALID_TOKEN_MESSAGE);
  });

  it("desktop: address confirmation also goes through the connected provider", async () => {
    vi.stubEnv("AHAROS_DESKTOP", "1");
    vi.stubEnv("PORT", "37310");
    for (const k of ["RESEND_API_KEY", "RESEND_FROM", "PUBLIC_BASE_URL"]) vi.stubEnv(k, "");
    const u = await makeUser("dverify", [{ role: "CASHIER", outletId: outletA }]);
    let text = "";
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      text = JSON.parse(String(init.body)).text;
      return new Response(JSON.stringify({ id: "email_2" }), { status: 200, headers: { "content-type": "application/json" } });
    }));
    await expect(requestEmailVerification(prisma, u.id)).resolves.toMatchObject({ status: "sent" });
    const token = /verify-email#token=([A-Za-z0-9_-]{43})/.exec(text)?.[1];
    await confirmEmailVerification(prisma, { token: token! });
    expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).emailVerifiedAt).toBeInstanceOf(Date);
  });

  it("a provider that rejects the message: no usable link is left behind and the failure is audited", async () => {
    const u = await makeUser("reject", [{ role: "CASHIER", outletId: outletA }], { verified: true });
    setPasswordLinkDelivery(async () => { throw new Error("provider down"); });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await requestPasswordReset(prisma, { email: u.email });
    quiet.mockRestore();
    expect(await prisma.passwordToken.count({ where: { userId: u.id, usedAt: null } })).toBe(0);
    expect(await prisma.passwordToken.count({ where: { userId: u.id, revokedAt: { not: null } } })).toBe(1);
    expect(await audits(u.id, "PASSWORD_RESET_DELIVERY_FAILED")).toHaveLength(1);
    expect(await audits(u.id, "PASSWORD_RESET_DELIVERED")).toHaveLength(0);
    expect(await verifyPassword(GOOD, (await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).passwordHash)).toBe(true);
  });

  it("an unconfirmed address, an inactive account and an unknown email get no link and no message", async () => {
    const sent: string[] = [];
    setPasswordLinkDelivery(async (m) => { sent.push(m.to); });
    const unverified = await makeUser("unv", [{ role: "CASHIER", outletId: outletA }]);
    const inactive = await makeUser("inactive", [{ role: "CASHIER", outletId: outletA }], { verified: true });
    await prisma.user.update({ where: { id: inactive.id }, data: { active: false } });
    for (const email of [unverified.email, inactive.email, `ghost-${RUN}@flows.test`]) await requestPasswordReset(prisma, { email });
    expect(sent).toEqual([]);
    expect(await prisma.passwordToken.count({ where: { userId: { in: [unverified.id, inactive.id] } } })).toBe(0);
  });

  it("the public answer says what this deployment can do, never what an account has", async () => {
    setSecurityMailer(null);
    expect(await resetRequestOutcome(prisma)).toEqual({ delivery: "manager", message: RESET_MANAGER_MESSAGE });
    expect(RESET_MANAGER_MESSAGE).toContain("no email was sent");
    setPasswordLinkDelivery(async () => undefined);
    expect(await resetRequestOutcome(prisma)).toEqual({ delivery: "email", message: RESET_ACCEPTED_MESSAGE });
    // It never claims a message was sent: only that one will be if the account qualifies.
    expect(RESET_ACCEPTED_MESSAGE).toMatch(/^If an active account/);
    expect(RESET_ACCEPTED_MESSAGE).not.toMatch(/has been sent|was sent/);
  });
});

describe("recovery never weakens sign-in", () => {
  it("a wrong password still fails, a recovered account signs in only with the new password, and a ValidationError is all an outsider sees", async () => {
    const own = await makeUser("reg", [{ role: "OWNER", outletId: null }]);
    await expect(login(prisma, { email: own.email, password: "Wrong#Pass00" })).rejects.toThrow();
    await expect(login(prisma, { email: own.email, password: GOOD })).resolves.toBeTruthy();
    await expect(completePasswordToken(prisma, { token: "B".repeat(43), password: NEW })).rejects.toBeInstanceOf(ValidationError);
    await expect(completePasswordToken(prisma, { token: "not-a-token", password: NEW })).rejects.toThrow(INVALID_TOKEN_MESSAGE);
  });
});
