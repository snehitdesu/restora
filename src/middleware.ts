/**
 * Edge middleware: a cheap first line of defense. It only checks for the
 * presence of the session cookie on protected paths — full validation (DB
 * lookup, expiry, RBAC) happens in the route handlers / server components,
 * which is the authoritative check. This keeps the edge free of DB access while
 * still blocking obviously-unauthenticated traffic early.
 */
import { NextResponse, type NextRequest } from "next/server";
import { PATH_HEADER, SESSION_COOKIE } from "@/constants/auth";
import { desktopHostAllowed } from "@/server/api/originPolicy";

// Paths that require a session. Auth + webhook endpoints are intentionally open;
// /api/qr is the anonymous guest-ordering API (table token / order key checked by its services).
// /api/sync is called by linked desktops with a device bearer token (no cookie); its router
// authenticates every non-public route (session or device token) itself.
export const OPEN_API_PREFIXES = ["/api/auth", "/api/webhooks", "/api/health", "/api/qr/", "/api/cron/", "/api/sync/"];
// Operator pages that need a session (the page itself validates it server-side).
export const PROTECTED_PAGES = [
  "/dashboard", "/pos", "/kitchen",
  // Phase 6 phone apps
  "/captain", "/manager",
  // back office
  "/reservations", "/tables", "/menu", "/recipes", "/inventory", "/procurement", "/master", "/customers",
  "/staff", "/finance", "/analytics", "/reports", "/exports", "/anomalies", "/notifications", "/settings", "/audit",
  "/account",
  // Owner onboarding (lib/auth/setupCheck.ts sends an owner here until setup is complete).
  "/setup",
];

// A linked desktop calls hosted APIs (e.g. /api/payments for a cloud order) with its device token as
// `Authorization: Bearer …` and no cookie; the router validates it (resolveFromDeviceToken). Same shape as its readBearer.
const BEARER = /^Bearer\s+\S+$/i;

/**
 * Did the visitor reach the hosted site over plain http? Only Cloudflare's own visitor header is trusted: the hops
 * behind it (Cloudflare to the host) may themselves be http, so x-forwarded-proto could send an https visitor round
 * in a loop. RESTORA Desktop is never behind Cloudflare, so it is never redirected.
 */
export function visitorUsedHttp(req: Pick<NextRequest, "headers">): boolean {
  const v = req.headers.get("cf-visitor");
  if (!v) return false;
  try {
    return (JSON.parse(v) as { scheme?: unknown }).scheme === "http";
  } catch {
    return false;
  }
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // AUTH-05: RESTORA Desktop serves only its loopback names. A DNS-rebinding page (attacker.example -> 127.0.0.1) is
  // refused here for every page and API route — before any redirect is built from the request URL — and again in
  // assertSameOrigin for state-changing API calls (originPolicy.ts). Hosted deployments: no-op.
  if (!desktopHostAllowed(req.headers.get("host"))) {
    return new NextResponse("Misdirected request", { status: 421, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  // The same address over https (308 keeps the method and body). Strict-Transport-Security then keeps the browser there.
  if (visitorUsedHttp(req)) {
    const url = req.nextUrl.clone();
    url.protocol = "https:";
    url.port = "";
    return NextResponse.redirect(url, 308);
  }
  const hasSession = Boolean(req.cookies.get(SESSION_COOKIE)?.value);

  if (pathname.startsWith("/api/")) {
    if (OPEN_API_PREFIXES.some((p) => pathname.startsWith(p))) return NextResponse.next();
    if (!hasSession && !BEARER.test(req.headers.get("authorization")?.trim() ?? "")) {
      return NextResponse.json({ ok: false, error: { code: "UnauthorizedError", message: "Authentication required" } }, { status: 401 });
    }
    return NextResponse.next();
  }

  if (PROTECTED_PAGES.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    if (!hasSession) {
      const url = req.nextUrl.clone();
      url.pathname = "/login";
      url.searchParams.set("next", pathname);
      return NextResponse.redirect(url);
    }
    // A cookie is present but may be expired / revoked: the server components
    // decide, and need the requested path to send the user back after sign-in.
    // Always overwritten here, so a client-supplied value is never trusted.
    const headers = new Headers(req.headers);
    headers.set(PATH_HEADER, pathname);
    return NextResponse.next({ request: { headers } });
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    // Must cover every PROTECTED_PAGES entry (tests/api/middleware-matcher.test.ts).
    "/api/:path*", "/dashboard/:path*", "/pos/:path*", "/kitchen/:path*", "/captain/:path*", "/manager/:path*",
    "/reservations/:path*", "/tables/:path*", "/menu/:path*", "/recipes/:path*", "/inventory/:path*", "/procurement/:path*", "/master/:path*", "/customers/:path*",
    "/staff/:path*", "/finance/:path*", "/analytics/:path*", "/reports/:path*", "/exports/:path*", "/anomalies/:path*", "/notifications/:path*", "/settings/:path*", "/audit/:path*",
    "/account/:path*", "/setup/:path*",
    // AUTH-05: every other page too (sign-in, recovery, guest and public pages), so the desktop Host check covers the
    // whole local server. Build output and static files are excluded; the handler is a no-op for them on hosted.
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
