/**
 * Product analytics, built in (owner decision 2026-12-01: no outside tool). Counts how often each part of the app is
 * used, per restaurant per day: never who used it, never what was typed. A request counts once it succeeded for a
 * signed-in person (background polls are not use). Counts are gathered in memory and written once a minute, so a busy
 * POS costs one small upsert per feature per minute, not one write per request. Off in RESTORA Desktop (nobody would
 * read it there) and in tests unless switched on.
 */
import type { PrismaClient } from "@prisma/client";

const FLUSH_MS = 60_000;
const MAX_KEYS = 5_000;

type Key = string; // org|day|feature
const pending = new Map<Key, number>();
let timer: ReturnType<typeof setInterval> | null = null;
let enabled = process.env.AHAROS_DESKTOP !== "1" && process.env.NODE_ENV !== "test" && process.env.USAGE_ANALYTICS !== "off";

export function setUsageEnabled(on: boolean) { enabled = on; }

/** "GET orders/kots" from the request path /api/orders/kots/abc and the route pattern "kots/:id". */
export function featureKey(method: string, apiPath: string, routePath: string): string | null {
  const domain = apiPath.split("/").filter(Boolean)[1];
  if (!domain) return null;
  const first = routePath.split("/").filter(Boolean).find((s) => !s.startsWith(":"));
  return `${method} ${domain}${first ? `/${first}` : ""}`.slice(0, 80);
}

export function recordUsage(organizationId: string, feature: string | null, now = new Date(), db?: () => PrismaClient) {
  if (!enabled || !organizationId || !feature) return;
  const key = `${organizationId}|${now.toISOString().slice(0, 10)}|${feature}`;
  if (!pending.has(key) && pending.size >= MAX_KEYS) return;
  pending.set(key, (pending.get(key) ?? 0) + 1);
  if (!timer && db) {
    timer = setInterval(() => void flushUsage(db()).catch(() => undefined), FLUSH_MS);
    timer.unref?.();
  }
}

/** Writes the gathered counts (add to what is stored). Returns how many rows were touched. */
export async function flushUsage(db: PrismaClient): Promise<number> {
  const batch = [...pending.entries()];
  pending.clear();
  for (const [key, n] of batch) {
    const [organizationId, day, feature] = key.split("|");
    await db.featureUsage.upsert({
      where: { organizationId_day_feature: { organizationId, day, feature } },
      create: { organizationId, day, feature, count: n },
      update: { count: { increment: n } },
    });
  }
  return batch.length;
}

export const pendingUsage = () => pending.size;
