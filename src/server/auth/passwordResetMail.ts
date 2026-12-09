/**
 * Account email (password reset, sign-up, security notices) through Resend's emails API
 * (POST <base>/emails), or any relay that speaks it. Settings are read from the environment at send time and are never
 * logged. A send resolves only when the API returns an email id; any other outcome throws, and the caller must not
 * record the link as delivered.
 *
 * Settings (the same names the Resend SDK and hosting platforms use):
 *  - RESEND_API_KEY   the key. A Resend key starts with re_; a relay's own token (RESEND_BASE_URL set) is opaque.
 *  - RESEND_BASE_URL  optional https origin of a Resend-compatible relay (e.g. Antideploy's built-in email relay,
 *                     which sets it together with its key). Unset = https://api.resend.com.
 *  - RESEND_FROM      the sender, "Name <address>"; EMAIL_FROM is read when RESEND_FROM is unset (Antideploy sets
 *                     EMAIL_FROM to the app's own address on its sending domain).
 *  - PUBLIC_BASE_URL  the origin the links in the email point at.
 */
import { brandedEmail, escapeHtml, mailTime } from "@/server/auth/mailTemplate";

export const RESEND_API_ORIGIN = "https://api.resend.com";
/** Resend's own endpoint (the default when RESEND_BASE_URL is unset). */
export const RESEND_EMAILS_URL = `${RESEND_API_ORIGIN}/emails`;

export class PasswordEmailError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PasswordEmailError";
  }
}

/** `baseUrl` is the origin links point at (PUBLIC_BASE_URL); `emailsUrl` is where messages are posted. */
export type ResendPasswordConfig = { apiKey: string; from: string; baseUrl: string; emailsUrl: string };

const isSet = (v: string | undefined): v is string => v !== undefined && v.trim() !== "";

