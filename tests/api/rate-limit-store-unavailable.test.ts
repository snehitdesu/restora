/**
 * AUTH-03: when the shared rate-limit store cannot be reached on a hosted deployment the limiter fails closed, and every
 * path a limited request can take answers a controlled 503 + Retry-After with a stable code — never a 500, never the
 * database error, never a silent pass. Over-limit requests keep their 429.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { fail } from "@/server/api/respond";
import { RateLimitError, RateLimitStoreUnavailableError, resetRateLimitStoreForTests, setRateLimitStoreForTests } from "@/server/api/rateLimit";
import { DatabaseRateLimitStore } from "@/server/api/rateLimitDb";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import * as pinRoute from "@/app/api/auth/pin/[[...path]]/route";
import * as qrRoute from "@/app/api/qr/[[...path]]/route";

const SECRET_URL = "postgresql://app:pw-must-not-leak@db.internal:5432/restora";
const dbDown = () => new Error(`Can't reach database server at ${SECRET_URL}`);

beforeEach(() => resetRateLimitStoreForTests());
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetRateLimitStoreForTests();
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("respond.fail: the storage error", () => {
  it("is a 503 with Retry-After, a stable code and a fixed client-safe message", async () => {
    const res = fail(new RateLimitStoreUnavailableError());
    expect(res.status).toBe(503);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    const body = await res.json();
    expect(body).toEqual({ ok: false, error: { code: "RateLimitStoreUnavailable", message: expect.any(String) } });
    expect(body.error.message).not.toMatch(/database|prisma|sql|postgres/i);
  });

  it("over-limit is still a 429 with Retry-After", async () => {
    const res = fail(new RateLimitError(42));
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("42");
    expect((await res.json()).error.code).toBe("RateLimitError");
  });

  it("the existing database-unavailable 503 is unchanged", async () => {
    const { Prisma } = await import("@prisma/client");
    const res = fail(new Prisma.PrismaClientInitializationError(`Can't reach database server at ${SECRET_URL}`, "5.0.0", "P1001"));
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("2");
    const body = await res.json();
    expect(body.error.code).toBe("Unavailable");
    expect(JSON.stringify(body)).not.toContain("pw-must-not-leak");
  });
});

describe("limited routes while the shared store is down on hosted production", () => {
  beforeEach(() => {
    for (const k of ["RAILWAY_ENVIRONMENT_NAME"]) vi.stubEnv(k, "");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("RATE_LIMIT_STORE", "database");
    vi.stubEnv("RATE_LIMIT_DISABLED", "");
    // Built after the env stubs, so it decides fail-closed from "Vercel production" exactly as the real store would.
    setRateLimitStoreForTests(new DatabaseRateLimitStore({ $queryRaw: vi.fn().mockRejectedValue(dbDown()) } as never));
  });

  const expectControlled503 = async (res: Response) => {
    const text = await res.text();
    expect(res.status).toBe(503);
    expect(Number(res.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(JSON.parse(text).error.code).toBe("RateLimitStoreUnavailable");
    expect(text).not.toContain("pw-must-not-leak");
    expect(text).not.toContain("db.internal");
  };

  it("a direct route handler (sign-in) answers 503", async () => {
    const res = await loginRoute(new NextRequest("http://localhost/api/auth/login", { method: "POST", body: JSON.stringify({ email: "nobody@example.test", password: "x" }), headers: { host: "localhost", "x-forwarded-for": "203.0.113.7" } }));
    await expectControlled503(res);
  });

  it("a createRouter route (public PIN lock screen) answers 503", async () => {
    const req = new NextRequest("http://localhost/api/auth/pin/terminal", { method: "GET", headers: { host: "localhost", "x-forwarded-for": "203.0.113.8" } });
    const res = await (pinRoute as unknown as { GET: (r: NextRequest, c: unknown) => Promise<Response> }).GET(req, { params: Promise.resolve({ path: ["terminal"] }) });
    await expectControlled503(res);
  });

  it("the guest router (QR ordering) answers 503", async () => {
    const req = new NextRequest("http://localhost/api/qr/t/no-such-token", { method: "GET", headers: { host: "localhost", "x-forwarded-for": "203.0.113.9" } });
    const res = await (qrRoute as unknown as { GET: (r: NextRequest, c: unknown) => Promise<Response> }).GET(req, { params: Promise.resolve({ path: ["t", "no-such-token"] }) });
    await expectControlled503(res);
  });
});
