/**
 * Per-restaurant checkout routing (docs/per-restaurant-payments.md). Uses a fake database so the rules are tested
 * without the payment stack: a restaurant's payment goes only through its own connection.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { resolveCheckoutGateway, checkoutConnectionFor, healthCacheKey, connectableCheckoutProvider } from "@/server/services/paymentRouting";

type Row = { id: string; organizationId: string; kind: string; provider: string; mode: string; status: string; updatedAt: Date };

/** Only the one query the routing uses, honouring the where clause it is given. */
function fakeDb(rows: Row[]): PrismaClient {
  return {
    integrationConnection: {
      findMany: async ({ where }: { where: { organizationId: string; kind: string; status: string; mode: { in: string[] } } }) =>
        rows.filter((r) => r.organizationId === where.organizationId && r.kind === where.kind && r.status === where.status && where.mode.in.includes(r.mode)),
    },
  } as unknown as PrismaClient;
}

const row = (over: Partial<Row>): Row => ({ id: "c1", organizationId: "org-a", kind: "PAYMENT", provider: "sbi_upi", mode: "LIVE", status: "CONNECTED", updatedAt: new Date(), ...over });

afterEach(() => vi.unstubAllEnvs());

describe("per-restaurant checkout routing", () => {
  it("in production, a restaurant uses ITS OWN connection and never another restaurant's", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const db = fakeDb([row({ id: "conn-a", organizationId: "org-a" })]);
    const a = await resolveCheckoutGateway("org-a", db);
    expect(a?.connectionId).toBe("conn-a");
    expect(a?.gateway.name).toBe("sbi_upi");
    expect(await resolveCheckoutGateway("org-b", db)).toBeNull();
  });

  it("in production, no connection means unavailable, even when the app-wide setting names a provider", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PAYMENT_PROVIDER", "sbi_upi");
    expect(await resolveCheckoutGateway("org-new", fakeDb([]))).toBeNull();
  });

  it("outside production, with no connection, the app-wide provider is the test fallback", async () => {
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("PAYMENT_PROVIDER", "sbi_upi");
    const g = await resolveCheckoutGateway("org-new", fakeDb([]));
    expect(g).toEqual({ gateway: expect.anything(), connectionId: null });
    expect(g?.gateway.name).toBe("sbi_upi");
  });

  it("Razorpay is never offered for a new checkout, even when connected", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const db = fakeDb([row({ provider: "razorpay" })]);
    expect(connectableCheckoutProvider("razorpay")).toBe(false);
    expect(await checkoutConnectionFor(db, "org-a")).toBeNull();
    expect(await resolveCheckoutGateway("org-a", db)).toBeNull();
  });

  it("production uses only LIVE connections; a SANDBOX connection is ignored there", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await resolveCheckoutGateway("org-a", fakeDb([row({ mode: "SANDBOX" })]))).toBeNull();
  });

  it("a test adapter connected in production is refused, not used as a fallback", async () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(await resolveCheckoutGateway("org-a", fakeDb([row({ provider: "mock", mode: "LIVE" })]))).toBeNull();
  });

  it("health cache keys differ per restaurant and per connection", () => {
    expect(healthCacheKey("org-a", "conn-a", "sbi_upi", "LIVE")).not.toBe(healthCacheKey("org-b", "conn-b", "sbi_upi", "LIVE"));
    expect(healthCacheKey("org-a", "conn-a", "sbi_upi", "LIVE")).not.toBe(healthCacheKey("org-a", "conn-a2", "sbi_upi", "LIVE"));
  });
});
