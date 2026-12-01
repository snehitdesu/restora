/**
 * "Sign in with Google" for EXISTING RESTORA accounts (OpenID Connect, authorization-code flow with PKCE).
 *
 * Scope and rules:
 *  - Google only proves who the person is; what they may do is still RESTORA's roles and outlets. Nobody gets an
 *    account by signing in with Google: the Google address must match an ACTIVE RESTORA user (an Owner or manager
 *    adds staff as today). There is no sign-up here.
 *  - The result is an ordinary RESTORA session (hashed token, idle timeout, revocation, audit), created by the same
 *    createSession as a password sign-in; authMethod "GOOGLE" records how it was opened.
 *  - Off unless GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set. Always off in RESTORA Desktop (AHAROS_DESKTOP=1):
 *    Google refuses sign-in inside an embedded app window ("disallowed_useragent"), and the desktop must keep working
 *    offline with its own password sign-in.
 *  - The ID token is verified locally against Google's published keys (jose, already a dependency): signature,
 *    issuer, audience (this client id), expiry, the nonce sent with the request, and email_verified.
 *  - state (CSRF), nonce (replay) and the PKCE verifier travel in one short-lived httpOnly cookie bound to this browser.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { createSession, revokeToken, type CreatedSession } from "@/server/auth/session";
import type { SafeUser } from "@/server/auth/login";
import { createTwoFactorChallenge, isTwoFactorOn } from "@/server/auth/twoFactor";
import { log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";

export const GOOGLE_STATE_COOKIE = "restora_google_oauth";
export const GOOGLE_STATE_TTL_SECONDS = 600;
const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

/** Why a Google sign-in did not open a session. Shown to the person as one friendly message per kind. */
export type GoogleSignInError = "not_configured" | "cancelled" | "state" | "exchange" | "token" | "unverified_email" | "no_account" | "two_step";

export const GOOGLE_ERROR_MESSAGES: Record<GoogleSignInError, string> = {
  not_configured: "Sign in with Google is not set up for this restaurant workspace. Use your email and password.",
  cancelled: "Google sign-in was cancelled. Try again, or use your email and password.",
  state: "That Google sign-in link expired or came from another window. Start again from this page.",
  exchange: "Google did not confirm the sign-in. Try again in a moment.",
  token: "Google's answer could not be verified. Try again in a moment.",
  unverified_email: "Your Google account's email address is not verified by Google. Use your email and password.",
  no_account: "No RESTORA account uses this Google address. Ask your restaurant owner or manager to add you, or sign in with your email and password.",
  two_step: "This account uses two-step sign-in. Here, sign in with your email and password, then the code from your authenticator app.",
};

export function googleClientId(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.GOOGLE_CLIENT_ID?.trim() || null;
}

/** True when this server may offer "Sign in with Google". */
export function googleSignInAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.AHAROS_DESKTOP === "1") return false;
  return Boolean(googleClientId(env) && env.GOOGLE_CLIENT_SECRET?.trim());
}

/**
 * The redirect URI registered in Google Cloud Console. Explicit GOOGLE_REDIRECT_URI wins; otherwise the configured
 * public address (PUBLIC_BASE_URL) — never the request's Host header alone in production, so a forged Host cannot
 * steer the code to another address. Development falls back to the request origin.
 */
export function googleRedirectUri(requestOrigin: string, env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.GOOGLE_REDIRECT_URI?.trim();
  if (explicit) return explicit;
  const base = env.PUBLIC_BASE_URL?.trim() || (env.NODE_ENV !== "production" ? requestOrigin : "");
  if (!base) throw new Error("GOOGLE_REDIRECT_URI or PUBLIC_BASE_URL must be set to use Sign in with Google");
  return `${base.replace(/\/+$/, "")}/api/auth/google/callback`;
}

const b64url = (b: Buffer) => b.toString("base64url");

export type GoogleFlowState = { state: string; nonce: string; verifier: string; next: string };

/** A fresh flow: random state / nonce / PKCE verifier and the Google URL to send the browser to. */
export function beginGoogleSignIn(redirectUri: string, next: string, env: NodeJS.ProcessEnv = process.env): { url: string; cookie: string } {
  const clientId = googleClientId(env);
  if (!clientId) throw new Error("GOOGLE_CLIENT_ID is not set");
  const flow: GoogleFlowState = { state: b64url(randomBytes(24)), nonce: b64url(randomBytes(24)), verifier: b64url(randomBytes(48)), next };
  const challenge = b64url(createHash("sha256").update(flow.verifier).digest());
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return { url: url.toString(), cookie: b64url(Buffer.from(JSON.stringify(flow))) };
}

/** Parse the flow cookie; null when missing or malformed. */
export function readFlowCookie(value: string | undefined): GoogleFlowState | null {
  if (!value) return null;
  try {
    const f = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Partial<GoogleFlowState>;
    if (typeof f.state === "string" && typeof f.nonce === "string" && typeof f.verifier === "string" && typeof f.next === "string") return f as GoogleFlowState;
  } catch {
    /* malformed */
  }
  return null;
}

