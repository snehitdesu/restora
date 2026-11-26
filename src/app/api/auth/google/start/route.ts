/** "Sign in with Google", step 1: send the browser to Google with a fresh state / nonce / PKCE challenge (server/auth/google.ts). */
import { NextResponse, type NextRequest } from "next/server";
import { safeReturnPath } from "@/constants/auth";
import { beginGoogleSignIn, GOOGLE_STATE_COOKIE, GOOGLE_STATE_TTL_SECONDS, googleRedirectUri, googleSignInAvailable } from "@/server/auth/google";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";

export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const login = new URL("/login", req.nextUrl.origin);
  if (!googleSignInAvailable()) {
    login.searchParams.set("error", "google_not_configured");
    return NextResponse.redirect(login, 303);
  }
  try {
    await enforceRateLimit(RATE_POLICIES.loginPerIp, clientIp(req));
  } catch {
    login.searchParams.set("error", "google_exchange");
    return NextResponse.redirect(login, 303);
  }
  const next = safeReturnPath(req.nextUrl.searchParams.get("next"));
  const { url, cookie } = beginGoogleSignIn(googleRedirectUri(req.nextUrl.origin), next);
  const res = NextResponse.redirect(url, 303);
  // Lax: sent back on Google's top-level redirect to the callback, never on cross-site sub-requests.
  res.cookies.set(GOOGLE_STATE_COOKIE, cookie, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/auth/google", maxAge: GOOGLE_STATE_TTL_SECONDS });
  return res;
}
