import type { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { SESSION_COOKIE } from "@/constants/auth";
import { resolveFromToken } from "@/server/auth/current-user";
import { recoveryStatus } from "@/server/auth/recoveryCodes";
import { emailDeliveryStatusFor } from "@/server/auth/accountMail";
import { ok, fail } from "@/server/api/respond";
import { UnauthorizedError } from "@/server/db/scope";

export const runtime = "nodejs";

/** The signed-in user's recovery set-up: verified email, email delivery, recovery codes, owner count. */
export async function GET(req: NextRequest) {
  try {
    const current = await resolveFromToken(req.cookies.get(SESSION_COOKIE)?.value);
    if (!current) throw new UnauthorizedError();
    const user = await prisma.user.findUniqueOrThrow({ where: { id: current.user.id }, select: { email: true, emailVerifiedAt: true, staffPin: { select: { updatedAt: true, lockedUntil: true, disabledAt: true } } } });
    const recovery = await recoveryStatus(prisma, current.user.id);
    // Till PIN (docs/staff-pin-login.md): whether one is set, never the PIN or its hash.
    const pin = user.staffPin
      ? { set: true, updatedAt: user.staffPin.updatedAt, locked: !!user.staffPin.lockedUntil && user.staffPin.lockedUntil.getTime() > Date.now(), disabled: !!user.staffPin.disabledAt }
      : { set: false, updatedAt: null, locked: false, disabled: false };
    return ok({ email: user.email, emailVerifiedAt: user.emailVerifiedAt, emailDelivery: await emailDeliveryStatusFor(prisma, current.user.organizationId), recovery, pin, authMethod: current.session.authMethod ?? "PASSWORD" }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return fail(e);
  }
}
