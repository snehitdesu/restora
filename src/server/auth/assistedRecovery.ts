/**
 * Support-authorized Owner recovery: the way back in for an Owner who forgot
 * the password and has no recovery codes, no working email and no second
 * owner (for example an installation that predates recovery codes).
 *
 * It takes two parties, and neither can do it alone:
 *
 *  1. At the sign-in screen the Owner asks for a recovery request. The app
 *     stores a random 128-bit nonce for that account and shows it as a
 *     REQUEST CODE. Asking changes nothing about the account.
 *  2. The Owner gives the request code to RESTORA support. Support checks out
 *     of band that the person is the restaurant's owner, then signs
 *     (nonce, owner email, expiry) with the support key, which is kept
 *     offline (scripts/owner-recovery/authorize.mjs). The result is the
 *     AUTHORIZATION CODE.
 *  3. The Owner enters the authorization code and a new password. The app
 *     verifies the Ed25519 signature against the public key compiled into it
 *     (ownerRecoveryKey.ts) and checks that it is for this request, this
 *     account's email and not expired. Only then is the password replaced.
 *
 * What that gives:
 *  - Not an open reset endpoint: without a signature from the support key the
 *    request is inert, and the key is not in the app, the database or the
 *    deployment. A copied database or a person at the computer gains nothing.
 *  - An authorization works for one request of one account in one
 *    installation (the nonce exists only in that database), once, until it
 *    expires. Wrong codes are rate limited and audited but never close a
 *    request, and a new request never cancels an older one: otherwise anyone
 *    who knows the owner's email could keep the owner locked out. A 512-bit
 *    signature leaves nothing to guess.
 *  - Nothing else is touched: same organization, same user row, same data.
 *    Only the password hash changes; every session and outstanding password
 *    link is revoked, and old recovery codes are deleted (their whereabouts
 *    are unknown; the owner generates a new set after signing in).
 *  - Every step is in the append-only audit log (OWNER_RECOVERY_REQUESTED,
 *    OWNER_RECOVERY_FAILED, OWNER_RECOVERY_COMPLETED), and a verified address
 *    is told when a request is made and when the password changes.
 *  - No account enumeration: an unknown email gets a request code that looks
 *    the same and can never be authorized, and every failure reads the same.
 */
import { createHash, createPublicKey, randomBytes, verify as verifySignature } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { PASSWORD_MAX_BYTES } from "@/constants/password";
import { ValidationError } from "@/server/db/scope";
import { log } from "@/server/observability/log";
import { hashPassword } from "@/server/auth/password";
import { retireUserTokens } from "@/server/auth/passwordTokens";
import { isRecoveryEligible } from "@/server/auth/recoveryCodes";
import { assertPasswordPolicy } from "@/server/auth/account";
import { runInTx } from "@/server/services/_workflow";
import { runAfterResponse } from "@/server/api/afterResponse";
import { deliverSecurityNotice, noticePlan, passwordChangedMessage, recoveryRequestedMessage, type NoticeOutcome } from "@/server/auth/securityMail";
import { OWNER_RECOVERY_PUBLIC_KEYS, type RecoveryPublicKey } from "@/server/auth/ownerRecoveryKey";
import { revokeUserDevicesTx } from "@/server/auth/devices";

type Meta = { ip?: string; userAgent?: string };

const HOUR = 60 * 60 * 1000;
/** How long a request waits for support (identity checks take time; weekends happen). */
export const RECOVERY_REQUEST_TTL_MS = 72 * HOUR;
/** Open requests of one account that an authorization is checked against (the rate limits allow far fewer). */
export const RECOVERY_OPEN_REQUESTS_CHECKED = 300;
/** Support may not issue an authorization that outlives this, whatever its signed expiry says. */
export const RECOVERY_AUTHORIZATION_MAX_MS = 7 * 24 * HOUR;

