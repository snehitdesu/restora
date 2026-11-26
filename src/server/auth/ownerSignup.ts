/**
 * Restaurant-owner sign-up from the website (/signup): a new owner creates a RESTORA workspace for a new restaurant
 * without an operator, a terminal or another restaurant's help.
 *
 *  1. request  — organization, first outlet, owner name and email. A one-time link is emailed; only a pending
 *                OwnerSignup row exists (no organization, no user, no password). The answer is the same whether or not
 *                the email already has an account: an existing account gets a "you already have an account" email
 *                instead of a link (no account enumeration).
 *  2. check    — the page the link opens asks what state the link is in (ready / expired / used / invalid / closed).
 *  3. complete — the owner chooses a password (RESTORA's policy, hashed with RESTORA's hasher) and the workspace is
 *                created in ONE transaction: organization, first outlet, verified active owner, organization-wide OWNER
 *                membership, SIGNUP audit row. The link is consumed in the same transaction, so a retry or a second
 *                tab cannot create a second workspace.
 *
 * Every id, the role and the membership scope are decided here; the public input carries none of them (strict
 * schemas). The first-run bootstrap (services/bootstrap.ts) is unrelated and untouched: it still refuses any non-empty
 * database, while sign-up provisions a new tenant next to existing ones.
 *
 * Optional starter data (complete step): only for an address the operator named in RESTORA_SIGNUP_STARTER_DATA_EMAILS,
 * with RESTORA_SIGNUP_STARTER_DATA on, may the owner tick "Start with the Coders' Cafe starter data". The existing importer (services/codersCafeData.ts, the same one RESTORA Desktop's first run uses)
 * then runs as the new owner INSIDE the creating transaction, against the outlet created there: workspace and data
 * commit together or not at all (the link is not used up either), so a failed import never leaves a half-filled
 * workspace. The dataset is one real café's business data (recipes, purchase prices, suppliers), so the hosted Menu
 * screen does not offer it and sign-up offers it only while the operator's switch is on.
 *
 * Operator switches: RESTORA_SIGNUP_ENABLED (closed unless "true" / "1"; never on RESTORA Desktop) and the deployment's
 * account-email settings (RESEND_API_KEY, RESEND_FROM or EMAIL_FROM, optional RESEND_BASE_URL, PUBLIC_BASE_URL) — without a way to email the link, sign-up reports
 * itself as temporarily unavailable rather than create anything. Raw tokens and passwords are never logged or stored.
 */
import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { PASSWORD_MAX_BYTES } from "@/constants/password";
import { ConflictError, ValidationError } from "@/server/db/scope";
import { hashPassword } from "@/server/auth/password";
import { assertPasswordPolicy } from "@/server/auth/account";
import { generateToken, hashToken, createSession, type CreatedSession } from "@/server/auth/session";
import { RAW_TOKEN_PATTERN } from "@/server/auth/passwordTokens";
import { brandedEmail, mailTime } from "@/server/auth/mailTemplate";
import { postResendEmail, resendPasswordConfig, type ResendMessage } from "@/server/auth/passwordResetMail";
import { runInTx } from "@/server/services/_workflow";
import { log } from "@/server/observability/log";
import { buildAccessContext } from "@/server/auth/context";
import { codersCafeDataBundled, importCodersCafeData, type CafeImportResult } from "@/server/services/codersCafeData";
import { completeSetup } from "@/server/services/setup";
import {
  SIGNUP_CLOSED_MESSAGE, SIGNUP_EMAIL_TAKEN_MESSAGE, SIGNUP_LINK_MESSAGES, SIGNUP_SENT_MESSAGE, SIGNUP_STARTER_FAILED_MESSAGE, SIGNUP_STARTER_NOT_OFFERED_MESSAGE,
  SIGNUP_UNAVAILABLE_MESSAGE, type SignupLinkState,
} from "@/constants/signup";

