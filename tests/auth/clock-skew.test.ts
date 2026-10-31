/**
 * Clock skew (WS10-08 / A-17). Sessions, idle lockouts and step-up grants compare stored timestamps to a `now`
 * the caller can inject. Absolute expiry and idle timeout **revoke** the row the first time they are observed, so
 * a clock that later steps backwards cannot revive them. A reauth grant that has been observed expired is wiped
 * the same way.
 *
 * PIN lockouts (`lockedUntil`) are conservative under a backwards step (they last longer). PIN approval expiry is
 * compared at consume time inside the acting transaction; a rolled-back observation is not durable — see
 * docs/staff-pin-login.md (offline trust limits).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createSession, hashToken, validateSession, sessionIdleTimeoutSeconds, sessionTtlSeconds } from "@/server/auth/session";
import { grantReauth, hasFreshAuth, requireFreshAuth, ReauthRequiredError } from "@/server/auth/reauth";
import type { ActiveSession } from "@/server/auth/session";
import { hashPassword } from "@/server/auth/password";

const RUN = Date.now().toString(36);
const PW = "Clock#Skew42";
let userId: string;
let orgId: string;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Clock ${RUN}` } })).id;
  const u = await prisma.user.create({ data: { organizationId: orgId, email: `clock-${RUN}@c.test`, name: "Clock", passwordHash: await hashPassword(PW) } });
  userId = u.id;
  await prisma.membership.create({ data: { organizationId: orgId, userId, outletId: null, role: "OWNER" } });
});
afterAll(async () => { await prisma.$disconnect(); });

const row = (token: string) => prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } });

describe("absolute session expiry", () => {
  it("the first observation past expiresAt revokes the row; a later backwards clock cannot revive it", async () => {
    const t0 = new Date("2026-06-01T10:00:00Z");
    const { token, sessionId } = await createSession(prisma, userId);
    const ttlMs = sessionTtlSeconds() * 1000;
    // Force a known expiry so the test does not depend on env overrides.
    await prisma.session.update({ where: { id: sessionId }, data: { expiresAt: new Date(t0.getTime() + ttlMs), lastActivityAt: t0, createdAt: t0 } });

    expect(await validateSession(prisma, token, { now: t0, activity: true })).not.toBeNull();

    const past = new Date(t0.getTime() + ttlMs + 1_000);
    expect(await validateSession(prisma, token, { now: past, activity: true })).toBeNull();
    const after = await row(token);
    expect(after.revokedAt).not.toBeNull();
    expect(after.reauthScope).toBeNull();

    // Clock steps back to before expiry: still dead.
    expect(await validateSession(prisma, token, { now: t0, activity: true })).toBeNull();
    expect((await row(token)).revokedAt!.getTime()).toBe(after.revokedAt!.getTime());
  });
});

describe("idle timeout", () => {
  it("the first idle observation revokes; a backwards step does not reopen it", async () => {
    const t0 = new Date("2026-06-01T12:00:00Z");
    const { token, sessionId } = await createSession(prisma, userId);
    await prisma.session.update({ where: { id: sessionId }, data: { lastActivityAt: t0, createdAt: t0, expiresAt: new Date(t0.getTime() + 7 * 86400_000) } });

    const idleAt = new Date(t0.getTime() + sessionIdleTimeoutSeconds() * 1000);
    expect(await validateSession(prisma, token, { now: idleAt, activity: true })).toBeNull();
    expect((await row(token)).revokedAt).not.toBeNull();
    expect(await validateSession(prisma, token, { now: t0, activity: true })).toBeNull();
  });
});

describe("step-up grant", () => {
  it("an expired grant is wiped on observation; a backwards clock cannot spend it", async () => {
    const t0 = new Date("2026-06-01T14:00:00Z");
    const { token, sessionId } = await createSession(prisma, userId);
    const session = { id: sessionId, userId, reauthScope: null as string | null, reauthExpiresAt: null as Date | null };
    await grantReauth(prisma, session, { password: PW, scope: "payment.refund" }, {}, t0);
    const live = await row(token);
    expect(hasFreshAuth(live, "payment.refund", new Date(t0.getTime() + 60_000))).toBe(true);

    const expiredAt = new Date(live.reauthExpiresAt!.getTime() + 1_000);
    const asSession = (s: { id: string; reauthScope: string | null; reauthExpiresAt: Date | null }): ActiveSession => ({ id: s.id, userId, reauthScope: s.reauthScope, reauthExpiresAt: s.reauthExpiresAt });
    await expect(requireFreshAuth(prisma, { session: asSession(live), organizationId: orgId }, "payment.refund", {}, expiredAt)).rejects.toBeInstanceOf(ReauthRequiredError);
    const wiped = await row(token);
    expect(wiped.reauthScope).toBeNull();
    expect(wiped.reauthExpiresAt).toBeNull();

    // Clock steps back into the original window: still no grant.
    expect(hasFreshAuth(wiped, "payment.refund", t0)).toBe(false);
    await expect(requireFreshAuth(prisma, { session: asSession(wiped), organizationId: orgId }, "payment.refund", {}, t0)).rejects.toBeInstanceOf(ReauthRequiredError);
  });
});
