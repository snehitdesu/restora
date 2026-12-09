/**
 * Optional two-step sign-in (must-do, security; owner decision 2026-11-30).
 *  - nothing changes for someone who has not turned it on;
 *  - setup is on only after a first code from the app; 8 backup codes are shown once;
 *  - a correct password then gives a challenge, not a session; a code completes it, never the same code twice;
 *  - a backup code works once; 5 wrong codes or 5 minutes end the challenge;
 *  - signing in without a second step (desktop linking by password) is refused for that account;
 *  - turning it off needs a code; the audit log records on, off and the method used at sign-in.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { hashPassword } from "@/server/auth/password";
import { completeSignInWithCode, loginWithPassword, signInWithPassword } from "@/server/auth/login";
import { base32Decode, hotp, totpStep } from "@/server/auth/totp";
import { beginTwoFactorSetup, CHALLENGE_MAX_ATTEMPTS, confirmTwoFactorSetup, disableTwoFactor, twoFactorStatus, TwoFactorRequiredError } from "@/server/auth/twoFactor";

const RUN = Date.now().toString(36);
const PASSWORD = "correct horse battery staple 42";
let org: string;
let seq = 0;

async function person() {
  const email = `tf-${RUN}-${++seq}@example.test`;
  const u = await prisma.user.create({ data: { organizationId: org, email, name: `Owner ${seq}`, passwordHash: await hashPassword(PASSWORD) } });
  return { id: u.id, organizationId: org, email };
}
const codeAt = (secret: string, at: Date) => hotp(base32Decode(secret), totpStep(at));

/** A person with two-step sign-in on; `now` is when setup happened. */
async function withTwoFactor(now = new Date()) {
  const u = await person();
  const { secret } = await beginTwoFactorSetup(prisma, u);
  const { backupCodes } = await confirmTwoFactorSetup(prisma, u, codeAt(secret, now), {}, now);
  return { ...u, secret, backupCodes };
}

beforeAll(async () => {
  org = (await prisma.organization.create({ data: { name: `Two-step ${RUN}` } })).id;
});

describe("someone who has not turned it on", () => {
  it("signs in with the password alone, as before", async () => {
    const u = await person();
    const r = await signInWithPassword(prisma, { email: u.email, password: PASSWORD });
    expect("session" in r && r.session.token).toBeTruthy();
    expect(await twoFactorStatus(prisma, u.id)).toEqual({ enabled: false, enabledAt: null, backupCodesLeft: 0 });
  });
});

describe("turning it on", () => {
  it("is not on until a first code from the app is accepted", async () => {
    const u = await person();
    const { secret, uri } = await beginTwoFactorSetup(prisma, u);
    expect(uri).toContain(`secret=${secret}`);
    expect((await twoFactorStatus(prisma, u.id)).enabled).toBe(false);
    await expect(confirmTwoFactorSetup(prisma, u, "000000")).rejects.toThrow(/not right/);
    const { backupCodes } = await confirmTwoFactorSetup(prisma, u, codeAt(secret, new Date()));
    expect(backupCodes).toHaveLength(8);
    expect(new Set(backupCodes).size).toBe(8);
    expect(await twoFactorStatus(prisma, u.id)).toMatchObject({ enabled: true, backupCodesLeft: 8 });
    const row = await prisma.twoFactor.findUniqueOrThrow({ where: { userId: u.id } });
    expect(row.secretEnc).not.toContain(secret);
    expect(await prisma.auditLog.count({ where: { entityId: u.id, action: "TWO_FACTOR_ON" } })).toBe(1);
  });
});

