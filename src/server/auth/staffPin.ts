/**
 * Shared-terminal staff PIN sign-in (WS07).
 *
 * A restaurant counter runs one browser (or RESTORA Desktop window) that several people share across a shift. The
 * password sign-in is right for the first sign-in of the day and for anything sensitive, but it is too slow for
 * "the cashier steps away, the manager takes over for one bill, the cashier is back". This module adds:
 *
 *  - Terminals: a device an Owner / Manager enrols with a password step-up. The browser holds an opaque token in an
 *    httpOnly cookie; only its SHA-256 is stored. Everything below is accepted ONLY from an enrolled, unrevoked
 *    terminal, and revoking a terminal ends every PIN session opened from it (lost-device recovery).
 *  - Staff PINs: 4-8 digits, one per user, stored as bcrypt(userId + ":" + pin) — binding the user id means two
 *    people with the same PIN never share a hash. Weak PINs (one digit, runs, the common ones) are refused.
 *  - Switching: a PIN opens a NEW session for that person on the terminal and ends the session the browser held, so a
 *    stale session can never carry over. Permissions are rebuilt from the database on every request, as always.
 *  - In-place approvals: a senior person types their PIN once to approve ONE action on ONE record (a discount above
 *    the cashier's limit on one order). The approval is a one-shot token the acting service consumes in the same
 *    transaction as the action, re-checking the approver's own authority then; both people land on the audit row.
 *  - Guessing is bounded online: a counter per PIN (lock after PIN_LOCK_AFTER_FAILURES for PIN_LOCK_MINUTES, disabled
 *    after PIN_DISABLE_AFTER_FAILURES until a manager resets it) plus a per-terminal and per-IP rate limit.
 *
 * What a PIN is NOT: a PIN never satisfies a password step-up (REAUTH_SCOPES: refunds, voids, staff and settings
 * changes, restore). Those still need the account password, from a PIN session as from any other. Offline: on
 * RESTORA Desktop the server and database are local, so PIN sign-in needs no network and a revoked membership or
 * PIN is refused on the next request. Limitation (documented in docs/staff-pin-login.md): a stolen database lets an
 * attacker brute-force short PINs offline; PINs protect the shared counter, not the data — the data is protected by
 * the desktop's DPAPI secret and encrypted backups.
 *
 * Nothing here logs, audits or returns a PIN or a raw token except the one response that hands a new token to the
 * browser that asked for it.
 */
import { randomBytes } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import { PASSWORD_INPUT_MAX_CHARS } from "@/constants/password";
import bcrypt from "bcryptjs";
import { PIN_APPROVAL_TTL_SECONDS, PIN_DISABLE_AFTER_FAILURES, PIN_LOCK_AFTER_FAILURES, PIN_LOCK_MINUTES, PIN_MAX_LENGTH, PIN_MIN_LENGTH, TERMINAL_TTL_DAYS, isPinApprovalScope, safeReturnPath, type PinApprovalScope } from "@/constants/auth";
import type { Role } from "@/constants/enums";
import { buildAccessContext } from "@/server/auth/context";
import { verifyPassword } from "@/server/auth/password";
import { assertCan, can } from "@/server/auth/rbac";
import { createSession, hashToken, revokeToken, type CreatedSession } from "@/server/auth/session";
import { ROLE_RANK } from "@/server/services/staff";
import { type AccessContext, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError, assertOutletAccess } from "@/server/db/scope";

type Client = PrismaClient | Prisma.TransactionClient;
type Meta = { ip?: string; userAgent?: string };

const BCRYPT_ROUNDS = 10;
/** Compared against when there is no PIN row, so "no PIN" and "wrong PIN" take the same time. Its plaintext is irrelevant. */
const NO_PIN_HASH = "$2a$10$YBd5Bj/nMWBkx6MYoOJi2e4baZLzex5ZEwOVslUAbO6pWVVnnB3wm";
export const PIN_FAILED_MESSAGE = "PIN incorrect";
const WEAK_PINS = new Set(["1234", "4321", "0000", "1111", "1212", "2580", "0852", "1122", "2000", "2001", "1004", "123456", "654321", "111111", "000000", "121212", "112233", "12345678", "87654321"]);

