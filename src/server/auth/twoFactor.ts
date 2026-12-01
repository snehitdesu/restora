/**
 * Optional two-step sign-in (owner decision 2026-11-30: each person turns it on; Google sign-in is not asked).
 *
 *  - Setup: the person confirms their password (security.manage), RESTORA makes a secret and shows it as a QR code,
 *    and two-step sign-in is on only once a first code from their app is accepted. They get 8 single-use backup codes
 *    for a lost phone, shown once.
 *  - Sign-in: a correct password for someone with it on gives a challenge (5 minutes, 5 tries) instead of a session;
 *    a code from the app (never one already used) or an unused backup code completes it.
 *  - Turning it off needs the password confirmation and a current code or a backup code.
 * The secret is stored encrypted and never shown again after setup.
 */
import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { decryptSecret, encryptSecret } from "@/server/integrations/secrets";
import { newTotpSecret, otpauthUri, verifyTotp } from "@/server/auth/totp";
import { formatRecoveryCode, hashRecoveryCode, newRecoveryCode, normalizeRecoveryCode } from "@/server/auth/recoveryCodes";
import { ForbiddenError, UnauthorizedError, ValidationError } from "@/server/db/scope";

export const BACKUP_CODE_COUNT = 8;
export const CHALLENGE_TTL_MS = 5 * 60_000;
export const CHALLENGE_MAX_ATTEMPTS = 5;
export const CODE_REFUSED_MESSAGE = "That code is not right. Type the six digits your authenticator app shows now, or one of your backup codes.";
export const CHALLENGE_ENDED_MESSAGE = "This sign-in has ended. Enter your email and password again.";

type Meta = { ip?: string; userAgent?: string };

/** A correct password, and this account uses two-step sign-in: a session needs a code as well. */
export class TwoFactorRequiredError extends ForbiddenError {
  constructor(message = "This account uses two-step sign-in.") {
    super(message);
  }
}

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const backupHash = (userId: string, code: string) => hashRecoveryCode(`2fa:${userId}`, code);
const parseHashes = (json: string): string[] => {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
};

async function audit(db: PrismaClient, user: { id: string; organizationId: string }, action: string, after: Record<string, unknown>, meta: Meta = {}) {
  await db.auditLog.create({ data: { organizationId: user.organizationId, actorId: user.id, action, entityType: "User", entityId: user.id, ip: meta.ip, userAgent: meta.userAgent, after: JSON.stringify(after) } });
}

export async function isTwoFactorOn(db: PrismaClient, userId: string): Promise<boolean> {
  // tenant-scope: the signed-in person's own row, keyed by their user id
  const row = await db.twoFactor.findUnique({ where: { userId }, select: { enabledAt: true } });
  return Boolean(row?.enabledAt);
}

export async function twoFactorStatus(db: PrismaClient, userId: string): Promise<{ enabled: boolean; enabledAt: string | null; backupCodesLeft: number }> {
  // tenant-scope: the signed-in person's own row, keyed by their user id
  const row = await db.twoFactor.findUnique({ where: { userId } });
  if (!row?.enabledAt) return { enabled: false, enabledAt: null, backupCodesLeft: 0 };
  return { enabled: true, enabledAt: row.enabledAt.toISOString(), backupCodesLeft: parseHashes(row.backupCodeHashes).length };
}

/** Step 1 of setup: a new secret for the app (a setup that was never confirmed is replaced). */
export async function beginTwoFactorSetup(db: PrismaClient, user: { id: string; organizationId: string; email: string }): Promise<{ secret: string; uri: string }> {
  if (await isTwoFactorOn(db, user.id)) throw new ValidationError("Two-step sign-in is already on. Turn it off first to move it to a new phone.");
  const secret = newTotpSecret();
  const secretEnc = encryptSecret(secret);
  // tenant-scope: the signed-in person's own row, keyed by their user id
  await db.twoFactor.upsert({ where: { userId: user.id }, create: { userId: user.id, organizationId: user.organizationId, secretEnc }, update: { secretEnc, enabledAt: null, lastUsedStep: null, backupCodeHashes: "[]" } });
  return { secret, uri: otpauthUri(secret, user.email) };
}

/** Step 2 of setup: the first code from the app turns it on; the backup codes are returned once. */
export async function confirmTwoFactorSetup(db: PrismaClient, user: { id: string; organizationId: string }, code: string, meta: Meta = {}, now = new Date()): Promise<{ backupCodes: string[] }> {
  // tenant-scope: the signed-in person's own row, keyed by their user id
  const row = await db.twoFactor.findUnique({ where: { userId: user.id } });
  if (!row || row.enabledAt) throw new ValidationError("Start setting up two-step sign-in again.");
  const step = verifyTotp(decryptSecret(row.secretEnc), code, now);
  if (step === null) throw new ValidationError(CODE_REFUSED_MESSAGE);
  const codes = Array.from({ length: BACKUP_CODE_COUNT }, () => newRecoveryCode());
  // tenant-scope: the signed-in person's own row, keyed by their user id
  const done = await db.twoFactor.updateMany({ where: { userId: user.id, enabledAt: null }, data: { enabledAt: now, lastUsedStep: step, backupCodeHashes: JSON.stringify(codes.map((c) => backupHash(user.id, c))) } });
  if (done.count !== 1) throw new ValidationError("Start setting up two-step sign-in again.");
  await audit(db, user, "TWO_FACTOR_ON", { backupCodes: BACKUP_CODE_COUNT }, meta);
  return { backupCodes: codes.map(formatRecoveryCode) };
}

