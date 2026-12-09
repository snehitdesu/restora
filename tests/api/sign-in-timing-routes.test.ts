/**
 * Settings -> Security over HTTP: GET / PATCH /api/master/organization/sign-in-timing (Owner only, password step-up,
 * audited, only the listed choices) and the counter's auto-lock minutes on GET /api/auth/pin/terminal.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { hashPassword } from "@/server/auth/password";
import { createSession, hashToken } from "@/server/auth/session";
import { SESSION_COOKIE, TERMINAL_COOKIE } from "@/constants/auth";
import * as Master from "@/app/api/master/[[...path]]/route";
import * as Pin from "@/app/api/auth/pin/[[...path]]/route";
import { POST as reauthRoute } from "@/app/api/auth/reauth/route";
import { call, sessionFor } from "./routeSupport";

const RUN = Date.now().toString(36);
const PW = "Timing#Owner42";
const PATH = "organization/sign-in-timing";
let orgId: string, outletA: string, ownerToken: string, ownerId: string;
const s: Record<string, string> = {};

async function reauth(token: string) {
  const res = await reauthRoute(new NextRequest("http://localhost/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: PW, scope: "settings.manage" }), headers: { host: "localhost", origin: "http://localhost", "x-forwarded-for": "10.7.0.1", cookie: `${SESSION_COOKIE}=${token}` } }));
  expect(res.status).toBe(200);
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Timing API ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TMA${RUN}`, name: "A", timezone: "Asia/Kolkata" } })).id;
  ownerId = (await prisma.user.create({ data: { organizationId: orgId, email: `owner-${RUN}@timing.test`, name: "Owner", passwordHash: await hashPassword(PW) } })).id;
  await prisma.membership.create({ data: { organizationId: orgId, userId: ownerId, outletId: null, role: "OWNER" } });
  ownerToken = (await createSession(prisma, ownerId)).token;
  s.ADMIN = await sessionFor(orgId, "ADMIN", null);
  s.AREA_MANAGER = await sessionFor(orgId, "AREA_MANAGER", null);
  s.MANAGER = await sessionFor(orgId, "MANAGER", outletA);
  s.CASHIER = await sessionFor(orgId, "CASHIER", outletA);
  s.FOREIGN_OWNER = await sessionFor((await prisma.organization.create({ data: { name: `Timing other ${RUN}` } })).id, "OWNER", null);
});

afterAll(async () => { await prisma.$disconnect(); });

describe("sign-in timing settings", () => {
  it("the Owner reads the defaults: no choice, deployment default 15 minutes, 12-hour ceiling, the listed choices", async () => {
    const r = await call(Master, "GET", PATH, { session: ownerToken });
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({
      sessionIdleMinutes: null, autoLockMinutes: null, effectiveIdleMinutes: 15, deploymentDefaultIdleMinutes: 15, ceilingIdleMinutes: 720,
      choices: { sessionIdleMinutes: [15, 30, 60, 240, 480, 720], autoLockMinutes: [2, 5, 10, 30] },
    });
  });

  it("changing them needs the Owner's password first; nothing changes without it", async () => {
    const r = await call(Master, "PATCH", PATH, { session: ownerToken, body: { sessionIdleMinutes: 720, autoLockMinutes: 5 } });
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("ReauthRequiredError");
    expect(await prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { sessionIdleMinutes: true, autoLockMinutes: true } })).toEqual({ sessionIdleMinutes: null, autoLockMinutes: null });
  });

  it("after the password, the Owner sets 12 hours and a 5-minute counter lock; the change is audited", async () => {
    await reauth(ownerToken);
    const r = await call(Master, "PATCH", PATH, { session: ownerToken, body: { sessionIdleMinutes: 720, autoLockMinutes: 5 } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.data).toMatchObject({ sessionIdleMinutes: 720, autoLockMinutes: 5, effectiveIdleMinutes: 720 });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: orgId, entityType: "OrganizationSignInTiming" }, orderBy: { createdAt: "desc" } });
    expect(audit.actorId).toBe(ownerId);
    expect(JSON.parse(audit.before!)).toEqual({ sessionIdleMinutes: null, autoLockMinutes: null });
    expect(JSON.parse(audit.after!)).toEqual({ sessionIdleMinutes: 720, autoLockMinutes: 5 });
  });

  it("values outside the listed choices are refused (422) and change nothing", async () => {
    await reauth(ownerToken);
    for (const body of [{ sessionIdleMinutes: 99999, autoLockMinutes: null }, { sessionIdleMinutes: 720, autoLockMinutes: 1 }, { sessionIdleMinutes: 720 }, { sessionIdleMinutes: 720, autoLockMinutes: null, extra: true }]) {
      const r = await call(Master, "PATCH", PATH, { session: ownerToken, body });
      expect(r.status, JSON.stringify(body)).toBe(422);
    }
    expect(await prisma.organization.findUniqueOrThrow({ where: { id: orgId }, select: { sessionIdleMinutes: true, autoLockMinutes: true } })).toEqual({ sessionIdleMinutes: 720, autoLockMinutes: 5 });
  });

  it("null puts both back: the deployment default and never lock", async () => {
    await reauth(ownerToken);
    const r = await call(Master, "PATCH", PATH, { session: ownerToken, body: { sessionIdleMinutes: null, autoLockMinutes: null } });
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ sessionIdleMinutes: null, autoLockMinutes: null, effectiveIdleMinutes: 15 });
  });

  it.each(["ADMIN", "AREA_MANAGER", "MANAGER", "CASHIER"])("%s may neither read nor change them (403)", async (role) => {
    expect((await call(Master, "GET", PATH, { session: s[role] })).status).toBe(403);
    expect((await call(Master, "PATCH", PATH, { session: s[role], body: { sessionIdleMinutes: 720, autoLockMinutes: null } })).status).toBe(403);
  });

  it("no session → 401; another organization's Owner only ever sees their own organization", async () => {
    expect((await call(Master, "GET", PATH, {})).status).toBe(401);
    const r = await call(Master, "GET", PATH, { session: s.FOREIGN_OWNER });
    expect(r.status).toBe(200);
    expect(r.json.data.sessionIdleMinutes).toBeNull();
  });
});

describe("the counter learns its auto-lock minutes", () => {
  const TERMINAL = `timing-counter-${RUN}`;
  const terminalCheck = async (cookie?: string) => {
    const req = new NextRequest("http://localhost/api/auth/pin/terminal", { method: "GET", headers: { host: "localhost", "x-forwarded-for": "10.7.1.1", ...(cookie ? { cookie: `${TERMINAL_COOKIE}=${cookie}` } : {}) } });
    const res = await (Pin as unknown as Record<string, (r: NextRequest, c: { params: Promise<{ path?: string[] }> }) => Promise<Response>>).GET(req, { params: Promise.resolve({ path: ["terminal"] }) });
    return (await res.json()).data;
  };

  beforeAll(async () => {
    await prisma.terminal.create({ data: { organizationId: orgId, outletId: outletA, name: "Counter", tokenHash: hashToken(TERMINAL), enrolledById: ownerId } });
  });

  it("an enrolled counter gets the Owner's choice; null means never", async () => {
    expect((await terminalCheck(TERMINAL)).terminal.autoLockMinutes).toBeNull();
    await prisma.organization.update({ where: { id: orgId }, data: { autoLockMinutes: 10 } });
    expect((await terminalCheck(TERMINAL)).terminal.autoLockMinutes).toBe(10);
  });

  it("a browser that is not a counter learns nothing", async () => {
    expect((await terminalCheck()).terminal).toBeNull();
    expect((await terminalCheck(`nope-${RUN}`)).terminal).toBeNull();
  });
});