// ---------------------------------------------------------------------------------------------------------------
// PIN hashing and policy

export const pinSchema = z.string().regex(/^\d+$/, "A PIN is digits only").min(PIN_MIN_LENGTH, `A PIN has at least ${PIN_MIN_LENGTH} digits`).max(PIN_MAX_LENGTH, `A PIN has at most ${PIN_MAX_LENGTH} digits`);

/** One repeated digit, an ascending / descending run, or one of the PINs everyone tries first. */
export function isWeakPin(pin: string): boolean {
  if (WEAK_PINS.has(pin)) return true;
  if (/^(\d)\1+$/.test(pin)) return true;
  let asc = true, desc = true;
  for (let i = 1; i < pin.length; i++) {
    const d = pin.charCodeAt(i) - pin.charCodeAt(i - 1);
    if (d !== 1) asc = false;
    if (d !== -1) desc = false;
  }
  return asc || desc;
}

export function hashPin(userId: string, pin: string): Promise<string> {
  return bcrypt.hash(`${userId}:${pin}`, BCRYPT_ROUNDS);
}

export function verifyPinHash(userId: string, pin: string, hash: string): Promise<boolean> {
  return bcrypt.compare(`${userId}:${pin}`, hash);
}

function assertAcceptablePin(pin: string) {
  pinSchema.parse(pin);
  if (isWeakPin(pin)) throw new ValidationError("That PIN is too easy to guess; avoid repeated digits, runs like 1234 and the common PINs", { fieldErrors: { pin: ["Too easy to guess"] } });
}

// ---------------------------------------------------------------------------------------------------------------
// Terminals

export type TerminalView = { id: string; outletId: string; name: string; enrolledById: string; lastSeenAt: Date | null; revokedAt: Date | null; createdAt: Date };

export function generateTerminalToken(): string {
  return randomBytes(32).toString("base64url");
}

export function terminalTtlMs(): number {
  return TERMINAL_TTL_DAYS * 24 * 60 * 60 * 1000;
}

const enrolSchema = z.object({ outletId: z.string().min(1), name: z.string().trim().min(1).max(60) }).strict();

/**
 * Enrol the calling browser as a terminal of `outletId`. The route requires a fresh `settings.manage` password
 * step-up; here the person must manage the outlet. Returns the raw token exactly once (the route sets the cookie).
 */
export async function enrolTerminal(db: PrismaClient, ctx: AccessContext, input: z.input<typeof enrolSchema>, meta: Meta = {}): Promise<{ terminal: TerminalView; token: string }> {
  const { outletId, name } = enrolSchema.parse(input);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  const outlet = await db.outlet.findFirst({ where: { id: outletId, organizationId: ctx.organizationId, active: true }, select: { id: true } });
  if (!outlet) throw new NotFoundError("Outlet not found");
  const token = generateTerminalToken();
  const terminal = await db.terminal.create({ data: { organizationId: ctx.organizationId, outletId, name, tokenHash: hashToken(token), enrolledById: ctx.userId, lastSeenAt: new Date() } });
  await db.auditLog.create({ data: { organizationId: ctx.organizationId, outletId, actorId: ctx.userId, action: "TERMINAL_ENROLLED", entityType: "Terminal", entityId: terminal.id, after: JSON.stringify({ name }), ip: meta.ip, userAgent: meta.userAgent } });
  return { terminal: view(terminal), token };
}

function view(t: { id: string; outletId: string; name: string; enrolledById: string; lastSeenAt: Date | null; revokedAt: Date | null; createdAt: Date }): TerminalView {
  return { id: t.id, outletId: t.outletId, name: t.name, enrolledById: t.enrolledById, lastSeenAt: t.lastSeenAt, revokedAt: t.revokedAt, createdAt: t.createdAt };
}