/** "Name <addr@host>" or a bare address. Display names and addresses cannot break the header. */
function validFrom(from: string): boolean {
  if (/[\r\n]/.test(from)) return false;
  return /^(?:[^<>\r\n]+ )?<?[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+>?$/.test(from);
}

function safeBaseUrl(value: string): string | null {
  try {
    const url = new URL(value);
    const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** The sender: RESEND_FROM, else the platform's EMAIL_FROM. */
export function emailFrom(env: NodeJS.ProcessEnv = process.env): string | undefined {
  return isSet(env.RESEND_FROM) ? env.RESEND_FROM : isSet(env.EMAIL_FROM) ? env.EMAIL_FROM : undefined;
}

/**
 * The relay's https origin+path from RESEND_BASE_URL (no credentials, query or fragment), "" when unset, null when set
 * but unusable.
 */
function relayBase(env: NodeJS.ProcessEnv): string | null {
  if (!isSet(env.RESEND_BASE_URL)) return "";
  try {
    const url = new URL(env.RESEND_BASE_URL.trim());
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/** Where messages are posted: <RESEND_BASE_URL>/emails (as the Resend SDK does), else Resend's own endpoint. */
export function resendEmailsUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const base = relayBase(env);
  if (base === null) return null;
  return base ? `${base}/emails` : RESEND_EMAILS_URL;
}

/** Complete, usable email settings, or null when account email must stay off. */
export function resendPasswordConfig(env: NodeJS.ProcessEnv = process.env): ResendPasswordConfig | null {
  if (resendPasswordProblems(env).length > 0) return null;
  const from = emailFrom(env);
  const emailsUrl = resendEmailsUrl(env);
  if (!isSet(env.RESEND_API_KEY) || !from || !emailsUrl || !isSet(env.PUBLIC_BASE_URL)) return null;
  const baseUrl = safeBaseUrl(env.PUBLIC_BASE_URL.trim());
  if (!baseUrl) return null;
  return { apiKey: env.RESEND_API_KEY.trim(), from: from.trim(), baseUrl, emailsUrl };
}

/**
 * Startup problems for a partial Resend setup. Empty when email is fully
 * configured or entirely unset (unset stays manager-issued, not a boot failure).
 * Messages name variables only.
 */
export function resendPasswordProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const apiKey = env.RESEND_API_KEY;
  // EMAIL_FROM alone (a platform default with no key) does not switch email on; RESEND_FROM or a key does.
  if (!isSet(apiKey) && !isSet(env.RESEND_FROM)) return [];
  const from = emailFrom(env);
  const relay = relayBase(env);
  const problems: string[] = [];
  if (relay === null) problems.push("RESEND_BASE_URL must be an https URL without credentials, query or fragment when set");
  // Resend's own keys start with re_. A relay (RESEND_BASE_URL set) issues its own opaque token.
  const keyOk = isSet(apiKey) && (relay ? /^[A-Za-z0-9._~+/=-]{16,512}$/.test(apiKey.trim()) : /^re_[A-Za-z0-9_]{16,}$/.test(apiKey.trim()));
  if (!keyOk) {
    problems.push(relay ? "RESEND_API_KEY must be the relay's API token when RESEND_BASE_URL is set" : "RESEND_API_KEY must be a Resend API key (re_…) when account email is configured");
  }
  if (!from || !validFrom(from.trim())) {
    problems.push("RESEND_FROM (or EMAIL_FROM) must be a sender address, or Name <address>, when account email is configured");
  }
  if (!isSet(env.PUBLIC_BASE_URL)) {
    problems.push("PUBLIC_BASE_URL is required when password-reset email is configured (it is the origin of the reset link)");
  }
  return problems;
}

export { escapeHtml };

/** Same fragment shape the set-password page reads. The fragment is not sent to the server. */
export function passwordResetUrl(baseUrl: string, token: string): string {
  const url = new URL("/set-password", `${baseUrl.replace(/\/+$/, "")}/`);
  url.hash = `token=${token}`;
  return url.toString();
}

/**
 * Send one reset message. Throws PasswordEmailError when Resend is not
 * configured, the request fails, or the response has no email id.
 */
export async function sendPasswordResetEmail(
  msg: { to: string; name: string; token: string; expiresAt: Date },
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<void> {
  const cfg = resendPasswordConfig(env);
  if (!cfg) throw new PasswordEmailError("Password reset email is not configured");
  await postResendEmail(cfg, passwordResetMessage({ ...msg, baseUrl: cfg.baseUrl }), fetchImpl, "Password reset email was not accepted");
}

/**
 * The reset message. `localOnly` is the installed desktop app: its link only
 * opens on the RESTORA computer, so the message also carries the reset code to
 * paste into the app (Forgot password, then "Enter a reset code").
 */
export function passwordResetMessage(m: { to: string; name: string; token: string; expiresAt: Date; baseUrl: string; localOnly?: boolean }): ResendMessage {
  const link = passwordResetUrl(m.baseUrl, m.token);
  const { text, html } = brandedEmail({
    title: "Reset your RESTORA password",
    lines: [
      `${m.name}, we received a request to reset the password for ${m.to}.`,
      m.localOnly
        ? `Open the link below on the computer that runs RESTORA, or open RESTORA there, choose "Forgot password", then "Enter a reset code" and paste the code. Either works once and expires at ${mailTime(m.expiresAt)}.`
        : `Use the button below to choose a new password. The link works once and expires at ${mailTime(m.expiresAt)}.`,
    ],
    action: { label: "Choose a new password", url: link },
    ...(m.localOnly ? { code: { label: "Reset code", value: m.token } } : {}),
    footer: [
      "If you did not ask for this, you can ignore this email: your password stays as it is.",
      "RESTORA never asks for your password or this link by phone or chat.",
    ],
  });
  return { to: m.to, subject: "Reset your RESTORA password", text, html };
}

export type ResendMessage = { to: string; subject: string; text: string; html: string };

/**
 * POST one message to Resend. Resolves only when Resend returns an email id;
 * a network error, timeout, non-2xx or id-less body throws PasswordEmailError
 * with `failure` (no key, address or body in the message).
 */
export async function postResendEmail(
  cfg: ResendPasswordConfig,
  msg: ResendMessage,
  fetchImpl: typeof fetch = globalThis.fetch,
  failure = "Email was not accepted",
): Promise<void> {
  let res: Response;
  try {
    res = await fetchImpl(cfg.emailsUrl, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: cfg.from, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    throw new PasswordEmailError(failure);
  }
  let id: unknown;
  try {
    id = (await res.json() as { id?: unknown }).id;
  } catch {
    id = undefined;
  }
  if (!res.ok || typeof id !== "string" || id.length === 0) throw new PasswordEmailError(failure);
}

/** The delivery function for setPasswordLinkDelivery, or null when Resend is not fully configured. */
export function resendPasswordDelivery(env: NodeJS.ProcessEnv = process.env): ((msg: { to: string; name: string; token: string; expiresAt: Date }) => Promise<void>) | null {
  if (!resendPasswordConfig(env)) return null;
  return (msg) => sendPasswordResetEmail(msg, env);
}
