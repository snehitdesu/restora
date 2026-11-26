/**
 * Per-restaurant checkout routing (docs/per-restaurant-payments.md). Uses a fake database so the rules are tested
 * without the payment stack: a restaurant's payment goes only through its own connection.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { resolveCheckoutGateway, checkoutConnectionFor, healthCacheKey, connectableCheckoutProvider, gatewayForPayment } from "@/server/services/paymentRouting";
import { encryptSecret } from "@/server/integrations/secrets";
import { RazorpayPaymentProvider } from "@/integrations/payment";
import { ProviderUnavailableError } from "@/integrations/policy";

type Row = { id: string; organizationId: string; kind: string; provider: string; mode: string; status: string; updatedAt: Date; credentialsEnc?: string | null };

/** Only the one query the routing uses, honouring the where clause it is given. */
function fakeDb(rows: Row[]): PrismaClient {
  return {
    integrationConnection: {
      findMany: async ({ where }: { where: { organizationId: string; kind: string; status: string; mode: { in: string[] } } }) =>
        rows.filter((r) => r.organizationId === where.organizationId && r.kind === where.kind && r.status === where.status && where.mode.in.includes(r.mode)),
      findFirst: async ({ where }: { where: { id: string; organizationId: string; kind: string } }) =>
        rows.find((r) => r.id === where.id && r.organizationId === where.organizationId && r.kind === where.kind) ?? null,
    },
  } as unknown as PrismaClient;
}

const row = (over: Partial<Row>): Row => ({ id: "c1", organizationId: "org-a", kind: "PAYMENT", provider: "sbi_upi", mode: "LIVE", status: "CONNECTED", updatedAt: new Date(), credentialsEnc: null, ...over });
const keys = (keyId: string, keySecret: string) => encryptSecret(JSON.stringify({ keyId, keySecret }));
/** The key id a Razorpay gateway would hand the guest's browser (public data). */
const keyIdOf = (g: unknown) => (g as RazorpayPaymentProvider).resumeCheckout!({ providerRef: "order_x", amount: 1, currency: "INR" }).keyId;

afterEach(() => vi.unstubAllEnvs());

/**
 * An explicitly approved production deployment (B2): a production server classified by the start-up environment rules
 * (declared production, production database on PRODUCTION_DATABASE_HOST) with live payments enabled.
 */
function approvedProduction() {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("RESTORA_DEPLOYMENT_ENVIRONMENT", "production");
  vi.stubEnv("RESTORA_DATABASE_ENVIRONMENT", "production");
  vi.stubEnv("DATABASE_URL", "postgresql://app:pw@ep-prod-db.example.invalid:5432/restora");
  vi.stubEnv("PRODUCTION_DATABASE_HOST", "ep-prod-db.example.invalid");
  vi.stubEnv("RESTORA_LIVE_PAYMENTS", "enabled");
}

describe("per-restaurant checkout routing", () => {
  it("in production, a restaurant uses ITS OWN connection and never another restaurant's", async () => {
    approvedProduction();
    const db = fakeDb([row({ id: "conn-a", organizationId: "org-a" })]);
    const a = await resolveCheckoutGateway("org-a", db);
    expect(a?.connectionId).toBe("conn-a");
    expect(a?.gateway.name).toBe("sbi_upi");
    expect(await resolveCheckoutGateway("org-b", db)).toBeNull();
  });

  it("in production, no connection means unavailable, even when the app-wide setting names a provider", async () => {
    approvedProduction();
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

  it("each restaurant's Razorpay checkout uses ITS OWN keys, never another restaurant's or the app-wide ones", async () => {
    approvedProduction();
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_live_APPWIDE999");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "app-wide-secret");
    const db = fakeDb([
      row({ id: "conn-a", organizationId: "org-a", provider: "razorpay", credentialsEnc: keys("rzp_live_RestaurantA1", "secret-a") }),
      row({ id: "conn-b", organizationId: "org-b", provider: "razorpay", credentialsEnc: keys("rzp_live_RestaurantB2", "secret-b") }),
    ]);
    expect(connectableCheckoutProvider("razorpay")).toBe(true);
    const a = await resolveCheckoutGateway("org-a", db);
    const b = await resolveCheckoutGateway("org-b", db);
    expect(a?.connectionId).toBe("conn-a");
    expect(keyIdOf(a?.gateway)).toBe("rzp_live_RestaurantA1");
    expect(keyIdOf(b?.gateway)).toBe("rzp_live_RestaurantB2");
  });

  it("a Razorpay connection without keys is unusable; it never borrows the app-wide keys", async () => {
    approvedProduction();
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_live_APPWIDE999");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "app-wide-secret");
    const g = await resolveCheckoutGateway("org-a", fakeDb([row({ provider: "razorpay", credentialsEnc: null })]));
    expect((g?.gateway as RazorpayPaymentProvider).configured).toBe(false);
    expect(await g!.gateway.healthCheck()).toBe(false);
  });

  it("an existing payment is confirmed / refunded through the connection that created it, within its restaurant only", async () => {
    approvedProduction();
    const db = fakeDb([
      row({ id: "conn-a", organizationId: "org-a", provider: "razorpay", credentialsEnc: keys("rzp_live_RestaurantA1", "secret-a") }),
      row({ id: "conn-b", organizationId: "org-b", provider: "razorpay", credentialsEnc: keys("rzp_live_RestaurantB2", "secret-b") }),
    ]);
    expect(keyIdOf(await gatewayForPayment({ provider: "razorpay", connectionId: "conn-a", organizationId: "org-a" }, db))).toBe("rzp_live_RestaurantA1");
    // A payment of restaurant A naming restaurant B's connection: refused, never resolved with B's keys.
    await expect(gatewayForPayment({ provider: "razorpay", connectionId: "conn-b", organizationId: "org-a" }, db)).rejects.toBeInstanceOf(ProviderUnavailableError);
    // A counter payment has no gateway.
    expect(await gatewayForPayment({ provider: null, connectionId: null, organizationId: "org-a" }, db)).toBeNull();
  });

  it("production uses only LIVE connections; a SANDBOX connection is ignored there", async () => {
    approvedProduction();
    expect(await resolveCheckoutGateway("org-a", fakeDb([row({ mode: "SANDBOX" })]))).toBeNull();
  });

  it("a test adapter connected in production is refused, not used as a fallback", async () => {
    approvedProduction();
    expect(await resolveCheckoutGateway("org-a", fakeDb([row({ provider: "mock", mode: "LIVE" })]))).toBeNull();
  });

  it("health cache keys differ per restaurant and per connection", () => {
    expect(healthCacheKey("org-a", "conn-a", "sbi_upi", "LIVE")).not.toBe(healthCacheKey("org-b", "conn-b", "sbi_upi", "LIVE"));
    expect(healthCacheKey("org-a", "conn-a", "sbi_upi", "LIVE")).not.toBe(healthCacheKey("org-a", "conn-a2", "sbi_upi", "LIVE"));
  });
});
