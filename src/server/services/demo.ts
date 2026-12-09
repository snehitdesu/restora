/**
 * The public demo restaurant (owner decision 2026-12-01): anyone can try RESTORA from the website, in one shared
 * sample café that is rebuilt every night.
 *
 *  - On only where DEMO_SIGNIN=on (the hosted site). Off by default, and never in RESTORA Desktop.
 *  - "Try the demo" opens a 2-hour session as the demo café's owner, with no password: the demo account's password is
 *    random and thrown away each night, so nobody can sign in to it any other way.
 *  - Nothing leaves the demo: no e-mail and no message is ever sent for a demo restaurant (accountMailerFor,
 *    messagingFor), and a demo session cannot change integrations, system settings, cloud links or the account itself
 *    (DEMO_BLOCKED_* in the router and the account routes).
 *  - Every night (after DEMO_RESET_HOUR, India time) the demo café is deleted and built again from the sample data. The
 *    database allows deleting only the demo restaurant's audit and stock rows (migration 20261201051224_public_demo).
 */
import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { createSession } from "@/server/auth/session";
import { ForbiddenError, NotFoundError } from "@/server/db/scope";
import { claimJobRun, finishJobRun } from "@/server/ops/scheduled";
import { localDate, localHour } from "@/domain/time";
import { log } from "@/server/observability/log";

export const DEMO_SESSION_SECONDS = 2 * 60 * 60;
export const DEMO_RESET = "DEMO_RESET";
/** Local hour (India time) after which the nightly rebuild runs. */
export const DEMO_RESET_HOUR = 4;
export const DEMO_TIMEZONE = "Asia/Kolkata";
export const DEMO_NOT_AVAILABLE = "This is not available in the demo restaurant";

/** API areas a demo session may only read. */
export const DEMO_READ_ONLY_AREAS = new Set(["auth", "integrations", "system", "cloud", "sync", "desktop", "exports"]);

export const demoSignInEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DEMO_SIGNIN === "on" && env.AHAROS_DESKTOP !== "1";

const cache = new Map<string, { demo: boolean; at: number }>();
/** Whether an organization is the public demo (cached for a minute; the flag never changes for a real restaurant). */
export async function isDemoOrganization(db: Pick<PrismaClient, "organization">, organizationId: string): Promise<boolean> {
  const hit = cache.get(organizationId);
  if (hit && Date.now() - hit.at < 60_000) return hit.demo;
  const org = await db.organization.findUnique({ where: { id: organizationId }, select: { isDemo: true } });
  const demo = org?.isDemo === true;
  if (cache.size > 1000) cache.clear();
  cache.set(organizationId, { demo, at: Date.now() });
  return demo;
}

/** A demo session may read everything, but may not write to the areas above. */
export function assertDemoAllows(method: string, apiPath: string) {
  const area = apiPath.split("/").filter(Boolean)[1] ?? "";
  if (method !== "GET" && DEMO_READ_ONLY_AREAS.has(area)) throw new ForbiddenError(DEMO_NOT_AVAILABLE);
}

/** The account routes (password, two-step, e-mail, PIN, recovery codes, security) refuse a demo session. */
export function assertNotDemoSession(session: { authMethod?: string } | null | undefined) {
  if (session?.authMethod === "DEMO") throw new ForbiddenError(DEMO_NOT_AVAILABLE);
}

/** "Try the demo": a 2-hour session as the demo café's owner. */
export async function startDemoSession(db: PrismaClient, meta: { ip?: string; userAgent?: string }) {
  if (!demoSignInEnabled()) throw new NotFoundError("Unknown endpoint");
  const org = await db.organization.findFirst({ where: { isDemo: true, active: true }, select: { id: true } });
  if (!org) throw new NotFoundError("The demo restaurant is being rebuilt; please try again in a few minutes");
  const owner = await db.user.findFirst({ where: { organizationId: org.id, active: true, memberships: { some: { organizationId: org.id, role: "OWNER" } } }, select: { id: true } });
  if (!owner) throw new NotFoundError("The demo restaurant is being rebuilt; please try again in a few minutes");
  return createSession(db, owner.id, meta, { authMethod: "DEMO", ttlSeconds: DEMO_SESSION_SECONDS });
}

/**
 * Delete the demo café and build it again from the sample data, with a new random password nobody knows. Ends every
 * demo session. Only where the demo is on. Returns false when there was nothing to do yet today.
 */
export async function resetDemoRestaurant(db: PrismaClient = prisma) {
  const { seedDemoCafe, findDemoCafe } = await import("../../../prisma/demo-cafe/seed");
  const existing = await findDemoCafe(db);
  if (existing && !existing.isDemo) throw new Error("The sample café in this database is not marked as the public demo; it is not reset");
  if (existing) await db.session.deleteMany({ where: { user: { organizationId: existing.id } } });
  const r = await seedDemoCafe(db, { password: randomBytes(24).toString("base64url"), reset: true, publicDemo: true });
  cache.clear();
  return r;
}

/** The nightly job: once a day after 04:00 India time, where the demo is on. */
export async function runDemoReset(db: PrismaClient = prisma, now = new Date()) {
  if (!demoSignInEnabled()) return { ran: false };
  if (localHour(now, DEMO_TIMEZONE) < DEMO_RESET_HOUR) return { ran: false };
  const runDate = localDate(now, DEMO_TIMEZONE);
  if (!(await claimJobRun(db, DEMO_RESET, "platform", runDate, now))) return { ran: false };
  try {
    const r = await resetDemoRestaurant(db);
    await finishJobRun(db, DEMO_RESET, "platform", runDate, "SUCCESS", { items: r.items }, now);
    return { ran: true };
  } catch (e) {
    log.error("demo restaurant reset failed", { event: "demo_reset_failed", error: e });
    await finishJobRun(db, DEMO_RESET, "platform", runDate, "FAILED", { error: "reset failed" }, now);
    return { ran: false };
  }
}
