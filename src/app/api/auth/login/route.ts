import type { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { signInWithPassword } from "@/server/auth/login";
import { insecureOriginProblem, setSessionCookie, SESSION_COOKIE } from "@/server/auth/cookies";
import { ok, fail } from "@/server/api/respond";
import { assertSameOrigin } from "@/server/api/router";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";
import { ValidationError } from "@/server/db/scope";
import { assertJsonBounds } from "@/server/api/jsonBounds";
import { applyTimingHeaders, logSlowRequest, newRequestId } from "@/server/observability/timing";
import { log, withRequestContext } from "@/server/observability/log";
import { recordAuthFailure } from "@/server/observability/alerts";
import { inc } from "@/server/observability/metrics";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const requestId = newRequestId(req.headers.get("x-request-id"));
  return withRequestContext({ requestId, method: "POST", path: "/api/auth/login" }, () => login(req, requestId));
}

async function login(req: NextRequest, requestId: string) {
  const started = performance.now();
  try {
    assertSameOrigin(req);
    const insecure = insecureOriginProblem(req.headers.get("origin"));
    if (insecure) throw new ValidationError(insecure);
    const text = await req.text();
    if (text.length > 10_000) throw new ValidationError("Payload too large");
    let body: unknown = {};
    try { body = text ? JSON.parse(text) : {}; } catch { throw new ValidationError("Request body must be valid JSON"); }
    assertJsonBounds(body);
    const ip = clientIp(req);
    // Per-IP and per-account throttling (the account limit cannot be bypassed by spoofing IPs).
    await enforceRateLimit(RATE_POLICIES.loginPerIp, ip);
    const email = typeof (body as { email?: unknown })?.email === "string" ? (body as { email: string }).email.toLowerCase().trim().slice(0, 200) : "";
    if (email) await enforceRateLimit(RATE_POLICIES.loginPerEmail, email);
    const userAgent = req.headers.get("user-agent") ?? undefined;
    const outcome = await signInWithPassword(prisma, body as never, { ip, userAgent }, { replacesToken: req.cookies.get(SESSION_COOKIE)?.value });
    if ("twoFactor" in outcome) {
      // Two-step sign-in: no session yet. The browser sends this token with the code (POST /api/auth/login/code).
      const res = ok({ twoFactorRequired: true, challenge: outcome.twoFactor.token, expiresAt: outcome.twoFactor.expiresAt }, { headers: { "Cache-Control": "no-store" } });
      applyTimingHeaders(res.headers, requestId, performance.now() - started);
      return res;
    }
    const { session, user } = outcome;
    await setSessionCookie(session.token, session.expiresAt);
    const res = ok({ user, expiresAt: session.expiresAt });
    const durationMs = performance.now() - started;
    applyTimingHeaders(res.headers, requestId, durationMs);
    logSlowRequest({ requestId, method: "POST", path: "/api/auth/login", status: 200, durationMs, userId: user.id });
    return res;
  } catch (e) {
    const res = fail(e);
    // Refused sign-ins feed the brute-force alert (no email or password logged). A 401 was already classified and
    // audited by loginWithPassword (AUTH-04: reason, subject reference, LOGIN_FAILED row for a real account). A 429 never
    // reached it — the attempt is logged here, without an audit row (an attacker must not be able to fill the database).
    if (res.status === 401 || res.status === 429) recordAuthFailure();
    if (res.status === 429) {
      inc("restora_sign_in_failures_total", { reason: "rate_limited" });
      log.warn("sign-in throttled", { event: "auth_failure", reason: "rate_limited", status: 429, ip: clientIp(req) });
    }
    const durationMs = performance.now() - started;
    applyTimingHeaders(res.headers, requestId, durationMs);
    logSlowRequest({ requestId, method: "POST", path: "/api/auth/login", status: res.status, durationMs });
    return res;
  }
}
