/** The rate-limit store contract and the per-process store (see rateLimit.ts for how limits are applied). */

/**
 * The shared rate-limit store could not count a hit (AUTH-03). On a hosted deployment the limiter fails closed: the
 * request is refused with 503 + Retry-After (respond.ts) instead of being counted per process, which would multiply
 * every limit by the number of instances. The message is fixed and client-safe; the underlying database error is
 * logged (scrubbed, throttled) by the store and never attached here, so it cannot reach a response.
 */
export class RateLimitStoreUnavailableError extends Error {
  readonly status = 503;
  readonly retryAfterSeconds = 2;
  constructor() {
    super("Request protection is temporarily unavailable — please retry in a moment");
    this.name = "RateLimitStoreUnavailable";
  }
}

export interface RateLimitStore {
  /** Count one hit for `key` in the current window; returns the new count and window end (ms epoch). */
  hit(key: string, windowMs: number, now?: number): Promise<{ count: number; resetAt: number }>;
  reset(key?: string): Promise<void>;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly maxKeys = 50_000) {}

  async hit(key: string, windowMs: number, now = Date.now()) {
    let w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      if (this.windows.size >= this.maxKeys) this.prune(now);
      w = { count: 0, resetAt: now + windowMs };
      this.windows.set(key, w);
    }
    w.count += 1;
    return { count: w.count, resetAt: w.resetAt };
  }

  async reset(key?: string) {
    if (key) this.windows.delete(key);
    else this.windows.clear();
  }

  private prune(now: number) {
    for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
    // Still full (a flood of distinct keys): drop the oldest half rather than grow without bound.
    if (this.windows.size >= this.maxKeys) [...this.windows.keys()].slice(0, Math.floor(this.maxKeys / 2)).forEach((k) => this.windows.delete(k));
  }
}
