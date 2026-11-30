import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { completeSignInWithCode } from "@/server/auth/login";
import { setSessionCookie, SESSION_COOKIE } from "@/server/auth/cookies";
import { ok, fail } from "@/server/api/respond";
import { assertSameOrigin } from "@/server/api/router";
import { readAuthJson } from "@/server/api/authBody";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";
import { recordAuthFailure } from "@/server/observability/alerts";

export const runtime = "nodejs";

const schema = z.object({ challenge: z.string().min(20).max(200), code: z.string().trim().min(6).max(40) }).strict();

/** Second step of sign-in for someone who uses two-step sign-in: the challenge from POST /api/auth/login plus a code. */
export async function POST(req: NextRequest) {
  try {
    assertSameOrigin(req);
    const body = schema.parse(await readAuthJson(req));
    const ip = clientIp(req);
    await enforceRateLimit(RATE_POLICIES.loginPerIp, ip);
    const { session, user } = await completeSignInWithCode(prisma, { token: body.challenge, code: body.code }, { ip, userAgent: req.headers.get("user-agent") ?? undefined }, { replacesToken: req.cookies.get(SESSION_COOKIE)?.value });
    await setSessionCookie(session.token, session.expiresAt);
    return ok({ user, expiresAt: session.expiresAt });
  } catch (e) {
    const res = fail(e);
    if (res.status === 401 || res.status === 429) recordAuthFailure();
    return res;
  }
}
