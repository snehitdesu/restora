import type { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { requestOwnerRecovery } from "@/server/auth/assistedRecovery";
import { ok, fail } from "@/server/api/respond";
import { readAuthJson } from "@/server/api/authBody";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";

export const runtime = "nodejs";

/**
 * Step 1 of support-authorized Owner recovery: a request code for RESTORA
 * support. No session; it changes nothing about any account, and the answer is
 * the same whether or not the email belongs to an Owner. Rate limits run
 * before any lookup, per IP and per submitted email.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await readAuthJson(req);
    const ip = clientIp(req);
    await enforceRateLimit(RATE_POLICIES.ownerRecoveryRequestPerIp, ip);
    const email = typeof body.email === "string" ? body.email.toLowerCase().trim().slice(0, 200) : "";
    if (email) await enforceRateLimit(RATE_POLICIES.ownerRecoveryRequestPerEmail, email);
    const issued = requestOwnerRecovery(prisma, body as never, { ip, userAgent: req.headers.get("user-agent") ?? undefined });
    return ok(issued, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return fail(e);
  }
}
