import type { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { checkOwnerSignup } from "@/server/auth/ownerSignup";
import { ok, fail } from "@/server/api/respond";
import { readAuthJson } from "@/server/api/authBody";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";

export const runtime = "nodejs";

/** Public: the state of a sign-up link (the token travels in the body, never in the URL). Changes nothing. */
export async function POST(req: NextRequest) {
  try {
    const body = await readAuthJson(req, 1_000);
    await enforceRateLimit(RATE_POLICIES.signupCompletePerIp, clientIp(req));
    return ok(await checkOwnerSignup(prisma, body));
  } catch (e) {
    return fail(e);
  }
}
