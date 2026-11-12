import type { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { completeOwnerRecovery } from "@/server/auth/assistedRecovery";
import { ok, fail } from "@/server/api/respond";
import { readAuthJson } from "@/server/api/authBody";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";

export const runtime = "nodejs";

/**
 * Step 3 of support-authorized Owner recovery: the authorization code that
 * RESTORA support signed for this account's open request, plus the new
 * password. No session: the proof is the signature, verified against the
 * public key compiled into the app. Rate limits run before any lookup. Every
 * session of the account is revoked; the owner then signs in with the new
 * password.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await readAuthJson(req);
    const ip = clientIp(req);
    await enforceRateLimit(RATE_POLICIES.ownerRecoveryCompletePerIp, ip);
    const email = typeof body.email === "string" ? body.email.toLowerCase().trim().slice(0, 200) : "";
    if (email) await enforceRateLimit(RATE_POLICIES.ownerRecoveryCompletePerEmail, email);
    const result = await completeOwnerRecovery(prisma, body as never, { ip, userAgent: req.headers.get("user-agent") ?? undefined });
    return ok(result);
  } catch (e) {
    return fail(e);
  }
}