export const RECOVERY_SIGNING_CONTEXT = "restora-owner-recovery-v1";
export const INVALID_AUTHORIZATION_MESSAGE =
  "That email and authorization code do not match an open recovery request. Check the code, or start a new request and send the new request code to RESTORA support.";
export const SUPPORT_RECOVERY_UNAVAILABLE_MESSAGE = "Support-authorized recovery is not available in this version of RESTORA.";

// ---------------- codes (Crockford base32: no I, L, O, U) ----------------

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const NONCE_BYTES = 16;
const SIGNATURE_BYTES = 64;
const AUTHORIZATION_BYTES = 4 + SIGNATURE_BYTES;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = ((value << 8) | b) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Decode what a person typed (any case, spaces, dashes, O for 0, I/L for 1). Null unless it is exactly `length` bytes. */
export function base32Decode(input: string, length: number): Buffer | null {
  const s = input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (s.length !== Math.ceil((length * 8) / 5)) return null;
  const out = Buffer.alloc(length);
  let bits = 0;
  let value = 0;
  let n = 0;
  for (const ch of s) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) return null;
    value = ((value << 5) | v) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      if (n < length) out[n++] = (value >>> (bits - 8)) & 0xff;
      bits -= 8;
    }
  }
  return n === length ? out : null;
}

export const groupCode = (code: string): string => code.match(/.{1,4}/g)!.join("-");

/** Exactly what support signs. The email is the one support confirmed, lower-cased and trimmed. */
export function recoverySigningMessage(nonce: string, email: string, expiresAtSeconds: number): Buffer {
  return Buffer.from(`${RECOVERY_SIGNING_CONTEXT}\n${nonce}\n${email.toLowerCase().trim()}\n${expiresAtSeconds}`, "utf8");
}

// ---------------- trusted keys ----------------

let keysOverride: readonly RecoveryPublicKey[] | undefined;
/** Tests only: trust these keys instead of the compiled-in list (undefined restores it). */
export function setTrustedRecoveryKeysForTests(keys: readonly RecoveryPublicKey[] | undefined): void {
  if (process.env.NODE_ENV === "production") throw new Error("Recovery keys cannot be replaced in production");
  keysOverride = keys;
}
function trustedKeys(): readonly RecoveryPublicKey[] {
  return keysOverride ?? OWNER_RECOVERY_PUBLIC_KEYS;
}
/** Whether this build can verify a support authorization at all. */
export function supportRecoveryAvailable(): boolean {
  return trustedKeys().length > 0;
}

const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
function verifiedBy(message: Buffer, signature: Buffer): string | null {
  for (const k of trustedKeys()) {
    try {
      const raw = Buffer.from(k.publicKey, "base64");
      if (raw.length !== 32) continue;
      const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: "der", type: "spki" });
      if (verifySignature(null, message, key, signature)) return k.id;
    } catch {
      // a malformed key never verifies anything
    }
  }
  return null;
}

function assertAvailable(): void {
  if (!supportRecoveryAvailable()) throw new ValidationError(SUPPORT_RECOVERY_UNAVAILABLE_MESSAGE);
}

// ---------------- step 1: request ----------------

export const recoveryRequestSchema = z.object({ email: z.string().email().max(200) });

export type RecoveryRequestIssued = { requestCode: string; expiresAt: Date };

/** A fresh request code and its expiry. Pure: the caller decides when the account work runs. */
export function newRecoveryRequest(now = new Date()): { nonce: string; issued: RecoveryRequestIssued } {
  const nonce = base32Encode(randomBytes(NONCE_BYTES));
  return { nonce, issued: { requestCode: groupCode(nonce), expiresAt: new Date(now.getTime() + RECOVERY_REQUEST_TTL_MS) } };
}

/**
 * Store the request for an active organization-wide Owner (and only for one);
 * anything else stores nothing. Earlier open requests stay open until they
 * expire or one is used (see the note on lockouts above).
 */