export { SIGNUP_CLOSED_MESSAGE, SIGNUP_EMAIL_TAKEN_MESSAGE, SIGNUP_LINK_MESSAGES, SIGNUP_SENT_MESSAGE, SIGNUP_UNAVAILABLE_MESSAGE, type SignupLinkState };

type Meta = { ip?: string; userAgent?: string };

/** The app's defaults for a new restaurant (the same as the first-run bootstrap). */
export const SIGNUP_TIMEZONE = "Asia/Kolkata";
export const SIGNUP_CURRENCY = "INR";
/** How long an emailed sign-up link works. */
export const SIGNUP_LINK_TTL_MS = 24 * 60 * 60 * 1000;
/** Used and expired requests are deleted this long after they expire (housekeeping). */
export const SIGNUP_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

// ---------------- Operator switches ----------------

export type SignupAvailability = "open" | "closed" | "unavailable";

/** The operator's kill switch. Closed unless RESTORA_SIGNUP_ENABLED is "true" or "1"; always closed on RESTORA Desktop. */
export function signupEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.AHAROS_DESKTOP === "1") return false;
  const v = env.RESTORA_SIGNUP_ENABLED?.trim().toLowerCase();
  return v === "true" || v === "1";
}

/** The exact addresses an operator approved for the starter data (RESTORA_SIGNUP_STARTER_DATA_EMAILS, comma-separated). */
export function signupStarterDataEmails(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set((env.RESTORA_SIGNUP_STARTER_DATA_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter((e) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e)));
}

/**
 * Whether the last sign-up step offers the Coders' Cafe starter data to the owner of this (verified) sign-up email.
 * The dataset is one real café's recipes, purchase prices, stock count and suppliers (GSTINs, a trader's phone and
 * email, addresses, invoice references), so the switch alone never offers it to the public: it needs sign-up open,
 * RESTORA_SIGNUP_STARTER_DATA "true" / "1", AND the address named exactly in RESTORA_SIGNUP_STARTER_DATA_EMAILS. The
 * address is the one the emailed link proved, never one the browser sends. No wildcards or domains. A build without the
 * real files (the Antideploy upload ships invented stand-ins) never offers it.
 */
export function signupStarterDataOffered(email: string, env: NodeJS.ProcessEnv = process.env, bundled: boolean = codersCafeDataBundled()): boolean {
  // A build with the invented stand-ins (the Antideploy upload) has no real data to offer.
  if (!bundled || !signupEnabled(env)) return false;
  const v = env.RESTORA_SIGNUP_STARTER_DATA?.trim().toLowerCase();
  if (v !== "true" && v !== "1") return false;
  return signupStarterDataEmails(env).has(email.trim().toLowerCase());
}

/** Sends one sign-up email (the link, or the "you already have an account" notice). Throws when not accepted. */
export type SignupMailer = (msg: ResendMessage) => Promise<void>;
let mailerOverride: SignupMailer | null = null;
/** Tests replace the sender; null restores the deployment's Resend sender. */
export function setSignupMailer(fn: SignupMailer | null): void {
  mailerOverride = fn;
}

function signupMailer(env: NodeJS.ProcessEnv = process.env): { send: SignupMailer; baseUrl: string } | null {
  const cfg = resendPasswordConfig(env);
  const baseUrl = cfg?.baseUrl ?? publicBaseUrl(env);
  if (mailerOverride) return baseUrl ? { send: mailerOverride, baseUrl } : null;
  if (!cfg) return null;
  return { send: (msg) => postResendEmail(cfg, msg, globalThis.fetch, "Sign-up email was not accepted"), baseUrl: cfg.baseUrl };
}

function publicBaseUrl(env: NodeJS.ProcessEnv): string | null {
  try {
    const u = new URL(env.PUBLIC_BASE_URL?.trim() ?? "");
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    return u.protocol === "https:" || (u.protocol === "http:" && local) ? u.origin : null;
  } catch {
    return null;
  }
}