/** Terminals of an outlet the caller manages (revoked ones included, so the list explains what happened). */
export async function listTerminals(db: PrismaClient, ctx: AccessContext, input: { outletId?: unknown }): Promise<TerminalView[]> {
  const outletId = z.string().min(1).parse(input.outletId);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  const rows = await db.terminal.findMany({ where: { organizationId: ctx.organizationId, outletId }, orderBy: { createdAt: "asc" } });
  return rows.map(view);
}

/**
 * Revoke a terminal: it can no longer sign anyone in by PIN, and every PIN session opened from it ends now
 * (the lost-device procedure). Idempotent.
 */
export async function revokeTerminal(db: PrismaClient, ctx: AccessContext, terminalId: string, meta: Meta = {}): Promise<{ revoked: boolean; sessionsEnded: number }> {
  const t = await db.terminal.findFirst({ where: { id: terminalId, organizationId: ctx.organizationId } });
  if (!t) throw new NotFoundError("Terminal not found");
  assertOutletAccess(ctx, t.outletId);
  assertCan(ctx, "outlet.manage", t.outletId);
  const now = new Date();
  const res = await db.terminal.updateMany({ where: { id: t.id, revokedAt: null }, data: { revokedAt: now, revokedById: ctx.userId } });
  const ended = await db.session.updateMany({ where: { terminalId: t.id, revokedAt: null }, data: { revokedAt: now, reauthScope: null, reauthExpiresAt: null } });
  if (res.count === 1) {
    await db.auditLog.create({ data: { organizationId: ctx.organizationId, outletId: t.outletId, actorId: ctx.userId, action: "TERMINAL_REVOKED", entityType: "Terminal", entityId: t.id, after: JSON.stringify({ name: t.name, sessionsEnded: ended.count }), ip: meta.ip, userAgent: meta.userAgent } });
  }
  return { revoked: res.count === 1, sessionsEnded: ended.count };
}

export type ResolvedTerminal = { id: string; organizationId: string; outletId: string; name: string };

const LAST_SEEN_WRITE_INTERVAL_MS = 60_000;

/** The enrolled terminal behind a raw cookie token, or null (unknown, revoked, or past its enrolment TTL). */
export async function resolveTerminal(db: PrismaClient, token: string | undefined | null, now = new Date()): Promise<ResolvedTerminal | null> {
  if (!token) return null;
  const t = await db.terminal.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!t || t.revokedAt) return null;
  if (now.getTime() - t.createdAt.getTime() > terminalTtlMs()) return null;
  if (!t.lastSeenAt || now.getTime() - t.lastSeenAt.getTime() >= LAST_SEEN_WRITE_INTERVAL_MS) {
    await db.terminal.updateMany({ where: { id: t.id, revokedAt: null }, data: { lastSeenAt: now } });
  }
  return { id: t.id, organizationId: t.organizationId, outletId: t.outletId, name: t.name };
}

/** The terminal, or 401: every PIN operation starts here. */
export async function requireTerminal(db: PrismaClient, token: string | undefined | null): Promise<ResolvedTerminal> {
  const t = await resolveTerminal(db, token);
  if (!t) throw new UnauthorizedError("This device is not enrolled as a terminal. Ask the owner or a manager to enrol it from Settings.");
  return t;
}

// ---------------------------------------------------------------------------------------------------------------
// Who can sign in here

export type PinProfile = { id: string; name: string; roles: string[]; locked: boolean };

/** Active staff of the terminal's outlet (or org-wide) who have a usable PIN. Names and roles only — never emails. */
export async function listPinProfiles(db: PrismaClient, terminal: ResolvedTerminal, now = new Date()): Promise<PinProfile[]> {
  const users = await db.user.findMany({
    where: {
      organizationId: terminal.organizationId,
      active: true,
      staffPin: { is: { disabledAt: null } },
      memberships: { some: { active: true, OR: [{ outletId: terminal.outletId }, { outletId: null }] } },
    },
    select: { id: true, name: true, staffPin: { select: { lockedUntil: true } }, memberships: { where: { active: true, OR: [{ outletId: terminal.outletId }, { outletId: null }] }, select: { role: true } } },
    orderBy: { name: "asc" },
  });
  return users.map((u) => ({ id: u.id, name: u.name, roles: [...new Set(u.memberships.map((m) => m.role))], locked: !!u.staffPin?.lockedUntil && u.staffPin.lockedUntil.getTime() > now.getTime() }));
}

