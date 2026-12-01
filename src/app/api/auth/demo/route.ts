/**
 * "Try the demo" (owner decision 2026-12-01): a 2-hour session in the shared demo café, no password. Only where
 * DEMO_SIGNIN=on (services/demo.ts); rate limited per address.
 */
import type { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { setSessionCookie } from "@/server/auth/cookies";
import { ok, fail } from "@/server/api/respond";
import { assertSameOrigin } from "@/server/api/router";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";
import { startDemoSession } from "@/server/services/demo";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const ip = clientIp(req);
    await enforceRateLimit(RATE_POLICIES.demoPerIp, ip);
    const session = await startDemoSession(prisma, { ip, userAgent: req.headers.get("user-agent") ?? undefined });
    await setSessionCookie(session.token, session.expiresAt);
    return ok({ expiresAt: session.expiresAt });
  } catch (e) {
    return fail(e);
  }
}