/** What /signup shows: the form, a closed-registration page, or "temporarily unavailable" (no way to email the link). */
export function signupAvailability(env: NodeJS.ProcessEnv = process.env): SignupAvailability {
  if (!signupEnabled(env)) return "closed";
  return signupMailer(env) ? "open" : "unavailable";
}


/** 403: the operator has not opened sign-up (a property of the site, not of any account). */
export class SignupClosedError extends Error {
  status = 403;
  constructor(message = SIGNUP_CLOSED_MESSAGE) {
    super(message);
    this.name = "SignupClosedError";
  }
}

/** 503: email is not set up, or the provider refused the message. Nothing was left behind. */
export class SignupUnavailableError extends Error {
  status = 503;
  retryAfterSeconds = 60;
  constructor(message = SIGNUP_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "SignupUnavailableError";
  }
}

function assertOpen(env: NodeJS.ProcessEnv = process.env): { send: SignupMailer; baseUrl: string } {
  if (!signupEnabled(env)) throw new SignupClosedError();
  const mailer = signupMailer(env);
  if (!mailer) throw new SignupUnavailableError();
  return mailer;
}

// ---------------- 1. Request a link ----------------

const name = (label: string) =>
  z
    .string({ required_error: `Enter ${label}`, invalid_type_error: `Enter ${label}` })
    .transform((v) => v.normalize("NFC").replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, `Enter ${label}`).max(120, `Use at most 120 characters for ${label}`).regex(/^[^\u0000-\u001f\u007f<>]+$/, `Use letters, numbers and ordinary punctuation for ${label}`));

/** Strict: an organizationId, userId, role, outlet code or anything else in the request is refused (422). */
export const signupRequestSchema = z
  .object({
    organizationName: name("the restaurant or organization name"),
    outletName: name("the first outlet name"),
    ownerName: name("your name"),
    email: z
      .string({ required_error: "Enter your email address" })
      .trim()
      .toLowerCase()
      .pipe(z.string().min(1, "Enter your email address").max(200, "That email address is too long").email("Enter a valid email address")),
  })
  .strict();
export type SignupRequestInput = z.input<typeof signupRequestSchema>;

/** The link the email carries. The token is in the fragment: browsers never send it to the server or in a Referer. */
export function signupCompleteUrl(baseUrl: string, token: string): string {
  const url = new URL("/signup/complete", `${baseUrl.replace(/\/+$/, "")}/`);
  url.hash = `token=${token}`;
  return url.toString();
}

function linkMessage(m: { to: string; ownerName: string; organizationName: string; token: string; expiresAt: Date; baseUrl: string }): ResendMessage {
  const { text, html } = brandedEmail({
    title: "Create your RESTORA workspace",
    lines: [
      `${m.ownerName}, someone (we hope you) asked to create a RESTORA workspace for "${m.organizationName}" with ${m.to}.`,
      `Use the button below to confirm this address and choose your password. The link works once and expires at ${mailTime(m.expiresAt)}.`,
    ],
    action: { label: "Confirm email and continue", url: signupCompleteUrl(m.baseUrl, m.token) },
    footer: ["If you did not ask for this, ignore this email: nothing is created without this link.", "RESTORA never asks for your password or this link by phone or chat."],
  });
  return { to: m.to, subject: "Confirm your email to create your RESTORA workspace", text, html };
}

function existingAccountMessage(m: { to: string; baseUrl: string }): ResendMessage {
  const base = m.baseUrl.replace(/\/+$/, "");
  const { text, html } = brandedEmail({
    title: "You already have a RESTORA account",
    lines: [
      `Someone asked to create a new RESTORA workspace with ${m.to}, but this address already signs in to RESTORA, so no new workspace was started.`,
      "An email address can belong to one RESTORA workspace. Sign in with it, or use a different address for the new restaurant.",
    ],
    action: { label: "Sign in", url: `${base}/login` },
    footer: [`Forgot your password? Reset it at ${base}/forgot-password.`, "If you did not ask for this, you can ignore this email."],
  });
  return { to: m.to, subject: "You already have a RESTORA account", text, html };
}