// ---------------------------------------------------------------------------------------------------------------
// Setting, resetting and revoking PINs

const setOwnSchema = z.object({ pin: z.string(), password: z.string().min(1).max(PASSWORD_INPUT_MAX_CHARS) }).strict();

/** A person sets (or changes) their own PIN; the account password confirms it is them. */
export async function setOwnPin(db: PrismaClient, current: { userId: string; organizationId: string }, input: z.input<typeof setOwnSchema>, meta: Meta = {}): Promise<{ set: true }> {
  const { pin, password } = setOwnSchema.parse(input);
  const user = await db.user.findUnique({ where: { id: current.userId } });
  if (!user || !user.active) throw new UnauthorizedError();
  if (!(await verifyPassword(password, user.passwordHash))) throw new ValidationError("Password is incorrect", { fieldErrors: { password: ["Password is incorrect"] } });
  assertAcceptablePin(pin);
  const pinHash = await hashPin(user.id, pin);
  const existing = await db.staffPin.findUnique({ where: { userId: user.id }, select: { userId: true } });
  await db.staffPin.upsert({ where: { userId: user.id }, create: { userId: user.id, organizationId: user.organizationId, pinHash, setById: user.id }, update: { pinHash, failedAttempts: 0, lockedUntil: null, disabledAt: null, setById: user.id } });
  await db.auditLog.create({ data: { organizationId: user.organizationId, actorId: user.id, action: "PIN_SET", entityType: "User", entityId: user.id, after: JSON.stringify({ changed: !!existing, length: pin.length }), ip: meta.ip, userAgent: meta.userAgent } });
  return { set: true };
}

const rank = (role: string) => ROLE_RANK[role as Role] ?? 0;
function highestRank(ctx: AccessContext, outletIds: (string | null)[]): number {
  if (ctx.isSuperAdmin) return ROLE_RANK.SUPER_ADMIN;
  const roles = new Set<string>(ctx.orgRoles);
  for (const id of outletIds) if (id) for (const r of ctx.outletRoles[id] ?? []) roles.add(r);
  return Math.max(0, ...[...roles].map(rank));
}

type ManagedTarget = { id: string; organizationId: string; active: boolean; isSuperAdmin: boolean; memberships: { outletId: string | null; role: string }[] };

/**
 * May `ctx` reset or revoke this person's PIN? staff.manage at every outlet the person works at (org-wide for an
 * org-wide person), strictly higher rank, never oneself (own PIN: setOwnPin with the password).
 */
function assertCanManagePin(ctx: AccessContext, target: ManagedTarget) {
  if (target.id === ctx.userId) throw new ForbiddenError("Set your own PIN from Account security, with your password");
  if (target.organizationId !== ctx.organizationId) throw new NotFoundError("User not found");
  if (target.isSuperAdmin && !ctx.isSuperAdmin) throw new ForbiddenError("Cannot manage a super admin");
  const outlets = target.memberships.map((m) => m.outletId);
  if (!outlets.length || outlets.some((o) => o === null)) assertCan(ctx, "role.manage");
  else for (const o of outlets) { assertOutletAccess(ctx, o!); assertCan(ctx, "staff.manage", o!); }
  const theirs = Math.max(0, ...target.memberships.map((m) => rank(m.role)));
  if (highestRank(ctx, outlets) <= theirs) throw new ForbiddenError("You can only reset the PIN of someone below your own role");
}

async function loadTarget(db: Client, userId: string): Promise<ManagedTarget> {
  const u = await db.user.findUnique({ where: { id: userId }, select: { id: true, organizationId: true, active: true, isSuperAdmin: true, memberships: { where: { active: true }, select: { outletId: true, role: true } } } });
  if (!u) throw new NotFoundError("User not found");
  return u;
}

