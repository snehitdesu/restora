/** "Sign in with Google", step 2: Google sends the browser back here; verify and open a RESTORA session (server/auth/google.ts). */
import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { completeGoogleSignIn, GOOGLE_STATE_COOKIE, GoogleSignInFailure, googleRedirectUri, readFlowCookie, sameState, type GoogleSignInError } from "@/server/auth/google";
import { sessionCookieOptions, SESSION_COOKIE } from "@/server/auth/cookies";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";
import { recordAuthFailure } from "@/server/observability/alerts";
import { CHALLENGE_TTL_MS, TWO_FACTOR_COOKIE } from "@/server/auth/twoFactor";
import { log } from "@/server/observability/log";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const fail = (kind: GoogleSignInError) => {
    const login = new URL("/login", req.nextUrl.origin);
    login.searchParams.set("error", `google_${kind}`);
    const res = NextResponse.redirect(login, 303);
    res.cookies.set(GOOGLE_STATE_COOKIE, "", { path: "/api/auth/google", maxAge: 0 });
    return res;
  };
  const params = req.nextUrl.searchParams;
  if (params.get("error")) return fail("cancelled");
  const flow = readFlowCookie(req.cookies.get(GOOGLE_STATE_COOKIE)?.value);
  const state = params.get("state") ?? "";
  const code = params.get("code") ?? "";
  if (!flow || !state || !code || !sameState(state, flow.state)) return fail("state");

  const ip = clientIp(req);
  try {
    await enforceRateLimit(RATE_POLICIES.loginPerIp, ip);
    const done = await completeGoogleSignIn(
      prisma,
      { code, redirectUri: googleRedirectUri(req.nextUrl.origin), flow },
      { ip, userAgent: req.headers.get("user-agent") ?? undefined },
      { replacesToken: req.cookies.get(SESSION_COOKIE)?.value, twoStep: "challenge" },
    );
    if ("twoFactor" in done) {
      // Two-step sign-in is on: the code step of the sign-in page finishes it. The challenge stays in an httpOnly
      // cookie that only the code endpoint receives.
      const login = new URL("/login", req.nextUrl.origin);
      login.searchParams.set("step", "code");
      if (flow.next) login.searchParams.set("next", flow.next);
      const res = NextResponse.redirect(login, 303);
      res.cookies.set(TWO_FACTOR_COOKIE, done.twoFactor.token, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/auth/login/code", maxAge: Math.floor(CHALLENGE_TTL_MS / 1000) });
      res.cookies.set(GOOGLE_STATE_COOKIE, "", { path: "/api/auth/google", maxAge: 0 });
      return res;
    }
    const { session } = done;
    const res = NextResponse.redirect(new URL(flow.next, req.nextUrl.origin), 303);
    res.cookies.set(SESSION_COOKIE, session.token, sessionCookieOptions(session.expiresAt));
    res.cookies.set(GOOGLE_STATE_COOKIE, "", { path: "/api/auth/google", maxAge: 0 });
    return res;
  } catch (e) {
    recordAuthFailure();
    if (e instanceof GoogleSignInFailure) return fail(e.kind);
    log.error("google sign-in failed", { event: "auth_failure", reason: "google_error", error: e });
    return fail("exchange");
  }
}
