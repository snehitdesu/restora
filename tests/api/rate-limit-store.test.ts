/**
 * The shared rate-limit store (audit SE-03): counters in the application database, so several instances count against the same
 * number. Atomic under concurrency, windows roll over, instances share state. A database failure fails closed on a hosted
 * deployment (AUTH-03) and degrades to per-process counting only on the desktop / local runs.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { DatabaseRateLimitStore, sweepRateLimitWindows, RATE_LIMIT_RETENTION_MS } from "@/server/api/rateLimitDb";
import { RateLimitError, RateLimitStoreUnavailableError, RATE_POLICIES, enforceRateLimit, getRateLimitStore, resetRateLimitStoreForTests, setRateLimitStoreForTests, MemoryRateLimitStore } from "@/server/api/rateLimit";
import { counterValue } from "@/server/observability/metrics";
import { setLogSink } from "@/server/observability/log";
import { housekeeping } from "@/server/ops/worker";
import { uniq } from "../domain/growthSupport";

const key = (name = "k") => `test:${name}:${uniq()}`;

beforeEach(() => resetRateLimitStoreForTests());
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); resetRateLimitStoreForTests(); });
afterAll(async () => { await prisma.$disconnect(); });

describe("DatabaseRateLimitStore", () => {
  it("counts hits inside a window and starts a new window when it has ended", async () => {
    const s = new DatabaseRateLimitStore();
    const k = key();
    const t0 = 1_800_000_000_000;
    expect(await s.hit(k, 60_000, t0)).toEqual({ count: 1, resetAt: t0 + 60_000 });
    expect(await s.hit(k, 60_000, t0 + 10_000)).toEqual({ count: 2, resetAt: t0 + 60_000 });
    expect(await s.hit(k, 60_000, t0 + 59_999)).toEqual({ count: 3, resetAt: t0 + 60_000 });
    expect(await s.hit(k, 60_000, t0 + 60_000)).toEqual({ count: 1, resetAt: t0 + 120_000 }); // the window ended at t0 + 60,000
    expect(await s.hit(key("other"), 60_000, t0)).toMatchObject({ count: 1 }); // keys are independent
  });

  it("two instances sharing one database share one count; concurrent hits are never lost", async () => {
    const a = new DatabaseRateLimitStore();
    const b = new DatabaseRateLimitStore();
    const k = key("shared");
    const now = Date.now();
    const results = await Promise.all(Array.from({ length: 40 }, (_, i) => (i % 2 ? a : b).hit(k, 60_000, now)));
    expect(results.map((r) => r.count).sort((x, y) => x - y)).toEqual(Array.from({ length: 40 }, (_, i) => i + 1));
    expect(Number((await prisma.rateLimitWindow.findUniqueOrThrow({ where: { key: k } })).count)).toBe(40);
  });

  it("reset forgets one key or all of them", async () => {
    const s = new DatabaseRateLimitStore();
    const [a, b] = [key("a"), key("b")];
    await s.hit(a, 60_000);
    await s.hit(b, 60_000);
    await s.reset(a);
    expect(await s.hit(a, 60_000)).toMatchObject({ count: 1 });
    expect(await s.hit(b, 60_000)).toMatchObject({ count: 2 });
  });

  it("desktop / local (fail-open allowed): if the database cannot be reached the limit still applies in this process, and it is reported", async () => {
    const broken = { $queryRaw: vi.fn().mockRejectedValue(new Error("connection refused")) } as never;
    const s = new DatabaseRateLimitStore(broken, { failClosed: false });
    const k = key();
    const before = counterValue("restora_rate_limit_store_errors_total");
    expect(await s.hit(k, 60_000, 1000)).toMatchObject({ count: 1 });
    expect(await s.hit(k, 60_000, 2000)).toMatchObject({ count: 2 });
    expect(counterValue("restora_rate_limit_store_errors_total") - before).toBe(2);
  });
});

// AUTH-03: hosted deployments must never fall back to per-process counters.
describe("DatabaseRateLimitStore on a hosted deployment (fail closed)", () => {
  const SECRET_URL = "postgresql://app:pw-must-not-leak@db.internal:5432/restora";
  const dbError = () => new Error(`Can't reach database server at ${SECRET_URL}: INSERT INTO "RateLimitWindow" failed`);
  const hosted = (vars: Record<string, string>) => {
    for (const k of ["VERCEL", "VERCEL_ENV", "RAILWAY_ENVIRONMENT_NAME"]) vi.stubEnv(k, "");
    for (const [k, v] of Object.entries(vars)) vi.stubEnv(k, v);
  };
  const capture = () => {
    const lines: string[] = [];
    const restore = setLogSink((_level, line) => lines.push(line));
    return { lines, restore };
  };

  it("is decided by the environment: Vercel production / preview and Railway production / staging fail closed; desktop and local do not", () => {
    const broken = {} as never;
    hosted({});
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(false);
    hosted({ AHAROS_DESKTOP: "1" });
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(false);
    hosted({ VERCEL: "1", VERCEL_ENV: "development" });
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(false);
    hosted({ VERCEL: "1", VERCEL_ENV: "production" });
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(true);
    hosted({ VERCEL: "1", VERCEL_ENV: "preview" });
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(true);
    hosted({ RAILWAY_ENVIRONMENT_NAME: "production" });
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(true);
    hosted({ RAILWAY_ENVIRONMENT_NAME: "staging" });
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(true);
  });

  it("a PostgreSQL production server with no platform variables (Antideploy, self-hosted) fails closed too; SQLite and the desktop do not", () => {
    const broken = {} as never;
    hosted({ NODE_ENV: "production", DATABASE_URL: "postgresql://app@db.internal:5432/restora" });
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(true);
    hosted({ NODE_ENV: "production", DATABASE_URL: "file:./restora.db" });
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(false);
    hosted({ NODE_ENV: "production", DATABASE_URL: "postgresql://app@db.internal:5432/restora", AHAROS_DESKTOP: "1" });
    expect(new DatabaseRateLimitStore(broken).failClosed).toBe(false);
  });

  it("on an Antideploy-like server a database failure is a 503-class refusal, never a per-process count", async () => {
    hosted({ NODE_ENV: "production", DATABASE_URL: "postgresql://app@db.internal:5432/restora", RATE_LIMIT_STORE: "database" });
    const memoryHit = vi.spyOn(MemoryRateLimitStore.prototype, "hit");
    setRateLimitStoreForTests(new DatabaseRateLimitStore({ $queryRaw: vi.fn().mockRejectedValue(dbError()) } as never));
    const c = capture();
    let err: unknown;
    try {
      err = await enforceRateLimit(RATE_POLICIES.loginPerEmail, "owner@example.test").then(() => null, (e: unknown) => e);
    } finally {
      c.restore();
    }
    expect(err).toBeInstanceOf(RateLimitStoreUnavailableError);
    expect(memoryHit).not.toHaveBeenCalled();
  });

  it("a database failure throws RateLimitStoreUnavailableError, never counts in memory, and is counted in the metric", async () => {
    hosted({ VERCEL: "1", VERCEL_ENV: "production" });
    const memoryHit = vi.spyOn(MemoryRateLimitStore.prototype, "hit");
    const s = new DatabaseRateLimitStore({ $queryRaw: vi.fn().mockRejectedValue(dbError()) } as never);
    const before = counterValue("restora_rate_limit_store_errors_total");
    const c = capture();
    try {
      for (let i = 0; i < 3; i++) {
        const err = await s.hit(key(), 60_000, 1000 + i).then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(RateLimitStoreUnavailableError);
        expect((err as RateLimitStoreUnavailableError).status).toBe(503);
        expect((err as Error).message).not.toMatch(/pw-must-not-leak|db\.internal|INSERT|RateLimitWindow/);
      }
    } finally {
      c.restore();
    }
    expect(memoryHit).not.toHaveBeenCalled();
    expect(counterValue("restora_rate_limit_store_errors_total") - before).toBe(3);
  });

  it("enforceRateLimit propagates the storage error (not a 429, not a silent pass)", async () => {
    hosted({ RAILWAY_ENVIRONMENT_NAME: "production", RATE_LIMIT_STORE: "database" });
    setRateLimitStoreForTests(new DatabaseRateLimitStore({ $queryRaw: vi.fn().mockRejectedValue(dbError()) } as never));
    const err = await enforceRateLimit(RATE_POLICIES.loginPerIp, "203.0.113.9").then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitStoreUnavailableError);
    expect(err).not.toBeInstanceOf(RateLimitError);
  });

  it("the warning is throttled to one a minute and never carries the password, the key or the SQL", async () => {
    hosted({ VERCEL: "1", VERCEL_ENV: "production" });
    const s = new DatabaseRateLimitStore({ $queryRaw: vi.fn().mockRejectedValue(dbError()) } as never);
    const c = capture();
    try {
      await s.hit("login-ip:abc", 60_000, 100_000).catch(() => undefined);
      await s.hit("login-ip:abc", 60_000, 130_000).catch(() => undefined); // within the minute: silent
      await s.hit("login-ip:abc", 60_000, 170_001).catch(() => undefined); // a minute later: warned again
    } finally {
      c.restore();
    }
    const warned = c.lines.filter((l) => l.includes("rate_limit_store_error"));
    expect(warned).toHaveLength(2);
    expect(warned[0]).toMatch(/fail closed/);
    for (const l of warned) {
      expect(l).not.toContain("pw-must-not-leak");
      expect(l).not.toContain("login-ip:abc");
    }
  });

  it("an explicit failClosed: true overrides a non-hosted environment", async () => {
    hosted({});
    const s = new DatabaseRateLimitStore({ $queryRaw: vi.fn().mockRejectedValue(dbError()) } as never, { failClosed: true });
    await expect(s.hit(key(), 60_000)).rejects.toBeInstanceOf(RateLimitStoreUnavailableError);
  });

});

describe("DatabaseRateLimitStore retention", () => {
  it("windows that ended long ago are swept by housekeeping; recent ones are kept", async () => {
    const s = new DatabaseRateLimitStore();
    const old = key("old");
    const fresh = key("fresh");
    const now = Date.now();
    await s.hit(old, 1000, now - 3 * RATE_LIMIT_RETENTION_MS);
    await s.hit(fresh, 60_000, now);
    expect(await sweepRateLimitWindows(prisma, now)).toBeGreaterThanOrEqual(1);
    expect(await prisma.rateLimitWindow.findUnique({ where: { key: old } })).toBeNull();
    expect(await prisma.rateLimitWindow.findUnique({ where: { key: fresh } })).not.toBeNull();
    await s.hit(old, 1000, now - 3 * RATE_LIMIT_RETENTION_MS);
    await housekeeping(prisma, new Date(now));
    expect(await prisma.rateLimitWindow.findUnique({ where: { key: old } })).toBeNull();
  });
});

describe("selecting the store", () => {
  it("memory is the default; database is available; anything else is refused loudly", () => {
    expect(getRateLimitStore()).toBeInstanceOf(MemoryRateLimitStore);
    resetRateLimitStoreForTests();
    vi.stubEnv("RATE_LIMIT_STORE", "database");
    expect(getRateLimitStore()).toBeInstanceOf(DatabaseRateLimitStore);
    resetRateLimitStoreForTests();
    vi.stubEnv("RATE_LIMIT_STORE", "redis");
    expect(() => getRateLimitStore()).toThrow(/not supported/);
  });

  it("a limit is enforced across instances: the 11th login attempt on any of them is a 429 with Retry-After", async () => {
    vi.stubEnv("RATE_LIMIT_STORE", "database");
    const email = `someone-${uniq()}@x.test`;
    const policy = RATE_POLICIES.loginPerEmail; // 10 per 15 minutes
    const now = Date.now();
    for (let i = 0; i < policy.limit; i++) await enforceRateLimit(policy, email, now);
    // "Another instance": a fresh store object over the same database.
    resetRateLimitStoreForTests();
    const err = await enforceRateLimit(policy, email, now + 1000).then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(RateLimitError);
    expect((err as RateLimitError).status).toBe(429);
    expect((err as RateLimitError).retryAfterSeconds).toBeGreaterThan(0);
    // The window ending lets the person try again.
    await expect(enforceRateLimit(policy, email, now + policy.windowMs + 1)).resolves.toBeUndefined();
  });
});