const resetSchema = z.object({ userId: z.string().min(1), pin: z.string() }).strict();

/** A manager / owner sets a new PIN for someone below them (the route requires a `staff.manage` password step-up). */
export async function resetStaffPin(db: PrismaClient, ctx: AccessContext, input: z.input<typeof resetSchema>, meta: Meta = {}): Promise<{ reset: true }> {
  const { userId, pin } = resetSchema.parse(input);
  const target = await loadTarget(db, userId);
  assertCanManagePin(ctx, target);
  if (!target.active) throw new ValidationError("This account is deactivated");
  assertAcceptablePin(pin);
  const pinHash = await hashPin(target.id, pin);
  await db.staffPin.upsert({ where: { userId: target.id }, create: { userId: target.id, organizationId: target.organizationId, pinHash, setById: ctx.userId }, update: { pinHash, failedAttempts: 0, lockedUntil: null, disabledAt: null, setById: ctx.userId } });
  await db.auditLog.create({ data: { organizationId: ctx.organizationId, actorId: ctx.userId, action: "PIN_RESET", entityType: "User", entityId: target.id, after: JSON.stringify({ length: pin.length }), ip: meta.ip, userAgent: meta.userAgent } });
  return { reset: true };
}

/** Remove someone's PIN (they keep their password sign-in). Also ends their PIN sessions. Idempotent. */
export async function revokeStaffPin(db: PrismaClient, ctx: AccessContext, input: { userId: unknown }, meta: Meta = {}): Promise<{ revoked: boolean; sessionsEnded: number }> {
  const userId = z.string().min(1).parse(input.userId);
  const target = await loadTarget(db, userId);
  assertCanManagePin(ctx, target);
  const del = await db.staffPin.deleteMany({ where: { userId: target.id } });
  const ended = await db.session.updateMany({ where: { userId: target.id, authMethod: "PIN", revokedAt: null }, data: { revokedAt: new Date(), reauthScope: null, reauthExpiresAt: null } });
  if (del.count) await db.auditLog.create({ data: { organizationId: ctx.organizationId, actorId: ctx.userId, action: "PIN_REVOKED", entityType: "User", entityId: target.id, after: JSON.stringify({ sessionsEnded: ended.count }), ip: meta.ip, userAgent: meta.userAgent } });
  return { revoked: del.count > 0, sessionsEnded: ended.count };
}

/**
 * Called when a user is deactivated or loses a membership (staff.ts): the PIN goes with the access, and so do the
 * PIN sessions. Safe inside the caller's transaction.
 */
export async function dropPinOnAccessLoss(tx: Client, userId: string): Promise<void> {
  await tx.staffPin.deleteMany({ where: { userId } });
  await tx.session.updateMany({ where: { userId, authMethod: "PIN", revokedAt: null }, data: { revokedAt: new Date(), reauthScope: null, reauthExpiresAt: null } });
}

// ---------------------------------------------------------------------------------------------------------------
// Verifying a PIN (shared by switching and approvals)

type Verified = { userId: string; organizationId: string; name: string };

/**
 * Verify `pin` for `userId` at `terminal`. Uniform failure (PIN_FAILED_MESSAGE) for an unknown person, a person
 * without a PIN, a wrong PIN, a locked or disabled PIN; a wrong PIN counts against the PIN (lock, then disable).
 * The bcrypt compare runs in every case so timing does not say which it was.
 */