describe("signing in with it on", () => {
  it("a correct password gives a challenge, not a session; the app's code completes it", async () => {
    const t0 = new Date(Date.now() - 120_000);
    const u = await withTwoFactor(t0);
    const sessionsBefore = await prisma.session.count({ where: { userId: u.id } });
    const r = await signInWithPassword(prisma, { email: u.email, password: PASSWORD });
    expect("twoFactor" in r).toBe(true);
    expect(await prisma.session.count({ where: { userId: u.id } })).toBe(sessionsBefore);
    const token = (r as { twoFactor: { token: string } }).twoFactor.token;
    const done = await completeSignInWithCode(prisma, { token, code: codeAt(u.secret, new Date()) });
    expect(done.user.id).toBe(u.id);
    const login = await prisma.auditLog.findFirstOrThrow({ where: { entityId: u.id, action: "LOGIN" }, orderBy: { createdAt: "desc" } });
    expect(JSON.parse(login.after ?? "{}")).toMatchObject({ twoFactor: "app" });
  });

  it("the same code is never accepted twice, and a used challenge cannot be used again", async () => {
    const u = await withTwoFactor(new Date(Date.now() - 120_000));
    const code = codeAt(u.secret, new Date());
    const first = await signInWithPassword(prisma, { email: u.email, password: PASSWORD });
    const t1 = (first as { twoFactor: { token: string } }).twoFactor.token;
    await completeSignInWithCode(prisma, { token: t1, code });
    await expect(completeSignInWithCode(prisma, { token: t1, code })).rejects.toThrow(/has ended/);
    const second = await signInWithPassword(prisma, { email: u.email, password: PASSWORD });
    await expect(completeSignInWithCode(prisma, { token: (second as { twoFactor: { token: string } }).twoFactor.token, code })).rejects.toThrow(/not right/);
  });

  it("a backup code works once", async () => {
    const u = await withTwoFactor(new Date(Date.now() - 120_000));
    const backup = u.backupCodes[3];
    const a = await signInWithPassword(prisma, { email: u.email, password: PASSWORD });
    await completeSignInWithCode(prisma, { token: (a as { twoFactor: { token: string } }).twoFactor.token, code: backup.toLowerCase() });
    expect((await twoFactorStatus(prisma, u.id)).backupCodesLeft).toBe(7);
    const b = await signInWithPassword(prisma, { email: u.email, password: PASSWORD });
    await expect(completeSignInWithCode(prisma, { token: (b as { twoFactor: { token: string } }).twoFactor.token, code: backup })).rejects.toThrow(/not right/);
  });

  it("five wrong codes end the challenge, even for a right code after them", async () => {
    const u = await withTwoFactor(new Date(Date.now() - 120_000));
    const r = await signInWithPassword(prisma, { email: u.email, password: PASSWORD });
    const token = (r as { twoFactor: { token: string } }).twoFactor.token;
    for (let i = 0; i < CHALLENGE_MAX_ATTEMPTS; i++) await expect(completeSignInWithCode(prisma, { token, code: "000000" })).rejects.toThrow();
    await expect(completeSignInWithCode(prisma, { token, code: codeAt(u.secret, new Date()) })).rejects.toThrow(/has ended/);
    expect(await prisma.auditLog.count({ where: { entityId: u.id, action: "LOGIN_FAILED" } })).toBe(CHALLENGE_MAX_ATTEMPTS);
  });

  it("an expired challenge is refused", async () => {
    const u = await withTwoFactor(new Date(Date.now() - 120_000));
    const r = await signInWithPassword(prisma, { email: u.email, password: PASSWORD });
    const token = (r as { twoFactor: { token: string } }).twoFactor.token;
    await prisma.twoFactorChallenge.updateMany({ where: { userId: u.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await expect(completeSignInWithCode(prisma, { token, code: codeAt(u.secret, new Date()) })).rejects.toThrow(/has ended/);
  });

  it("a wrong password still says only that the email or password is wrong", async () => {
    const u = await withTwoFactor();
    await expect(signInWithPassword(prisma, { email: u.email, password: "wrong password here" })).rejects.toThrow(/Invalid email or password/);
  });

  it("signing in without a second step (desktop linking by password) is refused for that account", async () => {
    const u = await withTwoFactor();
    await expect(loginWithPassword(prisma, { email: u.email, password: PASSWORD })).rejects.toBeInstanceOf(TwoFactorRequiredError);
  });
});

describe("turning it off", () => {
  it("needs a current code or a backup code", async () => {
    const u = await withTwoFactor(new Date(Date.now() - 120_000));
    await expect(disableTwoFactor(prisma, u, "000000")).rejects.toThrow(/not right/);
    await disableTwoFactor(prisma, u, u.backupCodes[0]);
    expect((await twoFactorStatus(prisma, u.id)).enabled).toBe(false);
    const r = await signInWithPassword(prisma, { email: u.email, password: PASSWORD });
    expect("session" in r).toBe(true);
    expect(await prisma.auditLog.count({ where: { entityId: u.id, action: "TWO_FACTOR_OFF" } })).toBe(1);
  });
});
