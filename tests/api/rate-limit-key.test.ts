/**
 * Rate-limit store keys are a KEYED hash of the subject (email, IP, user, table token).
 *
 * A plain sha256 of an IPv4 address is reversible by enumerating 2^32 addresses, and an email by hashing a list of
 * known addresses, so anyone who could read the shared rate-limit table (hosted, RATE_LIMIT_STORE=database) would
 * learn who tried to sign in and from where. Keying the hash with the deployment secret removes that.
 */
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { RATE_POLICIES, rateLimitKey } from "@/server/api/rateLimit";

const ORIGINAL = process.env.AUTH_SECRET;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.AUTH_SECRET;
  else process.env.AUTH_SECRET = ORIGINAL;
});

describe("rateLimitKey", () => {
  it("keeps the policy prefix and never contains the subject", () => {
    process.env.AUTH_SECRET = "a".repeat(48);
    const key = rateLimitKey(RATE_POLICIES.loginPerEmail, "owner@example.test");
    expect(key.startsWith("login-email:")).toBe(true);
    expect(key).not.toContain("owner@example.test");
    expect(key).toMatch(/^login-email:[0-9a-f]{64}$/);
  });

  it("is not the unkeyed sha256 of the subject (not reversible from a list of addresses)", () => {
    process.env.AUTH_SECRET = "a".repeat(48);
    const ip = "203.0.113.7";
    const unkeyed = createHash("sha256").update(ip).digest("hex");
    expect(rateLimitKey(RATE_POLICIES.loginPerIp, ip)).not.toBe(`login-ip:${unkeyed}`);
  });

  it("is stable for one secret, so every instance sharing the secret counts the same subject together", () => {
    process.env.AUTH_SECRET = "b".repeat(48);
    expect(rateLimitKey(RATE_POLICIES.loginPerIp, "198.51.100.1")).toBe(rateLimitKey(RATE_POLICIES.loginPerIp, "198.51.100.1"));
  });

  it("differs between deployments with different secrets", () => {
    process.env.AUTH_SECRET = "c".repeat(48);
    const first = rateLimitKey(RATE_POLICIES.loginPerEmail, "staff@example.test");
    process.env.AUTH_SECRET = "d".repeat(48);
    expect(rateLimitKey(RATE_POLICIES.loginPerEmail, "staff@example.test")).not.toBe(first);
  });

  it("separates policies for the same subject", () => {
    process.env.AUTH_SECRET = "e".repeat(48);
    const a = rateLimitKey(RATE_POLICIES.loginPerIp, "192.0.2.1").split(":")[1];
    const b = rateLimitKey(RATE_POLICIES.pinPerIp, "192.0.2.1").split(":")[1];
    expect(a).not.toBe(b);
  });

  it("still works without AUTH_SECRET (development / tests), without throwing", () => {
    delete process.env.AUTH_SECRET;
    expect(rateLimitKey(RATE_POLICIES.search, "user-1")).toMatch(/^search:[0-9a-f]{64}$/);
  });
});
