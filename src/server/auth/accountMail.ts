/**
 * Who sends account email (password reset, address verification, security
 * notices) for an organization:
 *
 *  1. the deployment's own Resend settings (RESEND_API_KEY, RESEND_FROM,
 *     PUBLIC_BASE_URL), when the operator configured them; otherwise
 *  2. the e-mail provider the organization connected under Integrations ›
 *     Messaging (its key is stored encrypted and decrypted only for the call).
 *     This is how an installed desktop, which has no deployment secrets, sends
 *     its own account email.
 *
 * Nothing pretends to send: with neither, the answer is null and callers say so.
 * Links need an address the recipient can open. That is PUBLIC_BASE_URL, or, on
 * the desktop edition, the app's own loopback address (it only opens on the
 * RESTORA computer, so those messages also carry the code to paste).
 */
import { isDemoOrganization } from "@/server/services/demo";
import type { PrismaClient } from "@prisma/client";
import { currentEdition } from "@/server/config/edition";
import { PasswordEmailError, resendPasswordConfig, resendPasswordProblems, type ResendMessage } from "@/server/auth/passwordResetMail";
import { EMAIL_SETTINGS, securityMailer, securityMailerOverride } from "@/server/auth/securityMail";

export type AccountMailer = {
  source: "deployment" | "organization";
  /** Origin for links, or null when this deployment has no address a link could use. */
  baseUrl: string | null;
  /** True when baseUrl only opens on the computer running RESTORA (desktop loopback). */
  localOnly: boolean;
  send: (msg: ResendMessage) => Promise<void>;
};

/** The installed app's own address (the Electron main process starts the server on 127.0.0.1:PORT and loads it as http://localhost:PORT). */
export function desktopOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  if (currentEdition(env) !== "desktop") return null;
  const port = Number(env.PORT);
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? `http://localhost:${port}` : null;
}

function publicBase(env: NodeJS.ProcessEnv): string | null {
  const raw = env.PUBLIC_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

async function organizationMailer(db: PrismaClient, organizationId: string, env: NodeJS.ProcessEnv): Promise<AccountMailer | null> {
  // Loaded on demand: the integrations service is large and most requests never need it for account email.
  const { messagingFor, recordHealth } = await import("@/server/services/integrations");
  const m = await messagingFor(db, organizationId, "EMAIL");
  if (!m) return null;
  const pub = publicBase(env);
  const local = pub ? null : desktopOrigin(env);
  return {
    source: "organization",
    baseUrl: pub ?? local,
    localOnly: !pub && !!local,
    send: async (msg) => {
      try {
        await m.provider.send({ channel: "EMAIL", to: msg.to, subject: msg.subject, body: msg.text, html: msg.html });
      } catch (e) {
        await recordHealth(db, m.connection.id, false, e).catch(() => undefined);
        throw new PasswordEmailError("Email was not accepted");
      }
      await recordHealth(db, m.connection.id, true).catch(() => undefined);
    },
  };
}

/** The sender for this organization's account email, or null when there is none. */
export async function accountMailerFor(db: PrismaClient, organizationId: string, env: NodeJS.ProcessEnv = process.env): Promise<AccountMailer | null> {
  // Nothing leaves the public demo restaurant (services/demo.ts).
  if (await isDemoOrganization(db, organizationId)) return null;
  const forced = securityMailerOverride();
  if (forced !== undefined) return forced ? { source: "deployment", baseUrl: forced.baseUrl, localOnly: false, send: forced.send } : null;
  const deployment = securityMailer(env);
  if (deployment) return { source: "deployment", baseUrl: deployment.baseUrl, localOnly: false, send: deployment.send };
  return organizationMailer(db, organizationId, env);
}

/**
 * Whether the public forgot-password page may offer email at all. It must not
 * depend on which account is asked about: the deployment's own settings count
 * everywhere; an organization's connected provider counts only on the desktop
 * edition, where the one restaurant on the computer is the whole deployment.
 */
export async function resetEmailAvailable(db: PrismaClient, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const forced = securityMailerOverride();
  if (forced !== undefined) return forced !== null;
  if (resendPasswordConfig(env)) return true;
  if (!desktopOrigin(env)) return false;
  const orgs = await db.organization.findMany({ select: { id: true }, take: 2 });
  if (orgs.length !== 1) return false;
  const mailer = await organizationMailer(db, orgs[0].id, env);
  return !!mailer?.baseUrl;
}

export type EmailDeliveryStatus = { configured: boolean; source: "deployment" | "organization" | null; problems: string[] };

/** What the signed-in security page shows about email delivery. Names settings, never values. */
export async function emailDeliveryStatusFor(db: PrismaClient, organizationId: string, env: NodeJS.ProcessEnv = process.env): Promise<EmailDeliveryStatus> {
  const mailer = await accountMailerFor(db, organizationId, env);
  if (mailer) {
    return { configured: true, source: mailer.source, problems: mailer.baseUrl ? [] : ["PUBLIC_BASE_URL is not set: notices are sent, but links (password reset, address confirmation) cannot be built"] };
  }
  const problems = resendPasswordProblems(env);
  const missing = EMAIL_SETTINGS.filter((k) => !env[k]?.trim()).join(", ");
  return {
    configured: false,
    source: null,
    problems: problems.length ? problems : [`No e-mail provider is connected under Integrations › Messaging${currentEdition(env) === "hosted" && missing ? `, and the server settings are not set (${missing})` : ""}`],
  };
}