/**
 * Validate, then email either a one-time link (new address) or an "already registered" notice (existing address).
 * Both paths send exactly one email and give the same answer. When the provider refuses the message, the pending row
 * is removed and SignupUnavailableError is thrown, so nothing is left behind and the person is told to try later.
 * The route applies the kill switch, origin check, body cap and per-IP / per-email rate limits before this runs.
 */
export async function requestOwnerSignup(db: PrismaClient, input: unknown, meta: Meta = {}, now = new Date()): Promise<{ message: string; expiresInHours: number }> {
  const mailer = assertOpen();
  const data = signupRequestSchema.parse(input);
  const email = data.email;
  // tenant-scope: an anonymous request has no organization yet; email is unique across RESTORA, only existence is read
  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) {
    try {
      await mailer.send(existingAccountMessage({ to: email, baseUrl: mailer.baseUrl }));
    } catch {
      log.warn("sign-up notice not delivered", { event: "signup_delivery_failed", kind: "existing_account" });
      throw new SignupUnavailableError();
    }
    return { message: SIGNUP_SENT_MESSAGE, expiresInHours: SIGNUP_LINK_TTL_MS / 3_600_000 };
  }
  const token = generateToken();
  const expiresAt = new Date(now.getTime() + SIGNUP_LINK_TTL_MS);
  const row = await runInTx(db, async (tx) => {
    // A new request replaces this address's earlier unused links ("send again" invalidates the older email).
    await tx.ownerSignup.deleteMany({ where: { email, usedAt: null } });
    return tx.ownerSignup.create({
      data: { email, organizationName: data.organizationName, outletName: data.outletName, ownerName: data.ownerName, tokenHash: hashToken(token), expiresAt, createdAt: now },
      select: { id: true },
    });
  });
  try {
    await mailer.send(linkMessage({ to: email, ownerName: data.ownerName, organizationName: data.organizationName, token, expiresAt, baseUrl: mailer.baseUrl }));
  } catch {
    log.warn("sign-up link not delivered", { event: "signup_delivery_failed", kind: "link", ip: meta.ip });
    await db.ownerSignup.delete({ where: { id: row.id } }).catch(() => undefined);
    throw new SignupUnavailableError();
  }
  log.info("sign-up link sent", { event: "signup_requested" });
  return { message: SIGNUP_SENT_MESSAGE, expiresInHours: SIGNUP_LINK_TTL_MS / 3_600_000 };
}

// ---------------- 2. Check a link ----------------

const tokenSchema = z.object({ token: z.string().max(200) }).strict();

type Pending = { id: string; email: string; organizationName: string; outletName: string; ownerName: string; expiresAt: Date; usedAt: Date | null };

async function findByToken(db: PrismaClient, token: string): Promise<Pending | null> {
  if (!RAW_TOKEN_PATTERN.test(token)) return null;
  return db.ownerSignup.findUnique({ where: { tokenHash: hashToken(token) } });
}

function stateOf(row: Pending | null, now: Date): SignupLinkState {
  if (!row) return "invalid";
  if (row.usedAt) return "used";
  return row.expiresAt.getTime() <= now.getTime() ? "expired" : "ready";
}

/** The state of a link, for the page it opens. Only the holder of the link learns its email and restaurant name. */
export async function checkOwnerSignup(
  db: PrismaClient,
  input: unknown,
  now = new Date(),
): Promise<{ state: SignupLinkState; email?: string; organizationName?: string; outletName?: string; starterDataOffered?: boolean; message?: string }> {
  const { token } = tokenSchema.parse(input);
  if (!signupEnabled()) return { state: "closed", message: SIGNUP_LINK_MESSAGES.closed };
  const row = await findByToken(db, token);
  const state = stateOf(row, now);
  if (state !== "ready" || !row) return { state, message: SIGNUP_LINK_MESSAGES[state as Exclude<SignupLinkState, "ready">] };
  return { state, email: row.email, organizationName: row.organizationName, outletName: row.outletName, starterDataOffered: signupStarterDataOffered(row.email) };
}

