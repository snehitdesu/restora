/**
 * Restaurant-owner sign-up (/signup): request → emailed one-time link → password → one-transaction workspace.
 * Service and the three public routes, against the test database. Email goes to an in-memory mailbox
 * (setSignupMailer); no external service is called.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ set: (n: string, v: string) => void jar.set(n, v), get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined) }),
  headers: async () => new Headers(),
}));

import { prisma } from "@/server/db/client";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { hashToken, validateToken } from "@/server/auth/session";
import { SESSION_COOKIE } from "@/constants/auth";
import { buildAccessContext } from "@/server/auth/context";
import { resetRateLimitStoreForTests } from "@/server/api/rateLimit";
import type { ResendMessage } from "@/server/auth/passwordResetMail";
import {
  checkOwnerSignup, completeOwnerSignup, outletCodeFor, purgeOwnerSignups, requestOwnerSignup, setSignupMailer, signupAvailability,
  SIGNUP_EMAIL_TAKEN_MESSAGE, SIGNUP_LINK_TTL_MS, SIGNUP_RETENTION_MS, SIGNUP_SENT_MESSAGE,
} from "@/server/auth/ownerSignup";
import { POST as requestRoute } from "@/app/api/auth/signup/request/route";
import { POST as checkRoute } from "@/app/api/auth/signup/check/route";
import { POST as completeRoute } from "@/app/api/auth/signup/complete/route";

const RUN = Date.now().toString(36);
const GOOD = "Tandoor!Night77";
const ENV_KEYS = ["RESTORA_SIGNUP_ENABLED", "PUBLIC_BASE_URL", "AHAROS_DESKTOP", "RESEND_API_KEY", "RESEND_FROM", "RESTORA_SIGNUP_DAILY_EMAIL_LIMIT"] as const;
const saved: Record<string, string | undefined> = {};

let mailbox: ResendMessage[] = [];
let mailerFails = false;
let seq = 0;
const email = (tag: string) => `owner-${tag}-${RUN}-${++seq}@signup.test`;
const details = (tag: string, over: Record<string, unknown> = {}) => ({ organizationName: `Spice Route ${tag} ${RUN}`, outletName: "Main branch", ownerName: "Asha Rao", email: email(tag), ...over });
/** The raw token from the newest link email to `to` (the fragment of /signup/complete#token=…). */
const tokenFor = (to: string) => {
  const m = [...mailbox].reverse().find((x) => x.to === to && /#token=/.test(x.text));
  return m ? /#token=([A-Za-z0-9_-]{43})/.exec(m.text)![1] : null;
};
const orgsNamed = (name: string) => prisma.organization.count({ where: { name } });
let ipSeq = 0;
const req = (path: string, body: unknown) =>
  new NextRequest(`http://localhost/api/auth/signup/${path}`, {
    method: "POST",
    headers: { host: "localhost", origin: "http://localhost", "content-type": "application/json", "x-forwarded-for": `10.77.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

beforeAll(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
});
beforeEach(() => {
  process.env.RESTORA_SIGNUP_ENABLED = "true";
  process.env.PUBLIC_BASE_URL = "https://restora.test";
  delete process.env.AHAROS_DESKTOP;
  mailbox = [];
  mailerFails = false;
  jar.clear();
  setSignupMailer(async (m) => {
    if (mailerFails) throw new Error("provider down");
    mailbox.push(m);
  });
  resetRateLimitStoreForTests();
});
afterEach(() => {
  setSignupMailer(null);
  for (const k of ENV_KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  resetRateLimitStoreForTests();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("successful sign-up", () => {
  it("creates exactly one organization, outlet, verified owner, OWNER membership and SIGNUP audit row, and signs the owner in", async () => {
    const d = details("ok");
    const asked = await requestOwnerSignup(prisma, d);
    expect(asked.message).toBe(SIGNUP_SENT_MESSAGE);
    // Nothing active exists before the link is used.
    expect(await prisma.user.count({ where: { email: d.email } })).toBe(0);
    expect(await orgsNamed(d.organizationName)).toBe(0);
    const pending = await prisma.ownerSignup.findFirstOrThrow({ where: { email: d.email } });
    const token = tokenFor(d.email)!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pending.tokenHash).toBe(hashToken(token));
    expect(JSON.stringify(pending)).not.toContain(token); // only the hash is stored
    expect(mailbox.at(-1)!.text).toContain("https://restora.test/signup/complete#token=");

    expect(await checkOwnerSignup(prisma, { token })).toMatchObject({ state: "ready", email: d.email, organizationName: d.organizationName, outletName: "Main branch" });
    const done = await completeOwnerSignup(prisma, { token, password: GOOD });

    const orgs = await prisma.organization.findMany({ where: { name: d.organizationName } });
    expect(orgs).toHaveLength(1);
    const org = orgs[0];
    expect(org).toMatchObject({ currency: "INR", timezone: "Asia/Kolkata" });
    const outlets = await prisma.outlet.findMany({ where: { organizationId: org.id } });
    expect(outlets).toHaveLength(1);
    expect(outlets[0]).toMatchObject({ name: "Main branch", code: "MAINBRANCH", currency: "INR", timezone: "Asia/Kolkata" });
    const users = await prisma.user.findMany({ where: { organizationId: org.id } });
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ email: d.email, name: "Asha Rao", active: true, isSuperAdmin: false });
    expect(users[0].emailVerifiedAt).not.toBeNull();
    expect(await verifyPassword(GOOD, users[0].passwordHash)).toBe(true);
    const memberships = await prisma.membership.findMany({ where: { organizationId: org.id } });
    expect(memberships).toEqual([expect.objectContaining({ userId: users[0].id, role: "OWNER", outletId: null })]);
    const audits = await prisma.auditLog.findMany({ where: { organizationId: org.id, action: "SIGNUP" } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ entityType: "Organization", entityId: org.id, actorId: users[0].id });
    expect(audits[0].after).not.toContain(GOOD);

    // The session belongs to the new owner, and the server builds an org-wide OWNER context from the database.
    expect(await validateToken(prisma, done.session.token)).toBe(users[0].id);
    const ctx = await buildAccessContext(prisma, users[0].id);
    expect(ctx).toMatchObject({ organizationId: org.id, isOrgWide: true, roles: ["OWNER"], isSuperAdmin: false });
    // The pending row keeps no names once used.
    expect(await prisma.ownerSignup.findUniqueOrThrow({ where: { id: pending.id } })).toMatchObject({ organizationName: "", outletName: "", ownerName: "" });
  });

  it("works while other restaurants already exist (unlike the first-run bootstrap)", async () => {
    expect(await prisma.organization.count()).toBeGreaterThan(0);
    const d = details("many");
    await requestOwnerSignup(prisma, d);
    await completeOwnerSignup(prisma, { token: tokenFor(d.email)!, password: GOOD });
    expect(await orgsNamed(d.organizationName)).toBe(1);
  });

  it("the outlet code is chosen by the server", () => {
    expect(outletCodeFor("Main branch")).toBe("MAINBRANCH");
    expect(outletCodeFor("Café Nº 1 — Indiranagar")).toBe("CAFENO1INDIR");
    expect(outletCodeFor("中央店")).toBe("MAIN");
  });
});

describe("nothing active without a valid, verified link", () => {
  it("invalid input is refused and leaves nothing behind", async () => {
    const before = await prisma.ownerSignup.count();
    for (const bad of [details("bad", { email: "not-an-email" }), details("bad", { organizationName: "   " }), details("bad", { outletName: "x".repeat(121) }), details("bad", { ownerName: "<script>" }), { email: email("bad") }]) {
      await expect(requestOwnerSignup(prisma, bad)).rejects.toThrow();
    }
    expect(await prisma.ownerSignup.count()).toBe(before);
    expect(mailbox).toHaveLength(0);
  });

  it("a failed email leaves no pending sign-up, organization or user, and says sign-up is temporarily unavailable (503)", async () => {
    mailerFails = true;
    const d = details("mailfail");
    const res = await requestRoute(req("request", d));
    expect(res.status).toBe(503);
    expect((await res.json()).error.message).toMatch(/temporarily unavailable/);
    expect(await prisma.ownerSignup.count({ where: { email: d.email } })).toBe(0);
    expect(await prisma.user.count({ where: { email: d.email } })).toBe(0);
    expect(await orgsNamed(d.organizationName)).toBe(0);
  });

  it("no email set up on the site: 503 before anything is stored", async () => {
    setSignupMailer(null);
    delete process.env.RESEND_API_KEY;
    delete process.env.RESEND_FROM;
    expect(signupAvailability()).toBe("unavailable");
    const d = details("noemail");
    expect((await requestRoute(req("request", d))).status).toBe(503);
    expect(await prisma.ownerSignup.count({ where: { email: d.email } })).toBe(0);
  });

  it("an unverified address (link never opened) has no account and cannot sign in", async () => {
    const d = details("unverified");
    await requestOwnerSignup(prisma, d);
    expect(await prisma.user.findUnique({ where: { email: d.email } })).toBeNull();
  });

  it("an expired link is reported as expired and creates nothing", async () => {
    const d = details("expired");
    const t0 = new Date(Date.now() - SIGNUP_LINK_TTL_MS - 60_000);
    await requestOwnerSignup(prisma, d, {}, t0);
    const token = tokenFor(d.email)!;
    expect((await checkOwnerSignup(prisma, { token })).state).toBe("expired");
    await expect(completeOwnerSignup(prisma, { token, password: GOOD })).rejects.toMatchObject({ name: "SignupLinkError", details: { state: "expired" } });
    expect(await orgsNamed(d.organizationName)).toBe(0);
  });

  it("a used link cannot be used again; an unknown or malformed token is invalid", async () => {
    const d = details("reuse");
    await requestOwnerSignup(prisma, d);
    const token = tokenFor(d.email)!;
    await completeOwnerSignup(prisma, { token, password: GOOD });
    expect((await checkOwnerSignup(prisma, { token })).state).toBe("used");
    await expect(completeOwnerSignup(prisma, { token, password: "Another!Pass99" })).rejects.toMatchObject({ details: { state: "used" } });
    expect(await orgsNamed(d.organizationName)).toBe(1);
    expect((await checkOwnerSignup(prisma, { token: "A".repeat(43) })).state).toBe("invalid");
    expect((await checkOwnerSignup(prisma, { token: "short" })).state).toBe("invalid");
  });

  it("asking again replaces the earlier link: only the newest works", async () => {
    const d = details("resend");
    await requestOwnerSignup(prisma, d);
    const first = tokenFor(d.email)!;
    await requestOwnerSignup(prisma, d);
    const second = tokenFor(d.email)!;
    expect(second).not.toBe(first);
    expect((await checkOwnerSignup(prisma, { token: first })).state).toBe("invalid");
    expect((await checkOwnerSignup(prisma, { token: second })).state).toBe("ready");
  });
});

describe("existing accounts are not disclosed", () => {
  it("an already-registered email gets the same answer, no link and no pending row; the mailbox owner is told to sign in", async () => {
    const owner = await prisma.organization.create({ data: { name: `Existing ${RUN}` } });
    const taken = email("taken");
    await prisma.user.create({ data: { organizationId: owner.id, email: taken, name: "Ravi", passwordHash: await hashPassword(GOOD) } });
    const fresh = details("fresh");
    const a = await requestRoute(req("request", details("taken", { email: taken.toUpperCase() })));
    const b = await requestRoute(req("request", fresh));
    expect(a.status).toBe(202);
    expect(b.status).toBe(202);
    expect(await a.json()).toEqual(await b.json());
    expect(await prisma.ownerSignup.count({ where: { email: taken } })).toBe(0);
    const notice = mailbox.find((m) => m.to === taken)!;
    expect(notice.subject).toMatch(/already have a RESTORA account/);
    expect(notice.text).not.toMatch(/#token=/);
  });

  it("an address registered after the link was sent: completion is refused (409) and creates nothing", async () => {
    const d = details("race");
    await requestOwnerSignup(prisma, d);
    const token = tokenFor(d.email)!;
    const other = await prisma.organization.create({ data: { name: `Raced ${RUN}` } });
    await prisma.user.create({ data: { organizationId: other.id, email: d.email, name: "Someone", passwordHash: await hashPassword(GOOD) } });
    await expect(completeOwnerSignup(prisma, { token, password: GOOD })).rejects.toThrow(SIGNUP_EMAIL_TAKEN_MESSAGE);
    expect(await orgsNamed(d.organizationName)).toBe(0);
    expect(await prisma.user.count({ where: { email: d.email } })).toBe(1);
  });
});

describe("retries and simultaneous completion", () => {
  it("two completions of the same link at once create one workspace and one membership", async () => {
    const d = details("concurrent");
    await requestOwnerSignup(prisma, d);
    const token = tokenFor(d.email)!;
    const results = await Promise.allSettled([completeOwnerSignup(prisma, { token, password: GOOD }), completeOwnerSignup(prisma, { token, password: GOOD })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const orgs = await prisma.organization.findMany({ where: { name: d.organizationName }, select: { id: true } });
    expect(orgs).toHaveLength(1);
    expect(await prisma.membership.count({ where: { organizationId: orgs[0].id } })).toBe(1);
    expect(await prisma.user.count({ where: { email: d.email } })).toBe(1);
  });

  it("a weak password is refused without using up the link", async () => {
    const d = details("weak");
    await requestOwnerSignup(prisma, d);
    const token = tokenFor(d.email)!;
    await expect(completeOwnerSignup(prisma, { token, password: "short1" })).rejects.toMatchObject({ name: "ValidationError" });
    await expect(completeOwnerSignup(prisma, { token, password: "password1234" })).rejects.toThrow();
    expect((await checkOwnerSignup(prisma, { token })).state).toBe("ready");
    await completeOwnerSignup(prisma, { token, password: GOOD });
    expect(await orgsNamed(d.organizationName)).toBe(1);
  });
});

describe("the public request cannot choose ids or roles", () => {
  it("organizationId, userId, role or outletCode in the request is refused (strict input)", async () => {
    const someOrg = await prisma.organization.findFirstOrThrow();
    for (const extra of [{ organizationId: someOrg.id }, { userId: "u1" }, { role: "SUPER_ADMIN" }, { outletCode: "HQ" }, { isSuperAdmin: true }]) {
      const d = details("extra", extra);
      const res = await requestRoute(req("request", d));
      expect(res.status).toBe(422);
      expect(await prisma.ownerSignup.count({ where: { email: d.email } })).toBe(0);
    }
    const d = details("extra-complete");
    await requestOwnerSignup(prisma, d);
    await expect(completeOwnerSignup(prisma, { token: tokenFor(d.email)!, password: GOOD, organizationId: someOrg.id, role: "OWNER" })).rejects.toThrow();
    expect(await orgsNamed(d.organizationName)).toBe(0);
  });
});

describe("operator switch", () => {
  it("closed by default; closed on RESTORA Desktop; when closed every step refuses", async () => {
    delete process.env.RESTORA_SIGNUP_ENABLED;
    expect(signupAvailability()).toBe("closed");
    process.env.RESTORA_SIGNUP_ENABLED = "true";
    process.env.AHAROS_DESKTOP = "1";
    expect(signupAvailability()).toBe("closed");
    delete process.env.AHAROS_DESKTOP;
    expect(signupAvailability()).toBe("open");

    const d = details("closed");
    await requestOwnerSignup(prisma, d);
    const token = tokenFor(d.email)!;
    process.env.RESTORA_SIGNUP_ENABLED = "false";
    const refused = await requestRoute(req("request", details("closed2")));
    expect(refused.status).toBe(403);
    expect((await (await checkRoute(req("check", { token }))).json()).data.state).toBe("closed");
    const done = await completeRoute(req("complete", { token, password: GOOD }));
    expect(done.status).toBe(422);
    expect((await done.json()).error.details).toEqual({ state: "closed" });
    expect(await orgsNamed(d.organizationName)).toBe(0);
  });
});

describe("HTTP routes", () => {
  it("full flow over HTTP: 202, link state, 201 with a session cookie for the new owner", async () => {
    const d = details("http");
    expect((await requestRoute(req("request", d))).status).toBe(202);
    const token = tokenFor(d.email)!;
    expect((await (await checkRoute(req("check", { token }))).json()).data).toMatchObject({ state: "ready", email: d.email });
    const res = await completeRoute(req("complete", { token, password: GOOD }));
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ user: { name: "Asha Rao", email: d.email }, next: "/dashboard", starter: null });
    const sessionUser = await validateToken(prisma, jar.get(SESSION_COOKIE)!);
    expect(sessionUser).toBe((await prisma.user.findUniqueOrThrow({ where: { email: d.email } })).id);
  });

  it("cross-origin and oversized requests are refused", async () => {
    const cross = new NextRequest("http://localhost/api/auth/signup/request", { method: "POST", headers: { host: "localhost", origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify(details("cross")) });
    expect((await requestRoute(cross)).status).toBe(403);
    expect((await requestRoute(req("request", JSON.stringify({ ...details("big"), organizationName: "x".repeat(5_000) })))).status).toBe(422);
  });

  it("rate limits: three requests per email per hour, then 429 with Retry-After", async () => {
    const d = details("limit");
    for (let i = 0; i < 3; i++) expect((await requestRoute(req("request", d))).status).toBe(202);
    const limited = await requestRoute(req("request", d));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("rate limits per IP too, whatever the email", async () => {
    const fixed = (body: unknown) => new NextRequest("http://localhost/api/auth/signup/request", { method: "POST", headers: { host: "localhost", origin: "http://localhost", "x-forwarded-for": "10.99.0.1" }, body: JSON.stringify(body) });
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await requestRoute(fixed(details(`ip${i}`)))).status);
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(202));
    expect(statuses[10]).toBe(429);
  });
});

describe("housekeeping", () => {
  it("deletes sign-up requests a week after they expired, used or not, and keeps recent ones", async () => {
    const d = details("old");
    const longAgo = new Date(Date.now() - SIGNUP_LINK_TTL_MS - SIGNUP_RETENTION_MS - 60_000);
    await requestOwnerSignup(prisma, d, {}, longAgo);
    const recent = details("recent");
    await requestOwnerSignup(prisma, recent);
    await purgeOwnerSignups(prisma);
    expect(await prisma.ownerSignup.count({ where: { email: d.email } })).toBe(0);
    expect(await prisma.ownerSignup.count({ where: { email: recent.email } })).toBe(1);
  });
});

describe("site-wide daily email limit (the host's email quota is shared with password resets)", () => {
  it("stops sending sign-up email for the day once the site limit is reached, from any address or IP", async () => {
    process.env.RESTORA_SIGNUP_DAILY_EMAIL_LIMIT = "2";
    for (const tag of ["site1", "site2"]) expect((await requestRoute(req("request", details(tag)))).status).toBe(202);
    const third = await requestRoute(req("request", details("site3")));
    expect(third.status).toBe(429);
    expect(Number(third.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(mailbox).toHaveLength(2);
  });
});
