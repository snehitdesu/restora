import type { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { requestOwnerSignup, signupAvailability, SignupClosedError, SignupUnavailableError } from "@/server/auth/ownerSignup";
import { ok, fail } from "@/server/api/respond";
import { readAuthJson } from "@/server/api/authBody";
import { clientIp, enforceRateLimit, RATE_POLICIES, signupDailyEmailPolicy } from "@/server/api/rateLimit";

export const runtime = "nodejs";

/**
 * Public: ask for a one-time link to create a restaurant workspace. Order: same-origin + 4 KB body cap, the operator's
 * switches (closed → 403, no way to email → 503; both are properties of the site, not of an account), per-IP and
 * per-email limits, the site-wide daily email limit (counted only for requests that passed the others, so one sender
 * cannot use up the host's email quota), then the service. The answer is identical for new and already-registered addresses.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await readAuthJson(req, 4_000);
    const availability = signupAvailability();
    if (availability === "closed") throw new SignupClosedError();
    if (availability === "unavailable") throw new SignupUnavailableError();
    const ip = clientIp(req);
    await enforceRateLimit(RATE_POLICIES.signupRequestPerIp, ip);
    const email = typeof body.email === "string" ? body.email.toLowerCase().trim().slice(0, 200) : "";
    if (email) await enforceRateLimit(RATE_POLICIES.signupRequestPerEmail, email);
    await enforceRateLimit(signupDailyEmailPolicy(), "site");
    return ok(await requestOwnerSignup(prisma, body, { ip, userAgent: req.headers.get("user-agent") ?? undefined }), 202);
  } catch (e) {
    return fail(e);
  }
}
