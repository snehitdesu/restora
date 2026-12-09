import type { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { completeOwnerSignup } from "@/server/auth/ownerSignup";
import { insecureOriginProblem, setSessionCookie } from "@/server/auth/cookies";
import { ValidationError } from "@/server/db/scope";
import { ok, fail } from "@/server/api/respond";
import { readAuthJson } from "@/server/api/authBody";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";

export const runtime = "nodejs";

/**
 * Public: the one-time link's token + the chosen password. Creates the workspace (one transaction) and signs the new
 * owner in with a session cookie, as /api/auth/login does. The owner then lands in RESTORA's onboarding (/setup).
 */
export async function POST(req: NextRequest) {
  try {
    const body = await readAuthJson(req, 2_000);
    const insecure = insecureOriginProblem(req.headers.get("origin"));
    if (insecure) throw new ValidationError(insecure);
    const ip = clientIp(req);
    await enforceRateLimit(RATE_POLICIES.signupCompletePerIp, ip);
    const { session, user, starter } = await completeOwnerSignup(prisma, body, { ip, userAgent: req.headers.get("user-agent") ?? undefined });
    await setSessionCookie(session.token, session.expiresAt);
    return ok({ user: { name: user.name, email: user.email }, next: "/dashboard", starter: starter ? { menuItems: starter.menuItems, tablesCreated: starter.tablesCreated } : null }, 201);
  } catch (e) {
    return fail(e);
  }
}