async function verifyPinAt(db: PrismaClient, terminal: ResolvedTerminal, userId: string, pin: string, meta: Meta, purpose: "login" | "approval", now = new Date()): Promise<Verified> {
  const user = await db.user.findFirst({
    where: { id: userId, organizationId: terminal.organizationId, active: true, memberships: { some: { active: true, OR: [{ outletId: terminal.outletId }, { outletId: null }] } } },
    select: { id: true, name: true, organizationId: true, staffPin: true },
  });
  const row = user?.staffPin ?? null;
  const usable = !!row && !row.disabledAt && !(row.lockedUntil && row.lockedUntil.getTime() > now.getTime());
  const ok = await verifyPinHash(userId, pin, row?.pinHash ?? NO_PIN_HASH);
  if (!user || !row || !usable || !ok) {
    if (user && row && usable) await recordPinFailure(db, user.id, user.organizationId, terminal, meta, purpose, now);
    else if (user) await db.auditLog.create({ data: { organizationId: user.organizationId, outletId: terminal.outletId, actorId: user.id, action: "PIN_FAILED", entityType: "User", entityId: user.id, after: JSON.stringify({ terminalId: terminal.id, purpose, reason: !row ? "no_pin" : row.disabledAt ? "disabled" : "locked" }), ip: meta.ip, userAgent: meta.userAgent } });
    throw new UnauthorizedError(PIN_FAILED_MESSAGE);
  }
  if (row.failedAttempts > 0) await db.staffPin.updateMany({ where: { userId: user.id }, data: { failedAttempts: 0, lockedUntil: null } });
  return { userId: user.id, organizationId: user.organizationId, name: user.name };
}

async function recordPinFailure(db: PrismaClient, userId: string, organizationId: string, terminal: ResolvedTerminal, meta: Meta, purpose: string, now: Date) {
  // One atomic increment, then read the counter back: two wrong PINs racing never lose a count.
  await db.staffPin.updateMany({ where: { userId }, data: { failedAttempts: { increment: 1 } } });
  const row = await db.staffPin.findUnique({ where: { userId }, select: { failedAttempts: true } });
  const attempts = row?.failedAttempts ?? 0;
  let outcome: "failed" | "locked" | "disabled" = "failed";
  if (attempts >= PIN_DISABLE_AFTER_FAILURES) {
    await db.staffPin.updateMany({ where: { userId, disabledAt: null }, data: { disabledAt: now, lockedUntil: null } });
    outcome = "disabled";
  } else if (attempts > 0 && attempts % PIN_LOCK_AFTER_FAILURES === 0) {
    await db.staffPin.updateMany({ where: { userId }, data: { lockedUntil: new Date(now.getTime() + PIN_LOCK_MINUTES * 60_000) } });
    outcome = "locked";
  }
  await db.auditLog.create({ data: { organizationId, outletId: terminal.outletId, actorId: userId, action: outcome === "failed" ? "PIN_FAILED" : "PIN_LOCKED", entityType: "User", entityId: userId, after: JSON.stringify({ terminalId: terminal.id, purpose, attempts, outcome }), ip: meta.ip, userAgent: meta.userAgent } });
}

// ---------------------------------------------------------------------------------------------------------------
// Switching users at a terminal

const switchSchema = z.object({ userId: z.string().min(1), pin: z.string().min(1).max(PIN_MAX_LENGTH + 2) }).strict();

export type SwitchResult = { session: CreatedSession; user: { id: string; name: string; organizationId: string } };

/**
 * Sign `userId` in by PIN at `terminal`. Opens a new PIN session bound to the terminal and ends the session the
 * browser was holding (`replacesToken`), whoever it belonged to.
 */
export async function switchWithPin(db: PrismaClient, terminal: ResolvedTerminal, input: z.input<typeof switchSchema>, meta: Meta = {}, opts: { replacesToken?: string | null } = {}): Promise<SwitchResult> {
  const { userId, pin } = switchSchema.parse(input);
  const who = await verifyPinAt(db, terminal, userId, pin, meta, "login");
  const session = await createSession(db, who.userId, meta, { authMethod: "PIN", terminalId: terminal.id });
  const replaced = opts.replacesToken ? await revokeToken(db, opts.replacesToken) : false;
  await db.user.update({ where: { id: who.userId }, data: { lastLoginAt: new Date() } });
  await db.auditLog.create({ data: { organizationId: who.organizationId, outletId: terminal.outletId, actorId: who.userId, action: "PIN_LOGIN", entityType: "Session", entityId: session.sessionId, after: JSON.stringify({ terminalId: terminal.id, replacedSession: replaced }), ip: meta.ip, userAgent: meta.userAgent } });
  return { session, user: { id: who.userId, name: who.name, organizationId: who.organizationId } };
}

