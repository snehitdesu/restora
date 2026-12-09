/**
 * Rate limiting for security-sensitive and expensive endpoints.
 *
 * Fixed-window counters behind a `RateLimitStore` interface:
 *  - MemoryRateLimitStore (default): per-process. Correct for local development
 *    and single-instance deployments.
 *  - DatabaseRateLimitStore (rateLimitDb.ts): the counters live in the application
 *    database, so several instances share them. REQUIRED when more than one
 *    instance serves the same restaurant, and mandatory on hosted production
 *    (config/env.ts, AUTH-03). On a hosted deployment a database failure fails
 *    closed (503, RateLimitStoreUnavailableError) instead of counting per process.
 *    Any other value fails loudly instead of silently degrading to per-process limits.
 *
 * Keys are `policy:HMAC-SHA256(AUTH_SECRET-derived key, subject)` (rateLimitKey), so no store — the database
 * one included — ever holds the email address or IP it counts, nor a hash reversible from a list of them.
 *
 * Env: RATE_LIMIT_DISABLED=true turns limiting off (e.g. load tests);
 *      RATE_LIMIT_STORE=memory|database.
 *
 * Client IP comes from X-Forwarded-For, which is only trustworthy behind a
 * reverse proxy. Proxies APPEND the address they saw, so the client controls
 * every entry left of the ones added by our own proxies: the IP is read
 * TRUSTED_PROXY_HOPS entries from the RIGHT (default 1 = one proxy / load
 * balancer in front of the app). Taking the leftmost entry (as before) let a
 * client pick a fresh "IP" per request, defeating the per-IP login limit and
 * flooding the store. Login is ALSO limited per email.
 */
import { createHmac } from "node:crypto";
import type { NextRequest } from "next/server";
import { DatabaseRateLimitStore } from "@/server/api/rateLimitDb";
import { MemoryRateLimitStore, type RateLimitStore } from "@/server/api/rateLimitStore";
import { trustedProxyHops } from "@/server/api/originPolicy";

