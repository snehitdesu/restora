/**
 * Sign in with Google INSIDE the RESTORA desktop exe.
 *
 * Why the flow is different from the hosted website:
 *  - Google refuses sign-in inside an embedded window, so the exe opens Google in the SYSTEM browser.
 *  - Google then sends that browser to http://127.0.0.1:<port>/api/auth/google/desktop/callback, which is the exe's own
 *    local server. Google's "Desktop app" client type accepts any loopback port.
 *  - The session cookie is created while answering the BROWSER, but the app window needs it. So the browser's answer
 *    only stores the new session token under the flow's state; the app window then asks for it (status) and receives
 *    the cookie itself. Only the window that started the flow knows the state, so only it can collect the token.
 *
 * Security rules:
 *  - state, nonce and the PKCE verifier stay in server memory, never in a cookie the browser could replay.
 *  - Flows and handoffs expire (10 and 2 minutes) and are single-use.
 *  - Only an EXISTING active RESTORA user can sign in (same rules as the website).
 *  - Off unless the desktop client id and secret are set; never on the hosted website.
 */
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { beginGoogleSignIn, completeGoogleSignIn, GoogleSignInFailure, readFlowCookie, type GoogleDeps, type GoogleFlowState } from "@/server/auth/google";
import type { SafeUser } from "@/server/auth/login";
import type { CreatedSession } from "@/server/auth/session";

export const DESKTOP_FLOW_TTL_MS = 10 * 60_000;
export const DESKTOP_HANDOFF_TTL_MS = 2 * 60_000;
export const DESKTOP_CALLBACK_PATH = "/api/auth/google/desktop/callback";

type Pending = { flow: GoogleFlowState; redirectUri: string; expiresAt: number };
type Handoff = { session: CreatedSession; user: SafeUser; next: string; expiresAt: number };

/** In-memory stores. The exe runs ONE server process, so memory is the right home for these short-lived secrets. */
const flows = new Map<string, Pending>();
const handoffs = new Map<string, Handoff>();

export const desktopClient = (env: NodeJS.ProcessEnv = process.env) => ({
  id: env.GOOGLE_DESKTOP_CLIENT_ID?.trim() || null,
  secret: env.GOOGLE_DESKTOP_CLIENT_SECRET?.trim() || null,
});

/** True only inside the desktop exe with its own Google client configured. */
export function googleDesktopAvailable(env: NodeJS.ProcessEnv = process.env): boolean {
  const c = desktopClient(env);
  return env.AHAROS_DESKTOP === "1" && Boolean(c.id && c.secret);
}

function sweep(now: number) {
  for (const [k, v] of flows) if (v.expiresAt <= now) flows.delete(k);
  for (const [k, v] of handoffs) if (v.expiresAt <= now) handoffs.delete(k);
}

/**
 * Step 1 (called by the app window): create the flow and return the Google address to open in the system browser.
 * `origin` is the exe's own loopback origin (http://127.0.0.1:<port>), the only origin the window can be on.
 */
export function startDesktopGoogle(origin: string, next: string, env: NodeJS.ProcessEnv = process.env, now = Date.now()) {
  if (!googleDesktopAvailable(env)) throw new GoogleSignInFailure("not_configured");
  sweep(now);
  // Google's desktop-client rules ask for the numeric loopback address. The window may be on localhost; the browser
  // returns to 127.0.0.1 on the same port, which is the same server process, so the hand-over still works.
  const loopback = new URL(origin);
  loopback.hostname = "127.0.0.1";
  const redirectUri = `${loopback.origin}${DESKTOP_CALLBACK_PATH}`;
  const { url, cookie } = beginGoogleSignIn(redirectUri, next, desktopEnv(env));
  const flow = readFlowCookie(cookie)!;
  flows.set(flow.state, { flow, redirectUri, expiresAt: now + DESKTOP_FLOW_TTL_MS });
  return { url, state: flow.state };
}

/** The environment completeGoogleSignIn expects: the DESKTOP client, and the desktop flag switched off for that call. */
function desktopEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const c = desktopClient(env);
  return { ...env, GOOGLE_CLIENT_ID: c.id ?? "", GOOGLE_CLIENT_SECRET: c.secret ?? "", AHAROS_DESKTOP: "" };
}

/** Step 2 (the system browser returns here): exchange the code and store the session for the window to collect. */
export async function finishDesktopGoogle(
  db: PrismaClient,
  input: { state: string; code: string },
  meta: { ip?: string; userAgent?: string } = {},
  opts: { env?: NodeJS.ProcessEnv; deps?: GoogleDeps; now?: number } = {},
): Promise<{ ok: true } | { ok: false; kind: "unknown_state" | "expired" | "not_configured" | "exchange" | "token" | "unverified_email" | "no_account" | "two_step" }> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? Date.now();
  const pending = flows.get(input.state);
  if (!pending) return { ok: false, kind: "unknown_state" };
  flows.delete(input.state); // single use, whatever happens next
  if (pending.expiresAt <= now) return { ok: false, kind: "expired" };
  sweep(now);
  try {
    const done = await completeGoogleSignIn(
      db,
      { code: input.code, redirectUri: pending.redirectUri, flow: pending.flow },
      meta,
      { env: desktopEnv(env), deps: opts.deps, twoStep: "refuse" },
    );
    if (!("session" in done)) return { ok: false, kind: "two_step" };
    const { session, user } = done;
    handoffs.set(input.state, { session, user, next: pending.flow.next, expiresAt: now + DESKTOP_HANDOFF_TTL_MS });
    return { ok: true };
  } catch (e) {
    if (e instanceof GoogleSignInFailure) return { ok: false, kind: e.kind as "exchange" };
    throw e;
  }
}

/** Step 3 (the app window polls): hand the session to the window that started the flow, exactly once. */
export function collectDesktopGoogle(state: string, now = Date.now()):
  | { status: "pending" }
  | { status: "expired" }
  | { status: "ready"; session: CreatedSession; user: SafeUser; next: string } {
  sweep(now);
  const h = handoffs.get(state);
  if (h) {
    handoffs.delete(state);
    return { status: "ready", session: h.session, user: h.user, next: h.next };
  }
  return flows.has(state) ? { status: "pending" } : { status: "expired" };
}

/** Random, unguessable identifier for tests and logs. */
export const newTestState = () => randomBytes(12).toString("base64url");