export async function recordRecoveryRequest(db: PrismaClient, email: string, nonce: string, expiresAt: Date, meta: Meta = {}): Promise<boolean> {
  const user = await db.user.findUnique({ where: { email: email.toLowerCase().trim() } });
  if (!user || !(await isRecoveryEligible(db, user.id))) return false;
  const now = new Date();
  await runInTx(db, async (tx) => {
    const row = await tx.ownerRecoveryRequest.create({ data: { organizationId: user.organizationId, userId: user.id, nonce, expiresAt } });
    await tx.auditLog.create({
      data: { organizationId: user.organizationId, actorId: null, action: "OWNER_RECOVERY_REQUESTED", entityType: "User", entityId: user.id, after: JSON.stringify({ requestId: row.id, expiresAt }), ip: meta.ip, userAgent: meta.userAgent },
    });
  });
  await deliverSecurityNotice(db, user, "owner_recovery_requested", recoveryRequestedMessage({ to: user.email, name: user.name, at: now, ip: meta.ip }), meta);
  return true;
}

/**
 * Issue a request code for `email`. The answer has the same shape whether or
 * not the email belongs to an Owner; the account work runs after the response
 * so its timing says nothing either.
 */
export function requestOwnerRecovery(db: PrismaClient, input: z.input<typeof recoveryRequestSchema>, meta: Meta = {}): RecoveryRequestIssued {
  assertAvailable();
  const { email } = recoveryRequestSchema.parse(input);
  const { nonce, issued } = newRecoveryRequest();
  runAfterResponse("owner-recovery-request", async () => {
    await recordRecoveryRequest(db, email, nonce, issued.expiresAt, meta);
  });
  return issued;
}

// ---------------- step 3: complete ----------------

export const recoveryCompleteSchema = z.object({
  email: z.string().email().max(200),
  authorization: z.string().min(1).max(400),
  newPassword: z.string().max(PASSWORD_MAX_BYTES * 4),
});

function parseAuthorization(input: string): { expiresAtSeconds: number; signature: Buffer } | null {
  const raw = base32Decode(input, AUTHORIZATION_BYTES);
  if (!raw) return null;
  return { expiresAtSeconds: raw.readUInt32BE(0), signature: raw.subarray(4) };
}

const invalid = () => new ValidationError(INVALID_AUTHORIZATION_MESSAGE, { fieldErrors: { authorization: [INVALID_AUTHORIZATION_MESSAGE] } });

/**
 * Replace the Owner's password with a support authorization for their open
 * request. Every way the pair can be wrong reads the same; a wrong code for a
 * real open request is counted on it and audited, and never closes it.
 *
 * Exactly-once: the request whose nonce the signature verified (`matched`) is
 * the one consumed, by a conditional update inside the transaction (still
 * unused, still unexpired). Of two simultaneous completions one finds nothing
 * to consume and the whole transaction, password included, rolls back.
 */
