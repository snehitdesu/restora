/**
 * One-time account tokens: new-staff SETUP and RESET links (both set a
 * password) and VERIFY_EMAIL links (prove the user receives mail at their
 * sign-in address; they can never set a password).
 *
 * Same scheme as sessions: the raw token is 32 random bytes handed out exactly
 * once; only its SHA-256 is stored. A token is bound to one user, expires, and
 * is consumed atomically (a conditional update on `usedAt IS NULL`), so two
 * concurrent uses cannot both succeed. Issuing a new token for a user retires
 * that user's older unused tokens of the same kind (password or verification).
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import { generateToken, hashToken } from "@/server/auth/session";
import { ValidationError } from "@/server/db/scope";

type Client = PrismaClient | Prisma.TransactionClient;

export type PasswordTokenPurpose = "SETUP" | "RESET" | "VERIFY_EMAIL";
/** The purposes whose token sets a password. */
export const PASSWORD_PURPOSES: readonly PasswordTokenPurpose[] = ["SETUP", "RESET"];
const family = (purpose: PasswordTokenPurpose): readonly PasswordTokenPurpose[] => (purpose === "VERIFY_EMAIL" ? ["VERIFY_EMAIL"] : PASSWORD_PURPOSES);

const HOUR = 60 * 60 * 1000;
export const PASSWORD_TOKEN_TTL_MS: Record<PasswordTokenPurpose, number> = {
  SETUP: 72 * HOUR,
  RESET: 1 * HOUR,
  VERIFY_EMAIL: 24 * HOUR,
};

/** The single message for unknown, expired, used or retired tokens (nothing to distinguish them). */
export const INVALID_TOKEN_MESSAGE = "This link is invalid or has expired. Ask the owner or an administrator for a new one.";

/** Raw tokens are base64url of 32 bytes (43 chars); anything else is rejected before a DB lookup. */
export const RAW_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type IssuedPasswordToken<P extends PasswordTokenPurpose = PasswordTokenPurpose> = { token: string; purpose: P; expiresAt: Date };

export async function issuePasswordToken<P extends PasswordTokenPurpose>(
  db: Client,
  input: { organizationId: string; userId: string; purpose: P; createdById?: string | null },
  now = new Date()
): Promise<IssuedPasswordToken<P>> {
  await retireUserTokens(db, input.userId, now, family(input.purpose));
  const token = generateToken();
  const expiresAt = new Date(now.getTime() + PASSWORD_TOKEN_TTL_MS[input.purpose]);
  await db.passwordToken.create({
    data: { organizationId: input.organizationId, userId: input.userId, purpose: input.purpose, tokenHash: hashToken(token), expiresAt, createdById: input.createdById ?? null },
  });
  return { token, purpose: input.purpose, expiresAt };
}

/**
 * Retire the user's unused tokens (superseded, cancelled, or the password was changed another way). They are marked
 * used so no check anywhere accepts them, and `revokedAt` records that they never set a password. Default: password
 * tokens only. `revokedById` is the person who cancelled them, when a person did.
 */
export async function retireUserTokens(db: Client, userId: string, now = new Date(), purposes: readonly PasswordTokenPurpose[] = PASSWORD_PURPOSES, revokedById: string | null = null): Promise<number> {
  const res = await db.passwordToken.updateMany({ where: { userId, usedAt: null, purpose: { in: [...purposes] } }, data: { usedAt: now, revokedAt: now, revokedById } });
  return res.count;
}

export type PasswordLinkStatus = "PENDING" | "USED" | "EXPIRED" | "REVOKED";

/** What became of a link. A cancelled or superseded link is REVOKED even after its expiry time has passed. */
export function passwordLinkStatus(t: { usedAt: Date | null; revokedAt: Date | null; expiresAt: Date }, now = new Date()): PasswordLinkStatus {
  if (t.revokedAt) return "REVOKED";
  if (t.usedAt) return "USED";
  return t.expiresAt.getTime() <= now.getTime() ? "EXPIRED" : "PENDING";
}

/**
 * Look up a usable token (one of `purposes`, not used, not expired, active
 * user). Throws the uniform error otherwise. Default: tokens that set a password.
 */
export async function findUsablePasswordToken(db: Client, rawToken: string, now = new Date(), purposes: readonly PasswordTokenPurpose[] = PASSWORD_PURPOSES) {
  if (!RAW_TOKEN_PATTERN.test(rawToken)) throw new ValidationError(INVALID_TOKEN_MESSAGE);
  const row = await db.passwordToken.findUnique({ where: { tokenHash: hashToken(rawToken) }, include: { user: true } });
  if (!row || !purposes.includes(row.purpose as PasswordTokenPurpose) || row.usedAt || row.expiresAt.getTime() <= now.getTime() || !row.user.active || row.user.organizationId !== row.organizationId) {
    throw new ValidationError(INVALID_TOKEN_MESSAGE);
  }
  return row;
}

/** Atomically consume a token by id. Fails if it was used or expired in the meantime. */
export async function consumePasswordToken(db: Client, tokenId: string, now = new Date()): Promise<void> {
  const res = await db.passwordToken.updateMany({ where: { id: tokenId, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
  if (res.count !== 1) throw new ValidationError(INVALID_TOKEN_MESSAGE);
}
