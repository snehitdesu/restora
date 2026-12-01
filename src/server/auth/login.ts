/**
 * Login / logout (pure, transport-agnostic so they are unit-testable).
 * HTTP concerns (cookies) live in the route handlers.
 */
import { createHmac } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { UnauthorizedError } from "@/server/db/scope";
import { PASSWORD_INPUT_MAX_CHARS } from "@/constants/password";
import { hashPassword, verifyPasswordForSignIn } from "@/server/auth/password";
import { createSession, revokeToken, type CreatedSession } from "@/server/auth/session";
import { completeTwoFactorChallenge, createTwoFactorChallenge, isTwoFactorOn, TwoFactorRequiredError } from "@/server/auth/twoFactor";
import { currentRequestContext, log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";

/** A mobile number as typed: optional +, digits, spaces, dashes or dots; 10 to 15 digits in all. */
const MOBILE_INPUT = /^\+?[\d\s().-]{10,20}$/;
export const isMobileIdentifier = (s: string) => !s.includes("@") && MOBILE_INPUT.test(s.trim()) && digitsOf(s).length >= 10 && digitsOf(s).length <= 15;
const digitsOf = (s: string) => s.replace(/\D/g, "");

/**
 * `email` carries the sign-in identifier: an email address, or the mobile number saved on the person's staff
 * profile (Petpooja-style "Email address or mobile number"). The field keeps its name for the existing API.
 */
export const loginSchema = z.object({
  email: z.string().trim().max(200).refine((v) => z.string().email().safeParse(v).success || isMobileIdentifier(v), "Enter an email address or a mobile number"),
  password: z.string().min(1).max(PASSWORD_INPUT_MAX_CHARS),
});
export type LoginInput = z.input<typeof loginSchema>;

export type SafeUser = { id: string; name: string; email: string; organizationId: string; isSuperAdmin: boolean };

export type LoginResult = { session: CreatedSession; user: SafeUser };

/**
 * Why a sign-in was refused — INTERNAL ONLY (audit row, server log, metric). Never sent to the client: every reason
 * answers the same 401 "Invalid email or password" (AUTH-08), so a caller cannot learn whether an account exists or
 * is deactivated.
 */
export type SignInFailureReason = "unknown_account" | "invalid_password" | "inactive_account";

/** The one externally visible sign-in failure (message, status 401, code "UnauthorizedError" — same for every reason). */
export const SIGN_IN_FAILED_MESSAGE = "Invalid email or password";

export class SignInFailedError extends UnauthorizedError {
  /** Internal classification; respond.fail serializes only name / message / details, never this. */
  readonly reason: SignInFailureReason;
  constructor(reason: SignInFailureReason) {
    super(SIGN_IN_FAILED_MESSAGE);
    this.name = "UnauthorizedError";
    this.reason = reason;
  }
}

/**
 * A stable, non-reversible reference for the identifier a sign-in named, so repeated attempts against the same
 * address can be correlated in the logs without writing the address itself (keyed by the install / deployment
 * secret, so a list of known addresses cannot be hashed to reverse it).
 */
export function signInSubjectRef(email: string): string {
  const key = process.env.AUTH_SECRET || "restora-sign-in-subject";
  return createHmac("sha256", key).update(`sign-in:${email.toLowerCase().trim()}`).digest("hex").slice(0, 16);
}

/**
 * Record a refused sign-in (AUTH-04).
 *  - Every refusal: one structured warning (event "auth_failure", reason, subjectRef, ip, request id via the log
 *    context) and the restora_sign_in_failures_total{reason} metric. Never the address, the password or any hash.
 *  - A refusal against a real account also writes an AuditLog row LOGIN_FAILED in that account's organization, visible
 *    to its owner in the audit screen. Unknown addresses have no organization to file them under and stay in the log
 *    only — which also means nobody can fill a restaurant's audit log by inventing addresses. Rows per account are
 *    bounded by the per-address sign-in rate limit, which runs before any of this.
 *  - Reliability policy: the audit row is written synchronously (awaited) but best-effort. If it cannot be written,
 *    the failure is logged at error level with its own metric and the caller still gets the same generic 401 —
 *    never a 500, which would answer differently for a real account than for an unknown one.
 */
async function recordSignInFailure(
  db: PrismaClient,
  reason: SignInFailureReason,
  email: string,
  user: { id: string; organizationId: string } | null,
  meta: { ip?: string; userAgent?: string },
): Promise<void> {
  const requestId = currentRequestContext()?.requestId;
  inc("restora_sign_in_failures_total", { reason });
  log.warn("sign-in failed", { event: "auth_failure", reason, subjectRef: signInSubjectRef(email), ip: meta.ip, status: 401 });
  if (!user) return;
  try {
    await db.auditLog.create({
      data: {
        organizationId: user.organizationId, actorId: null, action: "LOGIN_FAILED", entityType: "User", entityId: user.id,
        after: JSON.stringify({ reason, ...(requestId ? { requestId } : {}) }), ip: meta.ip, userAgent: meta.userAgent?.slice(0, 500),
      },
    });
  } catch (error) {
    inc("restora_auth_audit_write_failures_total");
    log.error("failed sign-in could not be audited", { event: "auth_audit_write_failed", reason, error });
  }
}

/**
 * Authenticate by email + password. Returns a new session on success.
 *
 * Non-enumerating (AUTH-08): an unknown address, a wrong password and a deactivated account all end in the same
 * SignInFailedError (401, same code and message), after the same hashing work (verifyPasswordForSignIn runs one scrypt
 * and one bcrypt computation whatever the account's state), and without a session. The real reason is audited.
 *
 * A successful sign-in against a legacy (bcrypt) hash upgrades it to the current scheme (AUTH-06).
 */
export async function loginWithPassword(
  db: PrismaClient,
  input: LoginInput,
  meta: { ip?: string; userAgent?: string } = {},
  opts: { replacesToken?: string | null } = {}
): Promise<LoginResult> {
  const { user, password, needsRehash } = await authenticatePassword(db, input, meta);
  // Callers without a second step (desktop linking) cannot sign in someone who uses two-step sign-in.
  if (await isTwoFactorOn(db, user.id)) throw new TwoFactorRequiredError();
  return startSignedInSession(db, user, meta, opts, { password, needsRehash });
}

/** The sign-in page: a session, or (two-step sign-in on) a challenge to complete with a code. */
export type SignInOutcome = LoginResult | { twoFactor: { token: string; expiresAt: Date } };

export async function signInWithPassword(
  db: PrismaClient,
  input: LoginInput,
  meta: { ip?: string; userAgent?: string } = {},
  opts: { replacesToken?: string | null } = {}
): Promise<SignInOutcome> {
  const { user, password, needsRehash } = await authenticatePassword(db, input, meta);
  if (needsRehash) await upgradePasswordHash(db, { id: user.id, organizationId: user.organizationId, passwordHash: user.passwordHash }, password);
  if (await isTwoFactorOn(db, user.id)) return { twoFactor: await createTwoFactorChallenge(db, user) };
  return startSignedInSession(db, user, meta, opts);
}

/** The second step of the sign-in page: a code for the challenge gives the session. */
export async function completeSignInWithCode(
  db: PrismaClient,
  input: { token: string; code: string },
  meta: { ip?: string; userAgent?: string } = {},
  opts: { replacesToken?: string | null } = {}
): Promise<LoginResult> {
  const done = await completeTwoFactorChallenge(db, input.token, input.code, meta);
  // tenant-scope: the user the accepted challenge names
  const user = await db.user.findUnique({ where: { id: done.userId } });
  if (!user?.active) throw new SignInFailedError("inactive_account");
  return startSignedInSession(db, user, meta, opts, { twoFactor: done.method, authMethod: done.signInMethod });
}

type UserRow = NonNullable<Awaited<ReturnType<PrismaClient["user"]["findUnique"]>>>;

async function authenticatePassword(db: PrismaClient, input: LoginInput, meta: { ip?: string; userAgent?: string }): Promise<{ user: UserRow; password: string; needsRehash: boolean }> {
  const { email: rawEmail, password } = loginSchema.parse(input);
  const email = rawEmail.toLowerCase().trim();

  const user = isMobileIdentifier(email) ? await userByMobile(db, email) : await db.user.findUnique({ where: { email } });
  const check = await verifyPasswordForSignIn(password, user?.passwordHash);

  const reason: SignInFailureReason | null = !user ? "unknown_account" : !check.ok ? "invalid_password" : !user.active ? "inactive_account" : null;
  if (reason || !user) {
    const why = reason ?? "unknown_account";
    await recordSignInFailure(db, why, email, user ? { id: user.id, organizationId: user.organizationId } : null, meta);
    throw new SignInFailedError(why);
  }
  return { user, password, needsRehash: Boolean(check.needsRehash) };
}

async function startSignedInSession(
  db: PrismaClient,
  user: UserRow,
  meta: { ip?: string; userAgent?: string },
  opts: { replacesToken?: string | null },
  extra: { password?: string; needsRehash?: boolean; twoFactor?: "app" | "backup"; authMethod?: "PASSWORD" | "GOOGLE" } = {}
): Promise<LoginResult> {
  const session = await createSession(db, user.id, meta, extra.authMethod === "GOOGLE" ? { authMethod: "GOOGLE" } : {});
  // The browser's previous session (same or another account) is ended, not just
  // overwritten in the cookie jar: a copied old cookie must not stay usable.
  const replaced = opts.replacesToken ? await revokeToken(db, opts.replacesToken) : false;
  await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await db.auditLog.create({
    data: { organizationId: user.organizationId, actorId: user.id, action: "LOGIN", entityType: "User", entityId: user.id, ip: meta.ip, userAgent: meta.userAgent, ...(replaced || extra.twoFactor ? { after: JSON.stringify({ ...(replaced ? { replacedSession: true } : {}), ...(extra.twoFactor ? { twoFactor: extra.twoFactor } : {}), ...(extra.authMethod === "GOOGLE" ? { method: "GOOGLE" } : {}) }) } : {}) },
  });
  if (extra.needsRehash && extra.password) await upgradePasswordHash(db, { id: user.id, organizationId: user.organizationId, passwordHash: user.passwordHash }, extra.password);

  return {
    session,
    user: { id: user.id, name: user.name, email: user.email, organizationId: user.organizationId, isSuperAdmin: user.isSuperAdmin },
  };
}

/**
 * The one user whose saved mobile number matches (compared on the last 10 digits, so "+91 98765 43210",
 * "098765-43210" and "9876543210" are the same number). Zero or several matches → null: a shared or unknown number
 * signs nobody in, and answers exactly like an unknown email (AUTH-08). The person can always use their email.
 */
async function userByMobile(db: PrismaClient, typed: string) {
  const last10 = digitsOf(typed).slice(-10);
  // tenant-scope: mobile sign-in finds the account before any organization is known; only an exact, unique match signs in.
  const candidates = await db.user.findMany({ where: { phone: { contains: last10.slice(-4) } }, take: 200 });
  const hits = candidates.filter((u) => u.phone && digitsOf(u.phone).slice(-10) === last10);
  return hits.length === 1 ? hits[0] : null;
}

/**
 * Replace a legacy hash with a current-scheme hash of the password that just verified (AUTH-06). Only if the stored
 * hash is still the one that verified (a concurrent password change wins). Best-effort: a failure leaves the legacy
 * hash in place (still valid; retried on the next sign-in) and never fails the sign-in.
 */
async function upgradePasswordHash(db: PrismaClient, user: { id: string; organizationId: string; passwordHash: string }, password: string): Promise<void> {
  try {
    const passwordHash = await hashPassword(password);
    const done = await db.user.updateMany({ where: { id: user.id, organizationId: user.organizationId, passwordHash: user.passwordHash }, data: { passwordHash } });
    if (done.count) inc("restora_password_rehash_total");
  } catch (error) {
    log.warn("password hash upgrade failed; the existing hash stays valid", { event: "password_rehash_failed", error });
  }
}

/** Revoke the given session token (logout). Writes an audit row if we can resolve the user. */
export async function logout(db: PrismaClient, token: string | undefined | null): Promise<boolean> {
  if (!token) return false;
  const { hashToken } = await import("@/server/auth/session");
  const session = await db.session.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } });
  const revoked = await revokeToken(db, token);
  if (revoked && session) {
    await db.auditLog.create({ data: { organizationId: session.user.organizationId, actorId: session.userId, action: "LOGOUT", entityType: "Session", entityId: session.id } });
  }
  return revoked;
}