/** A code from the app (never one already used) or an unused backup code. Records the use. */
async function spendCode(db: PrismaClient, userId: string, typed: string, now: Date): Promise<"app" | "backup" | null> {
  // tenant-scope: the person's own row, keyed by their user id
  const row = await db.twoFactor.findUnique({ where: { userId } });
  if (!row?.enabledAt) return null;
  const step = verifyTotp(decryptSecret(row.secretEnc), typed, now, row.lastUsedStep);
  if (step !== null) {
    // tenant-scope: the person's own row; the compare-and-set refuses a second use of the same step
    const r = await db.twoFactor.updateMany({ where: { userId, OR: [{ lastUsedStep: null }, { lastUsedStep: { lt: step } }] }, data: { lastUsedStep: step } });
    return r.count === 1 ? "app" : null;
  }
  const normalized = normalizeRecoveryCode(typed);
  if (!normalized) return null;
  const hashes = parseHashes(row.backupCodeHashes);
  const h = backupHash(userId, normalized);
  if (!hashes.includes(h)) return null;
  // tenant-scope: the person's own row; the compare-and-set refuses a second use of the same backup code
  const r = await db.twoFactor.updateMany({ where: { userId, backupCodeHashes: row.backupCodeHashes }, data: { backupCodeHashes: JSON.stringify(hashes.filter((x) => x !== h)) } });
  return r.count === 1 ? "backup" : null;
}

export async function disableTwoFactor(db: PrismaClient, user: { id: string; organizationId: string }, code: string, meta: Meta = {}, now = new Date()): Promise<void> {
  if (!(await isTwoFactorOn(db, user.id))) throw new ValidationError("Two-step sign-in is not on.");
  const used = await spendCode(db, user.id, code, now);
  if (!used) throw new ValidationError(CODE_REFUSED_MESSAGE);
  // tenant-scope: the signed-in person's own row, keyed by their user id
  await db.twoFactor.delete({ where: { userId: user.id } });
  await audit(db, user, "TWO_FACTOR_OFF", { with: used }, meta);
}

/** After a correct password: a short-lived challenge the browser holds instead of a session. */
export async function createTwoFactorChallenge(db: PrismaClient, user: { id: string; organizationId: string }, now = new Date(), method: "PASSWORD" | "GOOGLE" = "PASSWORD"): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + CHALLENGE_TTL_MS);
  await db.twoFactorChallenge.create({ data: { tokenHash: tokenHash(token), userId: user.id, organizationId: user.organizationId, method, expiresAt, createdAt: now } });
  return { token, expiresAt };
}

/**
 * The second step. Returns the user once a code is accepted; the caller makes the session. A wrong code counts against
 * the challenge; after CHALLENGE_MAX_ATTEMPTS, or once it has expired or been used, the person starts again.
 */
export async function completeTwoFactorChallenge(db: PrismaClient, token: string, code: string, meta: Meta = {}, now = new Date()): Promise<{ userId: string; organizationId: string; method: "app" | "backup"; signInMethod: "PASSWORD" | "GOOGLE" }> {
  // tenant-scope: looked up by the secret token the browser holds; the row names its restaurant
  const ch = await db.twoFactorChallenge.findUnique({ where: { tokenHash: tokenHash(token) } });
  if (!ch || ch.usedAt || ch.expiresAt <= now || ch.attempts >= CHALLENGE_MAX_ATTEMPTS) throw new UnauthorizedError(CHALLENGE_ENDED_MESSAGE);
  const used = await spendCode(db, ch.userId, code, now);
  if (!used) {
    // tenant-scope: the challenge row read above, by its id
    await db.twoFactorChallenge.update({ where: { id: ch.id }, data: { attempts: { increment: 1 } } });
    await audit(db, { id: ch.userId, organizationId: ch.organizationId }, "LOGIN_FAILED", { reason: "two_factor_code" }, meta);
    throw new UnauthorizedError(ch.attempts + 1 >= CHALLENGE_MAX_ATTEMPTS ? CHALLENGE_ENDED_MESSAGE : CODE_REFUSED_MESSAGE);
  }
  // tenant-scope: the challenge row read above, by its id; only the first completion wins
  const claimed = await db.twoFactorChallenge.updateMany({ where: { id: ch.id, usedAt: null }, data: { usedAt: now } });
  if (claimed.count !== 1) throw new UnauthorizedError(CHALLENGE_ENDED_MESSAGE);
  return { userId: ch.userId, organizationId: ch.organizationId, method: used, signInMethod: ch.method === "GOOGLE" ? "GOOGLE" : "PASSWORD" };
}

/** The httpOnly cookie that carries a Google sign-in's challenge to the code step (the browser never sees the token). */
export const TWO_FACTOR_COOKIE = "restora_two_step";

/** Expired challenges are deleted by housekeeping. */
export async function purgeTwoFactorChallenges(db: PrismaClient, now = new Date()): Promise<number> {
  // tenant-scope: system housekeeping across restaurants (expired rows only)
  return (await db.twoFactorChallenge.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 3600_000) } } })).count;
}
