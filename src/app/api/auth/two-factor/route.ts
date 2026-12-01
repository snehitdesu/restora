import type { NextRequest } from "next/server";
import { assertNotDemoSession } from "@/server/services/demo";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { SESSION_COOKIE } from "@/constants/auth";
import { resolveFromToken } from "@/server/auth/current-user";
import { requireFreshAuth } from "@/server/auth/reauth";
import { beginTwoFactorSetup, confirmTwoFactorSetup, disableTwoFactor, twoFactorStatus } from "@/server/auth/twoFactor";
import { ok, fail } from "@/server/api/respond";
import { readAuthJson } from "@/server/api/authBody";
import { clientIp, enforceRateLimit, RATE_POLICIES } from "@/server/api/rateLimit";
import { UnauthorizedError } from "@/server/db/scope";

export const runtime = "nodejs";

const NO_STORE = { headers: { "Cache-Control": "no-store" } };
const actionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("begin") }).strict(),
  z.object({ action: z.literal("confirm"), code: z.string().trim().min(6).max(12) }).strict(),
  z.object({ action: z.literal("disable"), code: z.string().trim().min(6).max(40) }).strict(),
]);

async function signedIn(req: NextRequest) {
  const current = await resolveFromToken(req.cookies.get(SESSION_COOKIE)?.value);
  if (!current) throw new UnauthorizedError();
  return current;
}

/** Is two-step sign-in on for the signed-in person (and how many backup codes are left)? */
export async function GET(req: NextRequest) {
  try {
    const current = await signedIn(req);
    return ok(await twoFactorStatus(prisma, current.user.id), NO_STORE);
  } catch (e) {
    return fail(e);
  }
}

/**
 * Turn two-step sign-in on (begin, then confirm with the first code) or off (a code or a backup code). Every action
 * needs a fresh password confirmation (security.manage) on this session. The secret and backup codes are in the
 * answer only, never cached.
 */
export async function POST(req: NextRequest) {
  try {
    const body = actionSchema.parse(await readAuthJson(req));
    const current = await signedIn(req);
    assertNotDemoSession(current.session);
    const meta = { ip: clientIp(req), userAgent: req.headers.get("user-agent") ?? undefined };
    await requireFreshAuth(prisma, { session: current.session, organizationId: current.user.organizationId }, "security.manage", { ...meta, method: "POST", path: "/api/auth/two-factor" });
    await enforceRateLimit(RATE_POLICIES.loginPerEmail, `2fa:${current.user.id}`);
    const user = { id: current.user.id, organizationId: current.user.organizationId, email: current.user.email };
    if (body.action === "begin") return ok(await beginTwoFactorSetup(prisma, user), NO_STORE);
    if (body.action === "confirm") return ok(await confirmTwoFactorSetup(prisma, user, body.code, meta), NO_STORE);
    await disableTwoFactor(prisma, user, body.code, meta);
    return ok({ enabled: false }, NO_STORE);
  } catch (e) {
    return fail(e);
  }
}