// ---------------- 3. Complete: create the workspace ----------------

export const signupCompleteSchema = z
  .object({ token: z.string().max(200), password: z.string().max(PASSWORD_MAX_BYTES * 4), starterData: z.boolean().optional().default(false) })
  .strict();

/**
 * 503: the ticked starter data could not be imported, so nothing was created (the whole transaction rolled back and the
 * link still works). The cause is logged server-side; the page explains and offers a retry or an empty workspace.
 */
export class SignupStarterDataError extends Error {
  status = 503;
  retryAfterSeconds = 1;
  constructor(message = SIGNUP_STARTER_FAILED_MESSAGE) {
    super(message);
    this.name = "SignupStarterDataError";
  }
}

export type SignupStarterSummary = { menuItems: number; materials: number; vendors: number; tablesCreated: string[]; openingStockLines: number; setupCompleted: boolean };

/** Test seam: replaces the importer (to force a failure); null restores the real one. */
let starterImporterOverride: typeof importCodersCafeData | null = null;
export function setSignupStarterImporter(fn: typeof importCodersCafeData | null): void {
  starterImporterOverride = fn;
}

/**
 * The Coders' Cafe data into the workspace created a moment ago in this same transaction, as its new owner. The
 * context comes from the database (the owner's own membership) and the outlet is the one just created: nothing from
 * the request names a tenant. Anything short of a complete import throws, which rolls the whole sign-up back.
 */
async function importStarterData(tx: Prisma.TransactionClient, ownerId: string, outletId: string): Promise<SignupStarterSummary> {
  try {
    const ctx = await buildAccessContext(tx, ownerId);
    const r: CafeImportResult = await (starterImporterOverride ?? importCodersCafeData)(ctx, { outletId }, tx);
    const stock = r.report.records.openingStock;
    const problems = [...stock.conflicts, ...stock.failed];
    if (!r.imported || problems.length) throw new Error(`starter data incomplete (imported=${r.imported}): ${problems.slice(0, 3).join("; ")}`);
    // As on RESTORA Desktop: a restaurant that starts with the full data skips onboarding (whose menu step would refuse a non-empty menu).
    const setup = await completeSetup(ctx, tx);
    return { menuItems: r.menuItems, materials: r.materials, vendors: r.vendors, tablesCreated: r.tablesCreated, openingStockLines: r.openingStock.posted, setupCompleted: setup.setupCompleted };
  } catch (e) {
    log.error("sign-up starter data import failed; the sign-up was rolled back", { event: "signup_starter_failed", error: e });
    throw new SignupStarterDataError();
  }
}

/** The link is not usable; `details.state` tells the page which message to show. */
export class SignupLinkError extends ValidationError {
  constructor(state: Exclude<SignupLinkState, "ready">) {
    super(SIGNUP_LINK_MESSAGES[state], { state });
    this.name = "SignupLinkError";
  }
}

/** First outlet's internal code, chosen by the server: letters and digits of its name (A-Z0-9, up to 12), else MAIN. */
export function outletCodeFor(outletName: string): string {
  const code = outletName.normalize("NFKD").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  return code || "MAIN";
}

const isUniqueViolation = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002";

/**
 * Create the workspace for a usable link and open a session for the new owner. The password policy is checked before
 * the link is consumed (a weak password does not burn it). Inside one serializable transaction: consume the link
 * (a conditional update, so of two concurrent completions exactly one proceeds), refuse an email that meanwhile
 * signs in elsewhere, then create organization, outlet, owner, membership and audit row. Any failure rolls all of it
 * back. The names are cleared from the pending row in the same transaction.
 */