export async function completeOwnerRecovery(db: PrismaClient, input: z.input<typeof recoveryCompleteSchema>, meta: Meta = {}): Promise<{ email: string; sessionsRevoked: number; notice: NoticeOutcome }> {
  assertAvailable();
  const { email, authorization, newPassword } = recoveryCompleteSchema.parse(input);
  const now = new Date();
  const auth = parseAuthorization(authorization);
  const user = await db.user.findUnique({ where: { email: email.toLowerCase().trim() } });
  const open = user
    ? await db.ownerRecoveryRequest.findMany({ where: { userId: user.id, usedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: "desc" }, take: RECOVERY_OPEN_REQUESTS_CHECKED })
    : [];
  // The authorization names its request through the signed nonce. Always verify something, so an unknown email
  // still costs a signature check.
  const signature = auth?.signature ?? Buffer.alloc(SIGNATURE_BYTES);
  let request: (typeof open)[number] | null = null;
  let keyId: string | null = null;
  for (const candidate of open) {
    keyId = verifiedBy(recoverySigningMessage(candidate.nonce, user!.email, auth?.expiresAtSeconds ?? 0), signature);
    if (keyId) {
      request = candidate;
      break;
    }
  }
  if (!open.length) verifiedBy(recoverySigningMessage("0".repeat(26), email, auth?.expiresAtSeconds ?? 0), signature);
  const authExpiresAt = auth ? new Date(auth.expiresAtSeconds * 1000) : null;
  const usable =
    !!user && !!request && !!auth && !!keyId && !!authExpiresAt &&
    authExpiresAt.getTime() > now.getTime() &&
    authExpiresAt.getTime() <= request.createdAt.getTime() + RECOVERY_AUTHORIZATION_MAX_MS &&
    (await isRecoveryEligible(db, user.id));
  if (!usable) {
    if (user && open.length) {
      // Recorded for the owner to see (and counted on the newest request), never a lockout.
      runAfterResponse("owner-recovery-failed-audit", async () => {
        await db.ownerRecoveryRequest.updateMany({ where: { id: (request ?? open[0]).id }, data: { failedAttempts: { increment: 1 } } })
          .catch((e) => log.error("owner recovery failure could not be counted", { event: "owner_recovery_count_failed", userId: user.id, error: e instanceof Error ? e.name : "Error" }));
        await db.auditLog.create({
          data: { organizationId: user.organizationId, actorId: null, action: "OWNER_RECOVERY_FAILED", entityType: "User", entityId: user.id, after: JSON.stringify({ openRequests: open.length, signatureValid: !!keyId }), ip: meta.ip, userAgent: meta.userAgent },
        });
      });
    }
    throw invalid();
  }
  const matched = request!; // `usable` holds only with a request whose signature verified
  // The policy is checked before the request is consumed, so a rejected password does not waste the authorization.
  assertPasswordPolicy(newPassword, { email: user.email, name: user.name });
  const passwordHash = await hashPassword(newPassword);
  const done = await runInTx(db, async (tx) => {
    const at = new Date();
    const spent = await tx.ownerRecoveryRequest.updateMany({ where: { id: matched.id, usedAt: null, expiresAt: { gt: at } }, data: { usedAt: at } });
    if (spent.count !== 1 || !(await isRecoveryEligible(tx, user.id))) throw invalid();
    // The account is recovered: its other open requests have no further use.
    await tx.ownerRecoveryRequest.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: at } });
    await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
    await retireUserTokens(tx, user.id, at);
    const revoked = await tx.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: at, reauthScope: null, reauthExpiresAt: null } });
    // AUTH-02: linked-desktop credentials end with the sessions, in this transaction.
    const devicesRevoked = await revokeUserDevicesTx(tx, { organizationId: user.organizationId, userId: user.id, reason: "assisted_recovery", at, ...meta });
    const codes = await tx.recoveryCode.deleteMany({ where: { userId: user.id } });
    await tx.auditLog.create({
      data: {
        organizationId: user.organizationId, actorId: user.id, action: "OWNER_RECOVERY_COMPLETED", entityType: "User", entityId: user.id,
        after: JSON.stringify({ requestId: matched.id, authorizedByKey: keyId, authorizationFingerprint: createHash("sha256").update(auth.signature).digest("hex").slice(0, 16), authorizationExpiresAt: authExpiresAt, sessionsRevoked: revoked.count, devicesRevoked, recoveryCodesDeleted: codes.count }),
        ip: meta.ip, userAgent: meta.userAgent,
      },
    });
    return { at, sessionsRevoked: revoked.count };
  });
  const notice = await noticePlan(db, user);
  runAfterResponse("password-changed-notice", () =>
    deliverSecurityNotice(db, user, "password_changed", passwordChangedMessage({ to: user.email, name: user.name, method: "support_recovery", at: done.at, ip: meta.ip }), meta));
  return { email: user.email, sessionsRevoked: done.sessionsRevoked, notice };
}