export function sameState(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class GoogleSignInFailure extends Error {
  constructor(readonly kind: GoogleSignInError) {
    super(kind);
    this.name = "GoogleSignInFailure";
  }
}

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
const googleKeys = () => (jwks ??= createRemoteJWKSet(new URL(JWKS_URL)));

/** The verified identity Google vouches for (exported for tests). */
export type GoogleIdentity = { email: string; emailVerified: boolean; sub: string };

export type GoogleDeps = {
  fetch: typeof fetch;
  /** Verifies the ID token and returns its claims; injected in tests. */
  verifyIdToken: (idToken: string, expect: { audience: string; nonce: string }) => Promise<GoogleIdentity>;
};

export const defaultGoogleDeps: GoogleDeps = {
  fetch: (...a) => fetch(...a),
  verifyIdToken: async (idToken, expect) => {
    const { payload } = await jwtVerify(idToken, googleKeys(), { issuer: ISSUERS, audience: expect.audience });
    if (payload.nonce !== expect.nonce) throw new Error("nonce mismatch");
    if (typeof payload.email !== "string" || typeof payload.sub !== "string") throw new Error("token has no email");
    return { email: payload.email, emailVerified: payload.email_verified === true, sub: payload.sub };
  },
};

/**
 * Finish the flow: exchange the code (with the PKCE verifier), verify the ID token, and open a RESTORA session for the
 * active user with that verified address. Throws GoogleSignInFailure with a kind for every refusal.
 */
export async function completeGoogleSignIn(
  db: PrismaClient,
  input: { code: string; redirectUri: string; flow: GoogleFlowState },
  meta: { ip?: string; userAgent?: string } = {},
  opts: { replacesToken?: string | null; env?: NodeJS.ProcessEnv; deps?: GoogleDeps; twoStep?: "challenge" | "refuse" } = {},
): Promise<{ session: CreatedSession; user: SafeUser } | { twoFactor: { token: string; expiresAt: Date }; user: SafeUser }> {
  const env = opts.env ?? process.env;
  const deps = opts.deps ?? defaultGoogleDeps;
  const clientId = googleClientId(env);
  const secret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !secret || !googleSignInAvailable(env)) throw new GoogleSignInFailure("not_configured");

  let idToken: string;
  try {
    const res = await deps.fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: input.code, client_id: clientId, client_secret: secret, redirect_uri: input.redirectUri, grant_type: "authorization_code", code_verifier: input.flow.verifier }).toString(),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { id_token?: unknown };
    if (!res.ok || typeof body.id_token !== "string") throw new Error(`token endpoint ${res.status}`);
    idToken = body.id_token;
  } catch (error) {
    log.warn("google sign-in: code exchange failed", { event: "auth_failure", reason: "google_exchange", error });
    throw new GoogleSignInFailure("exchange");
  }

  let who: GoogleIdentity;
  try {
    who = await deps.verifyIdToken(idToken, { audience: clientId, nonce: input.flow.nonce });
  } catch (error) {
    log.warn("google sign-in: id token rejected", { event: "auth_failure", reason: "google_token", error });
    throw new GoogleSignInFailure("token");
  }
  if (!who.emailVerified) throw new GoogleSignInFailure("unverified_email");

  const email = who.email.toLowerCase().trim();
  // tenant-scope: Google sign-in finds the account by its globally unique e-mail before any organization is known.
  const user = await db.user.findUnique({ where: { email } });
  if (!user || !user.active) {
    inc("restora_sign_in_failures_total", { reason: "google_no_account" });
    log.warn("google sign-in: no active account", { event: "auth_failure", reason: user ? "inactive_account" : "unknown_account" });
    if (user) {
      await db.auditLog
        .create({ data: { organizationId: user.organizationId, actorId: null, action: "LOGIN_FAILED", entityType: "User", entityId: user.id, after: JSON.stringify({ reason: "inactive_account", method: "GOOGLE" }), ip: meta.ip, userAgent: meta.userAgent?.slice(0, 500) } })
        .catch(() => undefined);
    }
    throw new GoogleSignInFailure("no_account");
  }

  // Someone who turned on two-step sign-in also gives the code after Google (owner decision 2026-11-30).
  if (await isTwoFactorOn(db, user.id)) {
    if (opts.twoStep !== "challenge") throw new GoogleSignInFailure("two_step");
    const safe = { id: user.id, name: user.name, email: user.email, organizationId: user.organizationId, isSuperAdmin: user.isSuperAdmin };
    return { twoFactor: await createTwoFactorChallenge(db, user, new Date(), "GOOGLE"), user: safe };
  }

  const session = await createSession(db, user.id, meta, { authMethod: "GOOGLE" });
  const replaced = opts.replacesToken ? await revokeToken(db, opts.replacesToken) : false;
  // tenant-scope: the account just matched above (by its own id), recording its own sign-in time.
  await db.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  await db.auditLog.create({
    data: { organizationId: user.organizationId, actorId: user.id, action: "LOGIN", entityType: "User", entityId: user.id, ip: meta.ip, userAgent: meta.userAgent, after: JSON.stringify({ method: "GOOGLE", ...(replaced ? { replacedSession: true } : {}) }) },
  });
  return { session, user: { id: user.id, name: user.name, email: user.email, organizationId: user.organizationId, isSuperAdmin: user.isSuperAdmin } };
}