export async function completeOwnerSignup(
  db: PrismaClient,
  input: unknown,
  meta: Meta = {},
  now = new Date(),
): Promise<{ session: CreatedSession; user: { id: string; name: string; email: string; organizationId: string }; organizationId: string; outletId: string; starter: SignupStarterSummary | null }> {
  const { token, password, starterData } = signupCompleteSchema.parse(input);
  if (!signupEnabled()) throw new SignupLinkError("closed");
  const row = await findByToken(db, token);
  const state = stateOf(row, now);
  if (state !== "ready" || !row) throw new SignupLinkError(state as Exclude<SignupLinkState, "ready">);
  // Decided by the address this link was sent to (already proven), not by anything in the request.
  if (starterData && !signupStarterDataOffered(row.email)) throw new ValidationError(SIGNUP_STARTER_NOT_OFFERED_MESSAGE, { fieldErrors: { starterData: [SIGNUP_STARTER_NOT_OFFERED_MESSAGE] } });
  assertPasswordPolicy(password, { email: row.email, name: row.ownerName });
  const passwordHash = await hashPassword(password);

  let created: { organizationId: string; outletId: string; userId: string; starter: SignupStarterSummary | null };
  try {
    created = await runInTx(db, async (tx) => {
      const consumed = await tx.ownerSignup.updateMany({
        where: { id: row.id, usedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now, organizationName: "", outletName: "", ownerName: "" },
      });
      if (consumed.count !== 1) throw new SignupLinkError("used");
      // tenant-scope: global email uniqueness check before a new tenant exists (the unique index is the final guard)
      if (await tx.user.findUnique({ where: { email: row.email }, select: { id: true } })) throw new ConflictError(SIGNUP_EMAIL_TAKEN_MESSAGE);
      const org = await tx.organization.create({ data: { name: row.organizationName, currency: SIGNUP_CURRENCY, timezone: SIGNUP_TIMEZONE } });
      const outlet = await tx.outlet.create({ data: { organizationId: org.id, code: outletCodeFor(row.outletName), name: row.outletName, currency: SIGNUP_CURRENCY, timezone: SIGNUP_TIMEZONE } });
      const owner = await tx.user.create({ data: { organizationId: org.id, email: row.email, name: row.ownerName, passwordHash, active: true, emailVerifiedAt: now } });
      await tx.membership.create({ data: { organizationId: org.id, userId: owner.id, outletId: null, role: "OWNER" } });
      await tx.auditLog.create({
        data: {
          organizationId: org.id, actorId: owner.id, action: "SIGNUP", entityType: "Organization", entityId: org.id, ip: meta.ip, userAgent: meta.userAgent,
          after: JSON.stringify({ outletId: outlet.id, outletCode: outlet.code, ownerId: owner.id, emailVerified: true, source: "website_signup", starterData }),
        },
      });
      const starter = starterData ? await importStarterData(tx, owner.id, outlet.id) : null;
      return { organizationId: org.id, outletId: outlet.id, userId: owner.id, starter };
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw new ConflictError(SIGNUP_EMAIL_TAKEN_MESSAGE);
    throw e;
  }
  const session = await createSession(db, created.userId, meta);
  // tenant-scope: the user created above, in the organization created above
  await db.user.update({ where: { id: created.userId }, data: { lastLoginAt: now } });
  log.info("workspace created from sign-up", { event: "signup_completed", organizationId: created.organizationId, starterData: created.starter !== null });
  return {
    session,
    user: { id: created.userId, name: row.ownerName, email: row.email, organizationId: created.organizationId },
    organizationId: created.organizationId,
    outletId: created.outletId,
    starter: created.starter,
  };
}

// ---------------- Housekeeping ----------------

/** Delete pending sign-ups (used or not) a week after they expired: nothing personal is kept longer than needed. */
export async function purgeOwnerSignups(db: PrismaClient, now = new Date()): Promise<number> {
  const r = await db.ownerSignup.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - SIGNUP_RETENTION_MS) } } });
  return r.count;
}
