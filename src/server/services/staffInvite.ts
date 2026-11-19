/**
 * Invitation e-mail for a new team member (audit PA-03): the one-time link to choose a password, sent through the organization's
 * connected e-mail provider.
 *
 * The link is a credential, so the message is sent straight to the provider and never written down: the outbox row records that an
 * invitation was sent (who to, masked, when, with what outcome) and nothing that would let anyone sign in. For the same reason it is
 * attempted once; if it fails, the creator still holds the link to copy, or can send a new invitation (which retires the old link).
 */
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError, ValidationError } from "@/server/db/scope";
import { can } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { maskEmail, normalizeEmail } from "@/integrations/messaging";
import { IntegrationError, safeMessage } from "@/integrations/http";
import { effectiveMode, messagingFor, recordHealth } from "@/server/services/integrations";
import { guestBaseUrl } from "@/server/services/masterData";
import { issuePasswordLink } from "@/server/services/staff";
import { currentEdition } from "@/server/config/edition";
import { desktopOrigin } from "@/server/auth/accountMail";
import { brandedEmail, mailTime } from "@/server/auth/mailTemplate";
import { log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";

export type PasswordLinkSent = { userId: string; email: string; name?: string; token: string; purpose: "SETUP" | "RESET"; expiresAt: Date | string };
export type InviteOutcome = { sent: boolean; to: string; deliveryId: string | null; status: "SENT" | "FAILED" | "NOT_SENT"; reason?: string };

export const NO_PUBLIC_ADDRESS_MESSAGE = "The public address of this app (PUBLIC_BASE_URL) is not set, so a link that works from the person's own phone cannot be built";
export const NO_EMAIL_PROVIDER_MESSAGE = "No e-mail provider is connected (Integrations > Messaging). Copy the link and send it yourself.";

/**
 * The origin a password link is built on: the operator's PUBLIC_BASE_URL, reduced to its origin. Never a request's Host header
 * (a forged one would put an attacker's address into a credential link). Null when it is unset or not an address a link may use.
 */
export function passwordLinkBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.PUBLIC_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (url.username || url.password) return null;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * Everything that can be checked before a link is issued, so a missing provider or address does not cost the user their old link.
 *
 * The link's address: the operator's public address; on the installed desktop app without one, the app's own address on
 * the RESTORA computer (Owner, 2026-11-19). That link only opens on that computer, so the e-mail then also carries the
 * one-time code to paste into RESTORA there (Forgot password > Enter a reset code), exactly like a desktop password-reset
 * e-mail. A shared (hosted) deployment without a public address still refuses: no link it could build would work.
 */
async function inviteSetup(ctx: AccessContext, db: PrismaClient) {
  const pub = guestBaseUrl();
  const local = pub ? null : desktopOrigin();
  const base = pub ?? local;
  if (!base) throw new ValidationError(NO_PUBLIC_ADDRESS_MESSAGE);
  const m = await messagingFor(db, ctx.organizationId, "EMAIL");
  if (!m) throw new ValidationError(NO_EMAIL_PROVIDER_MESSAGE);
  return { base, m, localOnly: !pub };
}

export type InviteOptions = {
  /** The origin to build the copyable link on (PUBLIC_BASE_URL), or null: the screen then uses the address it is open on. */
  linkBase: string | null;
  /** True on the installed desktop app without a public address: a link only opens on the RESTORA computer itself. */
  linkLocalOnly: boolean;
  /** Whether "Invite" can e-mail the link right now, and when it cannot, why (settings are named, never their values). */
  email: { available: boolean; reason?: string };
};

/**
 * What the Team screen can offer for getting a setup link to a person, decided before anyone clicks: the address the link is
 * built on and whether an invitation e-mail can be sent at all. The copyable one-time link works either way.
 */
export async function inviteOptions(ctx: AccessContext, db: PrismaClient = prisma): Promise<InviteOptions> {
  // The service checks for itself (the route declares the same): it describes this deployment's e-mail set-up.
  if (!can(ctx, "staff.manage") && !can(ctx, "role.manage")) throw new ForbiddenError('Missing permission "staff.manage"');
  const linkBase = passwordLinkBase();
  const linkLocalOnly = !linkBase && currentEdition() === "desktop";
  let reason: string | undefined;
  try {
    await inviteSetup(ctx, db);
  } catch (e) {
    reason = e instanceof ValidationError ? e.message : "E-mail delivery could not be checked. Copy the link and send it yourself.";
  }
  return { linkBase, linkLocalOnly, email: reason ? { available: false, reason } : { available: true } };
}

/** E-mail a link that already exists (the one just shown to the creator). */
export async function emailPasswordLink(ctx: AccessContext, link: PasswordLinkSent, db: PrismaClient = prisma): Promise<InviteOutcome> {
  const to = normalizeEmail(link.email);
  if (!to) return { sent: false, to: "", deliveryId: null, status: "NOT_SENT", reason: "The person has no valid e-mail address" };
  const masked = maskEmail(to);
  let setup;
  try {
    setup = await inviteSetup(ctx, db);
  } catch (e) {
    return { sent: false, to: masked, deliveryId: null, status: "NOT_SENT", reason: e instanceof ValidationError ? e.message : safeMessage(e) };
  }
  const { base, m, localOnly } = setup;
  const org = await db.organization.findUnique({ where: { id: ctx.organizationId }, select: { name: true } });
  const inviter = ctx.userId === "system" ? null : (await db.user.findUnique({ where: { id: ctx.userId }, select: { name: true } }))?.name ?? null;
  const url = `${base}/set-password#token=${encodeURIComponent(link.token)}`;
  const expires = new Date(link.expiresAt).toUTCString();
  const setupText = link.purpose === "SETUP" ? "set your password and sign in" : "choose a new password";
  const subject = link.purpose === "SETUP" ? `Your ${org?.name ?? "RESTORA"} account is ready` : `Choose a new password for ${org?.name ?? "RESTORA"}`;
  const restaurant = org?.name ?? "RESTORA";
  const intro = `Hello${link.name ? ` ${link.name}` : ""}, ${inviter ? `${inviter} has` : "you have been"} ${link.purpose === "SETUP" ? "invited you to" : "sent you a link for"} ${restaurant}.`;
  const how = localOnly
    ? `RESTORA runs on the restaurant's computer. Open this e-mail on that computer and use the button to ${setupText}. Or, on that computer, open RESTORA, choose "Forgot password", then "Enter a reset code", and paste the code below. Either works once and expires at ${mailTime(new Date(link.expiresAt))}.`
    : `Use the button below to ${setupText}. The link works once and expires on ${expires}.`;
  const { text, html } = brandedEmail({
    title: link.purpose === "SETUP" ? `Welcome to ${restaurant}` : `Choose a new password for ${restaurant}`,
    lines: [intro, how],
    action: { label: link.purpose === "SETUP" ? "Set my password" : "Choose a new password", url },
    ...(localOnly ? { code: { label: link.purpose === "SETUP" ? "Setup code" : "Reset code", value: link.token } } : {}),
    footer: ["If you were not expecting this, ignore this message.", "RESTORA never asks for your password or this link by phone or chat."],
  });
  const body = text;

  const key = `staffinvite:${link.userId}:${new Date(link.expiresAt).getTime()}`;
  let delivery = await db.integrationDelivery.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } });
  if (delivery) return { sent: delivery.status === "SENT", to: masked, deliveryId: delivery.id, status: delivery.status === "SENT" ? "SENT" : "FAILED", reason: delivery.lastError ?? undefined };
  delivery = await db.integrationDelivery.create({
    data: {
      organizationId: ctx.organizationId, kind: "MESSAGE", provider: m.connection.provider, mode: effectiveMode(m.connection), idempotencyKey: key, target: masked,
      payload: JSON.stringify({ template: "STAFF_INVITE", channel: "EMAIL", purpose: "TRANSACTIONAL", subject, body: "The invitation link is not stored. Send a new invitation to try again." }),
      sourceType: "User", sourceId: link.userId, maxAttempts: 1,
    },
  });
  try {
    const sent = await m.provider.send({ channel: "EMAIL", to, subject, body, html }, { idempotencyKey: key });
    await recordHealth(db, m.connection.id, true);
    await db.integrationDelivery.update({ where: { id: delivery.id }, data: { status: "SENT", attempts: 1, providerRef: sent.providerRef, sentAt: new Date(), lastError: null, nextAttemptAt: null } });
    await db.$transaction((tx) => writeAudit(tx, ctx, { action: "MESSAGE_SEND", entityType: "User", entityId: link.userId, after: { template: "STAFF_INVITE", target: masked, provider: m.connection.provider, status: "SENT" } }));
    return { sent: true, to: masked, deliveryId: delivery.id, status: "SENT" };
  } catch (e) {
    inc("restora_integration_failures_total", { kind: "message" });
    log.warn("staff invitation e-mail failed", { event: "integration_failed", kind: "MESSAGE", deliveryId: delivery.id, provider: delivery.provider, retryable: e instanceof IntegrationError ? e.retryable : true, error: e });
    await recordHealth(db, m.connection.id, false, e);
    await db.integrationDelivery.update({ where: { id: delivery.id }, data: { status: "FAILED", attempts: 1, lastError: safeMessage(e), nextAttemptAt: null } });
    await db.$transaction((tx) => writeAudit(tx, ctx, { action: "MESSAGE_SEND", entityType: "User", entityId: link.userId, after: { template: "STAFF_INVITE", target: masked, provider: m.connection.provider, status: "FAILED", error: safeMessage(e) } }));
    return { sent: false, to: masked, deliveryId: delivery.id, status: "FAILED", reason: safeMessage(e) };
  }
}

/**
 * Issue a fresh link for somebody (same authority as the "password link" action; the old link stops working) and e-mail it.
 * The link is returned either way, so a failed e-mail never leaves the person without a way in.
 */
export async function sendStaffInvite(ctx: AccessContext, userId: string, db: PrismaClient = prisma) {
  await inviteSetup(ctx, db); // refuse before the old link is retired
  const link = await issuePasswordLink(ctx, userId, db);
  const user = await db.user.findUnique({ where: { id: userId }, select: { name: true } });
  const invite = await emailPasswordLink(ctx, { ...link, name: user?.name }, db);
  return { link, invite };
}
