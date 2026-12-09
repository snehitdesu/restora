/**
 * The Owner's sign-in timing settings (Settings -> Security): idle sign-out and counter auto-lock.
 * Rules and allowed values: auth/signInTiming.ts. Enforcement: auth/session.validateSession (idle) and the counter's
 * AutoLock component through the existing Lock path (auto-lock).
 *
 * Reading and changing them is organization administration: org.manage from an organization-wide role (the Owner).
 * The route adds a password step-up (settings.manage). Every change is audited with before and after.
 */
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError, NotFoundError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { type Client, runInTx } from "@/server/services/_workflow";
import { sessionIdleTimeoutSeconds } from "@/server/auth/session";
import { AUTO_LOCK_CHOICES, IDLE_SIGN_OUT_CHOICES, effectiveIdleSeconds, idleCeilingSeconds, signInTimingSchema, type SignInTiming } from "@/server/auth/signInTiming";

export type SignInTimingView = SignInTiming & {
  /** The idle limit in force right now, in minutes (the choice, or the deployment default; capped). */
  effectiveIdleMinutes: number;
  /** What "no choice" means on this deployment. */
  deploymentDefaultIdleMinutes: number;
  /** Choices above this are capped by the deployment (SESSION_IDLE_MAX_SECONDS). */
  ceilingIdleMinutes: number;
  choices: { sessionIdleMinutes: readonly number[]; autoLockMinutes: readonly number[] };
};

function authorize(ctx: AccessContext) {
  assertCan(ctx, "org.manage");
  if (!ctx.isOrgWide && !ctx.isSuperAdmin) throw new ForbiddenError("Sign-in settings need an organization-wide role");
}

function view(row: { sessionIdleMinutes: number | null; autoLockMinutes: number | null }): SignInTimingView {
  return {
    sessionIdleMinutes: row.sessionIdleMinutes,
    autoLockMinutes: row.autoLockMinutes,
    effectiveIdleMinutes: Math.floor(effectiveIdleSeconds(row.sessionIdleMinutes, sessionIdleTimeoutSeconds()) / 60),
    deploymentDefaultIdleMinutes: Math.floor(sessionIdleTimeoutSeconds() / 60),
    ceilingIdleMinutes: Math.floor(idleCeilingSeconds() / 60),
    choices: { sessionIdleMinutes: IDLE_SIGN_OUT_CHOICES, autoLockMinutes: AUTO_LOCK_CHOICES },
  };
}

const select = { sessionIdleMinutes: true, autoLockMinutes: true } as const;

export async function getSignInTiming(db: PrismaClient, ctx: AccessContext): Promise<SignInTimingView> {
  authorize(ctx);
  const org = await db.organization.findUnique({ where: { id: ctx.organizationId }, select });
  if (!org) throw new NotFoundError("Organization not found");
  return view(org);
}

export async function updateSignInTiming(ctx: AccessContext, input: unknown, db: Client = prisma): Promise<SignInTimingView> {
  const data = signInTimingSchema.parse(input);
  authorize(ctx);
  return runInTx(db, async (tx) => {
    const before = await tx.organization.findUnique({ where: { id: ctx.organizationId }, select });
    if (!before) throw new NotFoundError("Organization not found");
    const updated = await tx.organization.update({ where: { id: ctx.organizationId }, data, select });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "OrganizationSignInTiming", entityId: ctx.organizationId, before, after: updated });
    return view(updated);
  });
}

/** The auto-lock minutes for an enrolled counter's organization (null = never). Read by the public terminal check. */
export async function counterAutoLockMinutes(db: PrismaClient, organizationId: string): Promise<number | null> {
  const org = await db.organization.findUnique({ where: { id: organizationId }, select: { autoLockMinutes: true } });
  return org?.autoLockMinutes ?? null;
}