/** Lock the terminal: end the current session (the terminal stays enrolled; the lock screen lists who can sign in). */
export async function lockTerminal(db: PrismaClient, token: string | undefined | null, terminal: ResolvedTerminal | null, meta: Meta = {}): Promise<{ locked: boolean }> {
  if (!token) return { locked: false };
  const session = await db.session.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: { select: { organizationId: true } } } });
  const revoked = await revokeToken(db, token);
  if (revoked && session) {
    await db.auditLog.create({ data: { organizationId: session.user.organizationId, outletId: terminal?.outletId ?? null, actorId: session.userId, action: "TERMINAL_LOCKED", entityType: "Session", entityId: session.id, after: JSON.stringify({ terminalId: terminal?.id ?? session.terminalId ?? null }), ip: meta.ip, userAgent: meta.userAgent } });
  }
  return { locked: revoked };
}

// ---------------------------------------------------------------------------------------------------------------
// In-place approvals

const approveSchema = z.object({ approverId: z.string().min(1), pin: z.string().min(1).max(PIN_MAX_LENGTH + 2), scope: z.string().refine(isPinApprovalScope, "Unknown approval scope"), targetId: z.string().min(1) }).strict();

/** The permission an approver must hold at the outlet for a scope (the acting service checks the rest). */
const SCOPE_PERMISSION: Record<PinApprovalScope, Parameters<typeof can>[1]> = { "order.discount": "order.discount", "order.cancel_sent": "order.cancel" };

export type ApprovalGrant = { token: string; scope: PinApprovalScope; targetId: string; approver: { id: string; name: string }; expiresAt: Date };

/**
 * A senior person approves ONE action on ONE record for the signed-in requester at this terminal. The approver must
 * be someone else, hold the scope's permission at the outlet and outrank the requester there. Returns a one-shot
 * token valid PIN_APPROVAL_TTL_SECONDS; the acting service consumes it (consumePinApprovalTx) and re-checks the
 * approver's authority at that moment.
 */
export async function grantPinApproval(db: PrismaClient, terminal: ResolvedTerminal, requester: AccessContext, input: z.input<typeof approveSchema>, meta: Meta = {}, now = new Date()): Promise<ApprovalGrant> {
  const { approverId, pin, scope, targetId } = approveSchema.parse(input) as { approverId: string; pin: string; scope: PinApprovalScope; targetId: string };
  if (requester.organizationId !== terminal.organizationId) throw new UnauthorizedError("This terminal belongs to another restaurant");
  if (approverId === requester.userId) throw new ForbiddenError("You cannot approve your own request; ask a manager or the owner");
  const approver = await verifyPinAt(db, terminal, approverId, pin, meta, "approval", now);
  const approverCtx = await buildAccessContext(db, approver.userId);
  const outletId = terminal.outletId;
  const refuse = async (reason: string) => {
    await db.auditLog.create({ data: { organizationId: terminal.organizationId, outletId, actorId: requester.userId, action: "PIN_APPROVAL_FAILED", entityType: "PinApproval", after: JSON.stringify({ terminalId: terminal.id, approverId: approver.userId, scope, targetId, reason }), ip: meta.ip, userAgent: meta.userAgent } });
    throw new ForbiddenError(`${approver.name} cannot approve this: ${reason}`);
  };
  if (!can(approverCtx, SCOPE_PERMISSION[scope], outletId)) await refuse("they do not hold the permission at this outlet");
  if (highestRank(approverCtx, [outletId]) <= highestRank(requester, [outletId])) await refuse("they do not outrank you here");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + PIN_APPROVAL_TTL_SECONDS * 1000);
  const row = await db.pinApproval.create({ data: { organizationId: terminal.organizationId, outletId, terminalId: terminal.id, approverId: approver.userId, requesterId: requester.userId, scope, targetId, tokenHash: hashToken(token), expiresAt } });
  await db.auditLog.create({ data: { organizationId: terminal.organizationId, outletId, actorId: approver.userId, action: "PIN_APPROVAL_GRANTED", entityType: "PinApproval", entityId: row.id, after: JSON.stringify({ terminalId: terminal.id, requesterId: requester.userId, scope, targetId, expiresAt }), ip: meta.ip, userAgent: meta.userAgent } });
  return { token, scope, targetId, approver: { id: approver.userId, name: approver.name }, expiresAt };
}