export class RateLimitError extends Error {
  status = 429;
  retryAfterSeconds: number;
  constructor(retryAfterSeconds: number, message = "Too many requests") {
    super(message);
    this.name = "RateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export { MemoryRateLimitStore, RateLimitStoreUnavailableError, type RateLimitStore } from "@/server/api/rateLimitStore";

let store: RateLimitStore | null = null;
export function getRateLimitStore(): RateLimitStore {
  if (store) return store;
  const kind = (process.env.RATE_LIMIT_STORE ?? "memory").trim().toLowerCase() || "memory";
  if (kind !== "memory" && kind !== "database") throw new Error(`RATE_LIMIT_STORE=${kind} is not supported; use "memory" (one instance) or "database" (shared by every instance)`);
  store = kind === "database" ? new DatabaseRateLimitStore() : new MemoryRateLimitStore();
  return store;
}

/** Tests only: forget the chosen store so the next call reads RATE_LIMIT_STORE again. */
export function resetRateLimitStoreForTests(): void {
  store = null;
}

/** Tests only: use this store (e.g. a DatabaseRateLimitStore over an unreachable database) until the next reset. */
export function setRateLimitStoreForTests(s: RateLimitStore): void {
  store = s;
}

export type RatePolicy = { name: string; limit: number; windowMs: number };

export const RATE_POLICIES = {
  loginPerEmail: { name: "login-email", limit: 10, windowMs: 15 * 60_000 },
  loginPerIp: { name: "login-ip", limit: 50, windowMs: 60_000 },
  /** "Try the demo": a new demo session per address at most this often. */
  demoPerIp: { name: "demo-ip", limit: 10, windowMs: 60 * 60_000 },
  passwordResetPerEmail: { name: "pwreset-email", limit: 5, windowMs: 60 * 60_000 },
  passwordResetPerIp: { name: "pwreset-ip", limit: 20, windowMs: 15 * 60_000 },
  passwordCompletePerIp: { name: "pwcomplete-ip", limit: 20, windowMs: 15 * 60_000 },
  // Restaurant sign-up (anonymous): each request sends one email, so both limits stay low; the email key is HMAC-ed.
  signupRequestPerIp: { name: "signup-ip", limit: 10, windowMs: 60 * 60_000 },
  signupRequestPerEmail: { name: "signup-email", limit: 3, windowMs: 60 * 60_000 },
  signupCompletePerIp: { name: "signup-complete-ip", limit: 20, windowMs: 15 * 60_000 },
  // Whole site, per day: sign-up emails share the host's email quota with password resets and security notices
  // (Antideploy Go: 100 addresses/day per app), so public sign-up can never use all of it. RESTORA_SIGNUP_DAILY_EMAIL_LIMIT
  // overrides the limit (1–1000).
  signupRequestPerSite: { name: "signup-site", limit: 40, windowMs: 24 * 60 * 60_000 },
  passwordChangePerUser: { name: "pwchange-user", limit: 10, windowMs: 15 * 60_000 },
  reauthPerUser: { name: "reauth-user", limit: 30, windowMs: 15 * 60_000 },
  // Staff PIN sign-in / switching / in-place approvals at an enrolled terminal (server/auth/staffPin.ts). Each PIN also
  // locks itself after a few wrong tries; these bound a device cycling through every profile, and anonymous callers.
  pinPerTerminal: { name: "pin-terminal", limit: 120, windowMs: 15 * 60_000 },
  pinPerIp: { name: "pin-ip", limit: 200, windowMs: 60_000 },
  pinSetPerUser: { name: "pin-set-user", limit: 10, windowMs: 15 * 60_000 },
  // Owner recovery codes: redeeming is anonymous (email + code), so it is held far below what a guess needs.
  recoveryRedeemPerIp: { name: "recovery-ip", limit: 10, windowMs: 15 * 60_000 },
  recoveryRedeemPerEmail: { name: "recovery-email", limit: 5, windowMs: 60 * 60_000 },
  recoveryGeneratePerUser: { name: "recovery-gen-user", limit: 5, windowMs: 60 * 60_000 },
  // Support-authorized Owner recovery: both steps are anonymous. Asking is cheap but must not flood support or the
  // audit log; completing needs a 512-bit signature, so these limits bound noise, not guessing.
  ownerRecoveryRequestPerIp: { name: "owner-recovery-req-ip", limit: 10, windowMs: 15 * 60_000 },
  ownerRecoveryRequestPerEmail: { name: "owner-recovery-req-email", limit: 3, windowMs: 60 * 60_000 },
  ownerRecoveryCompletePerIp: { name: "owner-recovery-ip", limit: 10, windowMs: 15 * 60_000 },
  ownerRecoveryCompletePerEmail: { name: "owner-recovery-email", limit: 5, windowMs: 60 * 60_000 },
  emailVerifyRequestPerUser: { name: "email-verify-user", limit: 3, windowMs: 60 * 60_000 },
  emailVerifyPerIp: { name: "email-verify-ip", limit: 20, windowMs: 15 * 60_000 },
  webhook: { name: "webhook", limit: 600, windowMs: 60_000 },
  export: { name: "export", limit: 20, windowMs: 60_000 },
  importPerUser: { name: "import-user", limit: 30, windowMs: 10 * 60_000 },
  report: { name: "report", limit: 120, windowMs: 60_000 },
  // The search box fires as people type (debounced); a runaway client is not a person.
  search: { name: "search", limit: 240, windowMs: 60_000 },
  // One-guest customer lookups (exact phone / id, including the exact match in universal search) by someone without
  // bulk customer access (customer.export). Keyed by the user, not the session, so signing in again does not reset
  // it; generous for a counter (one lookup per order) and far too slow to work through a list of phone numbers or ids.
  customerLookup: { name: "customer-lookup-user", limit: 60, windowMs: 10 * 60_000 },
  // Calls that reach an external provider or device (test connection / test print / test message).
  integrationAction: { name: "integration-action", limit: 30, windowMs: 60_000 },
  // Print stations (cloud counters polling the print queue every 1.5 s, ~40 claims a minute plus one report per print):
  // per station, and per IP before the token is checked (guessing tokens cannot hammer the database).
  printStation: { name: "print-station", limit: 240, windowMs: 60_000 },
  printAgentIp: { name: "print-agent-ip", limit: 600, windowMs: 60_000 },
  // Staff table-QR scanner checks (per user): a person checks a handful of codes; a loop guessing tokens is not a person.
  qrScanPerUser: { name: "qr-scan-user", limit: 60, windowMs: 60_000 },
  // Desktop sync: a feed poll every few seconds plus queued actions; one device per signed-in user.
  syncPerUser: { name: "sync-user", limit: 300, windowMs: 60_000 },
  // Guest QR ordering (anonymous). Guests behind restaurant Wi-Fi share one IP,
  // so per-IP limits are generous; order placement is also capped per table.
  guestReadPerIp: { name: "guest-read-ip", limit: 600, windowMs: 60_000 },
  guestWritePerIp: { name: "guest-write-ip", limit: 60, windowMs: 60_000 },
  guestOrderPerTable: { name: "guest-order-table", limit: 20, windowMs: 10 * 60_000 },
  // Cart re-pricing (read-only POST): several guests on one café Wi-Fi share an IP.
  guestQuotePerIp: { name: "guest-quote-ip", limit: 240, windowMs: 60_000 },
  // One feedback answer per order; a link or an order key being hammered is not a guest.
  guestFeedbackPerKey: { name: "guest-feedback-key", limit: 10, windowMs: 10 * 60_000 },
  guestUnsubscribePerIp: { name: "guest-unsub-ip", limit: 30, windowMs: 10 * 60_000 },
  // Table-booking requests: a few per device per hour, and a few per phone number per day (a phone cannot flood the staff screen).
  guestReservationPerIp: { name: "guest-resv-ip", limit: 8, windowMs: 60 * 60_000 },
  guestReservationPerPhone: { name: "guest-resv-phone", limit: 5, windowMs: 24 * 60 * 60_000 },
} satisfies Record<string, RatePolicy>;

// One definition shared with the forwarded-host rule (originPolicy.ts), so client-address and host trust cannot diverge.
export { trustedProxyHops };

export function clientIp(req: NextRequest | Request, hops = trustedProxyHops()): string {
  const chain = (req.headers.get("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  // The entry added by the outermost trusted proxy; if the chain is shorter than
  // expected (misconfigured / no proxy), fall back to its first entry.
  const ip = chain.length ? chain[Math.max(0, chain.length - hops)] : req.headers.get("x-real-ip")?.trim();
  return (ip || "unknown").slice(0, 64);
}

/**
 * The store key for one subject (email, IP, user, table) under a policy: `policy:HMAC-SHA256(secret, policy|subject)`.
 *
 * Keyed, not a plain sha256: an IPv4 address is recoverable from its sha256 by enumerating 2^32 addresses and an
 * email by hashing a list of addresses, so the shared database store (RATE_LIMIT_STORE=database) would otherwise
 * reveal who tried to sign in and from where to anyone able to read that table. Every instance of one deployment
 * shares AUTH_SECRET, so they still count a subject together. Rotating AUTH_SECRET (or upgrading from the unkeyed
 * scheme) starts fresh counters once: the windows are minutes long and the rows hold nothing else.
 * Without AUTH_SECRET (development / tests only — production refuses to start without it) a fixed label is used.
 */
export function rateLimitKey(policy: Pick<RatePolicy, "name">, subject: string): string {
  const secret = process.env.AUTH_SECRET || "restora-rate-limit-dev";
  const digest = createHmac("sha256", `restora-rate-limit-v1:${secret}`).update(`${policy.name}\u0000${subject}`).digest("hex");
  return `${policy.name}:${digest}`;
}

/** Count a hit and throw RateLimitError (429 + Retry-After) when over the limit. */
export async function enforceRateLimit(policy: RatePolicy, key: string, now = Date.now()): Promise<void> {
  if (process.env.RATE_LIMIT_DISABLED === "true") return;
  const { count, resetAt } = await getRateLimitStore().hit(rateLimitKey(policy, key), policy.windowMs, now);
  if (count > policy.limit) throw new RateLimitError(Math.max(1, Math.ceil((resetAt - now) / 1000)));
}

/** The site-wide daily sign-up email limit: RESTORA_SIGNUP_DAILY_EMAIL_LIMIT (1–1000) or the policy's default. */
export function signupDailyEmailPolicy(env: NodeJS.ProcessEnv = process.env): RatePolicy {
  const n = Number(env.RESTORA_SIGNUP_DAILY_EMAIL_LIMIT?.trim());
  const base = RATE_POLICIES.signupRequestPerSite;
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? { ...base, limit: n } : base;
}
