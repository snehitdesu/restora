/**
 * Rate-limit counters kept in the application database (audit SE-03), so every app instance counts against the same
 * number. Select it with RATE_LIMIT_STORE=database; the per-process store stays the default (one instance, the desktop app).
 *
 * One statement per hit: an upsert that starts a new window when the old one has ended and otherwise adds one, returning the
 * new count. It is atomic on SQLite and PostgreSQL, so concurrent requests on different instances never lose a count.
 *
 * If the database cannot be reached (AUTH-03), every failure is counted in a metric and logged (throttled, scrubbed), then:
 *  - hosted deployments (Vercel / Railway, production and staging, and any PostgreSQL production server such as
 *    Antideploy — config/env.ts sharedRateLimitDeployment) FAIL CLOSED: the hit
 *    throws RateLimitStoreUnavailableError, which respond.ts turns into 503 + Retry-After. Counting per process there would
 *    silently multiply every limit by the number of instances;
 *  - anywhere else (the desktop app, local runs: one process) the hit is counted in this process instead, as before.
 * The choice is made once per store from the environment; tests may pass it explicitly.
 */
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";
import { sharedRateLimitDeployment } from "@/server/config/env";
import { MemoryRateLimitStore, RateLimitStoreUnavailableError, type RateLimitStore } from "@/server/api/rateLimitStore";

/** Windows that ended more than this long ago are removed by the worker. */
export const RATE_LIMIT_RETENTION_MS = 60 * 60_000;

export type DatabaseRateLimitStoreOptions = {
  /** Refuse (throw RateLimitStoreUnavailableError) instead of counting per process when the database fails. Default: on any hosted deployment. */
  failClosed?: boolean;
};

export class DatabaseRateLimitStore implements RateLimitStore {
  private readonly fallback = new MemoryRateLimitStore();
  private lastWarn = 0;
  readonly failClosed: boolean;
  constructor(private readonly db: PrismaClient = prisma, opts: DatabaseRateLimitStoreOptions = {}) {
    this.failClosed = opts.failClosed ?? sharedRateLimitDeployment() !== null;
  }

  async hit(key: string, windowMs: number, now = Date.now()) {
    const resetAt = BigInt(now + windowMs);
    const at = BigInt(now);
    try {
      const rows = await this.db.$queryRaw<Array<{ count: number | bigint; resetAt: number | bigint }>>`
        INSERT INTO "RateLimitWindow" ("key", "count", "resetAt") VALUES (${key}, 1, ${resetAt})
        ON CONFLICT ("key") DO UPDATE SET
          "count" = CASE WHEN "RateLimitWindow"."resetAt" <= ${at} THEN 1 ELSE "RateLimitWindow"."count" + 1 END,
          "resetAt" = CASE WHEN "RateLimitWindow"."resetAt" <= ${at} THEN ${resetAt} ELSE "RateLimitWindow"."resetAt" END
        RETURNING "count", "resetAt"`;
      return { count: Number(rows[0].count), resetAt: Number(rows[0].resetAt) };
    } catch (e) {
      inc("restora_rate_limit_store_errors_total");
      if (now - this.lastWarn > 60_000) {
        this.lastWarn = now;
        // `error` goes through the logger's scrubber; the key (a hash) and the SQL are never logged.
        log.warn(this.failClosed ? "rate limit store unavailable; refusing limited requests (fail closed)" : "rate limit store unavailable; counting in this process only", { event: "rate_limit_store_error", failClosed: this.failClosed, error: e });
      }
      if (this.failClosed) throw new RateLimitStoreUnavailableError();
      return this.fallback.hit(key, windowMs, now);
    }
  }

  async reset(key?: string) {
    await this.db.rateLimitWindow.deleteMany({ where: key ? { key } : {} });
    await this.fallback.reset(key);
  }
}

/** Remove windows that ended long ago. Returns how many. */
export async function sweepRateLimitWindows(db: PrismaClient = prisma, now = Date.now()): Promise<number> {
  return (await db.rateLimitWindow.deleteMany({ where: { resetAt: { lt: BigInt(now - RATE_LIMIT_RETENTION_MS) } } })).count;
}