export type ConsumedApproval = { approvalId: string; approverId: string; approverCtx: AccessContext };

/**
 * Consume an approval token inside the acting service's transaction: it must be for this scope, this record, this
 * outlet and this requester, unused and unexpired; the approver must still be active. Marking it used is an atomic
 * compare-and-set, so two requests racing with one token get exactly one approval between them.
 */
export async function consumePinApprovalTx(tx: Prisma.TransactionClient, input: { token: string; scope: PinApprovalScope; targetId: string; outletId: string; requester: AccessContext }, now = new Date()): Promise<ConsumedApproval> {
  const row = await tx.pinApproval.findUnique({ where: { tokenHash: hashToken(input.token) } });
  const matches = row && row.organizationId === input.requester.organizationId && row.requesterId === input.requester.userId && row.scope === input.scope && row.targetId === input.targetId && row.outletId === input.outletId;
  if (!row || !matches) throw new ForbiddenError("The approval does not match this action; ask for it again");
  if (row.expiresAt.getTime() <= now.getTime()) throw new ForbiddenError("The approval has expired; ask for it again");
  const used = await tx.pinApproval.updateMany({ where: { id: row.id, usedAt: null }, data: { usedAt: now } });
  if (used.count !== 1) throw new ForbiddenError("The approval was already used; ask for it again");
  const approverCtx = await buildAccessContext(tx, row.approverId).catch(() => null);
  if (!approverCtx) throw new ForbiddenError("The approver's account is no longer active");
  await tx.auditLog.create({ data: { organizationId: row.organizationId, outletId: row.outletId, actorId: input.requester.userId, action: "PIN_APPROVAL_USED", entityType: "PinApproval", entityId: row.id, after: JSON.stringify({ approverId: row.approverId, scope: row.scope, targetId: row.targetId }) } });
  return { approvalId: row.id, approverId: row.approverId, approverCtx };
}

/** Housekeeping: drop expired / used approvals older than a day (nothing of value is in them). */
export async function purgeStalePinApprovals(db: PrismaClient, now = new Date()): Promise<number> {
  const res = await db.pinApproval.deleteMany({ where: { OR: [{ expiresAt: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } }, { usedAt: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } }] } });
  return res.count;
}

// ---------------------------------------------------------------------------------------------------------------
// Where a counter goes when its session has ended

/** Query flag on /login that keeps the password form even on an enrolled counter ("Sign in with a password instead"). */
export const PASSWORD_SIGN_IN_PARAM = "password";

/**
 * The PIN lock screen path for a browser that should resume with a PIN instead of the password form, or null.
 *
 * Sessions end on a timer (idle sign-out) or by hand (Lock). Every screen then sends the browser to /login; on an
 * enrolled, unrevoked terminal where at least one person can use a PIN right now, /login forwards here instead, so a
 * cashier back from a break types a PIN rather than an email and password. Nothing is granted: the lock screen still
 * needs a valid PIN, and a browser that is not a terminal (or a terminal nobody has a PIN on) keeps the password form.
 */
export async function counterLockPath(db: PrismaClient, terminalToken: string | undefined | null, next: string | null | undefined, now = new Date()): Promise<string | null> {
  const terminal = await resolveTerminal(db, terminalToken, now);
  if (!terminal) return null;
  const profiles = await listPinProfiles(db, terminal, now);
  if (!profiles.some((p) => !p.locked)) return null;
  return next ? `/lock?next=${encodeURIComponent(safeReturnPath(next))}` : "/lock";
}
