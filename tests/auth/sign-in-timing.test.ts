/**
 * Owner-chosen idle sign-out (auth/signInTiming.ts) enforced by auth/session.validateSession, per restaurant.
 * Times are driven through validateSession's `now`, so no test waits.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createSession, hashToken, sessionIdleTimeoutSeconds, validateSession } from "@/server/auth/session";
import { AUTO_LOCK_CHOICES, DEFAULT_IDLE_CEILING_SECONDS, IDLE_SIGN_OUT_CHOICES, effectiveIdleSeconds, idleCeilingSeconds, signInTimingSchema } from "@/server/auth/signInTiming";

const RUN = Date.now().toString(36);
const MIN = 60_000;
let defaultOrg: string, shiftOrg: string, defaultUser: string, shiftUser: string;

async function org(tag: string, sessionIdleMinutes: number | null) {
  const id = (await prisma.organization.create({ data: { name: `Timing ${tag} ${RUN}`, sessionIdleMinutes } })).id;
  const u = await prisma.user.create({ data: { organizationId: id, email: `${tag}-${RUN}@timing.test`, name: tag, passwordHash: "x" } });
  return { id, userId: u.id };
}
/** A session whose last activity was `idleMinutes` before `now`. */
async function idleSession(userId: string, now: Date, idleMinutes: number) {
  const { token } = await createSession(prisma, userId);
  await prisma.session.update({ where: { tokenHash: hashToken(token) }, data: { lastActivityAt: new Date(now.getTime() - idleMinutes * MIN) } });
  return token;
}

beforeAll(async () => {
  ({ id: defaultOrg, userId: defaultUser } = await org("default", null));
  ({ id: shiftOrg, userId: shiftUser } = await org("shift", 720));
});

afterAll(async () => { await prisma.$disconnect(); });

describe("signInTiming rules (pure)", () => {
  it("no choice keeps the deployment default; a choice applies, capped by the deployment ceiling", () => {
    expect(effectiveIdleSeconds(null, 900, {})).toBe(900);
    expect(effectiveIdleSeconds(undefined, 900, {})).toBe(900);
    expect(effectiveIdleSeconds(240, 900, {})).toBe(240 * 60);
    expect(effectiveIdleSeconds(720, 900, {})).toBe(720 * 60);
    expect(effectiveIdleSeconds(720, 900, { SESSION_IDLE_MAX_SECONDS: "3600" })).toBe(3600);
    // A choice shorter than the deployment default is honoured too (an Owner may be stricter).
    expect(effectiveIdleSeconds(15, 43200, {})).toBe(900);
  });

  it("the ceiling defaults to 12 hours and ignores invalid values", () => {
    expect(DEFAULT_IDLE_CEILING_SECONDS).toBe(43200);
    expect(idleCeilingSeconds({})).toBe(43200);
    for (const bad of ["0", "-5", "abc", "1.5", ""]) expect(idleCeilingSeconds({ SESSION_IDLE_MAX_SECONDS: bad })).toBe(43200);
    expect(idleCeilingSeconds({ SESSION_IDLE_MAX_SECONDS: "7200" })).toBe(7200);
  });

  it("only the listed choices are accepted; there is no 'never' for idle sign-out", () => {
    expect(IDLE_SIGN_OUT_CHOICES).toEqual([15, 30, 60, 240, 480, 720]);
    expect(AUTO_LOCK_CHOICES).toEqual([2, 5, 10, 30]);
    expect(signInTimingSchema.safeParse({ sessionIdleMinutes: 720, autoLockMinutes: null }).success).toBe(true);
    expect(signInTimingSchema.safeParse({ sessionIdleMinutes: null, autoLockMinutes: 5 }).success).toBe(true);
    for (const bad of [0, 1, 14, 721, 1440, 99999, 2.5]) expect(signInTimingSchema.safeParse({ sessionIdleMinutes: bad, autoLockMinutes: null }).success, String(bad)).toBe(false);
    for (const bad of [0, 1, 3, 60]) expect(signInTimingSchema.safeParse({ sessionIdleMinutes: null, autoLockMinutes: bad }).success, String(bad)).toBe(false);
    expect(signInTimingSchema.safeParse({ sessionIdleMinutes: 30, autoLockMinutes: null, extra: 1 }).success).toBe(false);
  });
});

describe("validateSession enforces the restaurant's choice", () => {
  const now = new Date();

  it("a restaurant with no choice keeps the deployment default (15 minutes in tests)", async () => {
    expect(sessionIdleTimeoutSeconds()).toBe(15 * 60);
    expect(await validateSession(prisma, await idleSession(defaultUser, now, 14), { now })).not.toBeNull();
    expect(await validateSession(prisma, await idleSession(defaultUser, now, 16), { now })).toBeNull();
  });

  it("a restaurant that chose 12 hours keeps a 4-hour break signed in, and signs out after 12 hours", async () => {
    expect(await validateSession(prisma, await idleSession(shiftUser, now, 16), { now })).not.toBeNull();
    expect(await validateSession(prisma, await idleSession(shiftUser, now, 4 * 60), { now })).not.toBeNull();
    expect(await validateSession(prisma, await idleSession(shiftUser, now, 12 * 60 + 1), { now })).toBeNull();
  });

  it("one restaurant's choice never changes another's", async () => {
    expect(await validateSession(prisma, await idleSession(defaultUser, now, 60), { now })).toBeNull();
    expect(await validateSession(prisma, await idleSession(shiftUser, now, 60), { now })).not.toBeNull();
  });

  it("a changed choice applies to sessions already open (read on every request)", async () => {
    const token = await idleSession(shiftUser, now, 45);
    await prisma.organization.update({ where: { id: shiftOrg }, data: { sessionIdleMinutes: 30 } });
    try {
      expect(await validateSession(prisma, token, { now })).toBeNull();
    } finally {
      await prisma.organization.update({ where: { id: shiftOrg }, data: { sessionIdleMinutes: 720 } });
    }
  });

  it("the deployment ceiling wins over the restaurant's choice", async () => {
    const before = process.env.SESSION_IDLE_MAX_SECONDS;
    process.env.SESSION_IDLE_MAX_SECONDS = String(60 * 60);
    try {
      expect(await validateSession(prisma, await idleSession(shiftUser, now, 59), { now })).not.toBeNull();
      expect(await validateSession(prisma, await idleSession(shiftUser, now, 61), { now })).toBeNull();
    } finally {
      if (before === undefined) delete process.env.SESSION_IDLE_MAX_SECONDS;
      else process.env.SESSION_IDLE_MAX_SECONDS = before;
    }
  });

  it("an idle sign-out is audited with the limit that applied", async () => {
    const token = await idleSession(shiftUser, now, 12 * 60 + 5);
    const sessionId = (await prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } })).id;
    expect(await validateSession(prisma, token, { now })).toBeNull();
    const row = await prisma.auditLog.findFirstOrThrow({ where: { organizationId: shiftOrg, action: "SESSION_EXPIRED", entityId: sessionId } });
    expect(JSON.parse(row.after!)).toEqual({ reason: "idle", idleTimeoutSeconds: 720 * 60 });
  });
});
