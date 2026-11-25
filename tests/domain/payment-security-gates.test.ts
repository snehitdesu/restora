/**
 * Payment security gates (docs/per-restaurant-payments.md, audit 2026-11-26):
 *   B1 — "Test connection" uses the restaurant's OWN Razorpay keys, never the app-wide ones;
 *   B4 — real-money payment webhooks accept only the restaurant's own webhook secret, no app-wide fallback.
 * (B2, live-payment deployment authorization, is rebuilt on the live release line's deployment identity.)
 * Fake database and fake fetch: the rules are tested without the payment stack or the network.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { testPaymentConnection } from "@/server/services/paymentRouting";
import { authenticateWebhook, requiresTenantSecret } from "@/server/services/webhookTenant";
import { encryptSecret } from "@/server/integrations/secrets";
import { RazorpayPaymentProvider } from "@/integrations/payment";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function stubEnv(env: Record<string, string>) {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}
const keys = (keyId: string, keySecret: string) => encryptSecret(JSON.stringify({ keyId, keySecret }));

type Row = { id: string; organizationId: string; kind: string; provider: string; mode: string; status: string; updatedAt: Date; credentialsEnc: string | null; webhookSecretEnc?: string | null; externalRef?: string; outletId?: string | null };
function fakeDb(rows: Row[]): PrismaClient {
  return {
    integrationConnection: {
      findMany: async ({ where }: { where: { organizationId: string; kind: string; status: string; mode: { in: string[] } } }) =>
        rows.filter((r) => r.organizationId === where.organizationId && r.kind === where.kind && r.status === where.status && where.mode.in.includes(r.mode)),
      findFirst: async ({ where }: { where: { id: string; organizationId: string; kind: string } }) =>
        rows.find((r) => r.id === where.id && r.organizationId === where.organizationId && r.kind === where.kind) ?? null,
      findUnique: async ({ where }: { where: { kind_provider_externalRef: { kind: string; provider: string; externalRef: string } } }) => {
        const k = where.kind_provider_externalRef;
        return rows.find((r) => r.kind === k.kind && r.provider === k.provider && r.externalRef === k.externalRef) ?? null;
      },
    },
  } as unknown as PrismaClient;
}
const conn = (over: Partial<Row>): Row => ({ id: "conn-a", organizationId: "org-a", kind: "PAYMENT", provider: "razorpay", mode: "LIVE", status: "CONNECTED", updatedAt: new Date(), credentialsEnc: null, ...over });

describe("B1 — Test connection uses the restaurant's own Razorpay keys", () => {
  type Call = { url: string; auth?: string };
  function fakeRazorpay(status = 200) {
    const calls: Call[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, auth: (init.headers as Record<string, string> | undefined)?.Authorization });
      return new Response(JSON.stringify(status === 200 ? { items: [], count: 0 } : { error: { description: "The api key provided is invalid" } }), { status });
    });
    return calls;
  }
  const basic = (id: string, secret: string) => `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;

  it("tests with the restaurant's own key id and secret, never the app-wide RAZORPAY_* keys", async () => {
    stubEnv({ RAZORPAY_KEY_ID: "rzp_test_APPWIDE1", RAZORPAY_KEY_SECRET: "app-wide-secret" });
    const calls = fakeRazorpay();
    const r = await testPaymentConnection(conn({ mode: "SANDBOX", credentialsEnc: keys("rzp_test_RestA1", "restaurant-a-secret") }));
    expect(r).toEqual({ ok: true });
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.url.startsWith("https://api.razorpay.com/v1/")).toBe(true);
      expect(c.auth).toBe(basic("rzp_test_RestA1", "restaurant-a-secret"));
    }
  });

  it("keys Razorpay rejects are reported as failed", async () => {
    fakeRazorpay(401);
    expect(await testPaymentConnection(conn({ mode: "SANDBOX", credentialsEnc: keys("rzp_test_RestA1", "wrong-secret") }))).toMatchObject({ ok: false, error: /did not accept/ });
  });

  it("no stored keys: fails without contacting Razorpay, even when app-wide keys exist", async () => {
    stubEnv({ RAZORPAY_KEY_ID: "rzp_test_APPWIDE1", RAZORPAY_KEY_SECRET: "app-wide-secret" });
    const calls = fakeRazorpay();
    expect(await testPaymentConnection(conn({ mode: "SANDBOX", credentialsEnc: null }))).toMatchObject({ ok: false, error: /No Razorpay key id and key secret/ });
    expect(calls).toHaveLength(0);
  });

  it("a key that does not match the connection's mode fails without contacting Razorpay", async () => {
    const calls = fakeRazorpay();
    expect(await testPaymentConnection(conn({ mode: "LIVE", credentialsEnc: keys("rzp_test_RestA1", "s") }))).toMatchObject({ ok: false, error: /does not match/ });
    expect(calls).toHaveLength(0);
  });

  it("a LIVE connection is tested with its own live keys", async () => {
    const calls = fakeRazorpay();
    expect(await testPaymentConnection(conn({ mode: "LIVE", credentialsEnc: keys("rzp_live_RestA1", "live-secret") }))).toEqual({ ok: true });
    expect(calls.at(-1)?.auth).toBe(basic("rzp_live_RestA1", "live-secret"));
  });
});

describe("B4 — real-money payment webhooks need the restaurant's own secret", () => {
  const OWN = "restaurant-a-webhook-secret-01";
  const APP_WIDE = "app-wide-webhook-secret-0001";
  const sign = (raw: string, secret: string) => createHmac("sha256", secret).update(raw).digest("hex");
  const body = (account: string) => JSON.stringify({ account_id: account, event: "payment.captured", payload: {} });
  const verifier = () => new RazorpayPaymentProvider({ webhookSecret: APP_WIDE });

  it("applies to real-money payment providers, not to the test adapters or other kinds", () => {
    expect(requiresTenantSecret("PAYMENT", "razorpay")).toBe(true);
    expect(requiresTenantSecret("PAYMENT", "sbi_upi")).toBe(true);
    expect(requiresTenantSecret("PAYMENT", "mock")).toBe(false);
    expect(requiresTenantSecret("PAYMENT", "upi_emulator")).toBe(false);
    expect(requiresTenantSecret("POS", "petpooja")).toBe(false);
  });

  it("a connection with no secret of its own is refused, even with a valid app-wide signature", async () => {
    stubEnv({ RAZORPAY_WEBHOOK_SECRET: APP_WIDE });
    const db = fakeDb([conn({ externalRef: "acc_A", webhookSecretEnc: null })]);
    const raw = body("acc_A");
    expect(await authenticateWebhook(db, "PAYMENT", verifier(), raw, sign(raw, APP_WIDE))).toEqual({ ok: false, reason: "INVALID_SIGNATURE", signatureValid: false });
  });

  it("an unknown account is refused without trying the app-wide secret", async () => {
    const raw = body("acc_UNKNOWN");
    expect(await authenticateWebhook(fakeDb([]), "PAYMENT", verifier(), raw, sign(raw, APP_WIDE))).toEqual({ ok: false, reason: "INVALID_SIGNATURE", signatureValid: false });
  });

  it("with its own secret: the app-wide secret and a wrong signature are refused; its own secret is accepted for that restaurant only", async () => {
    const db = fakeDb([
      conn({ externalRef: "acc_A", organizationId: "org-a", webhookSecretEnc: encryptSecret(OWN) }),
      conn({ id: "conn-b", externalRef: "acc_B", organizationId: "org-b", webhookSecretEnc: encryptSecret("restaurant-b-webhook-secret-02") }),
    ]);
    const raw = body("acc_A");
    expect(await authenticateWebhook(db, "PAYMENT", verifier(), raw, sign(raw, APP_WIDE))).toMatchObject({ ok: false, reason: "INVALID_SIGNATURE" });
    expect(await authenticateWebhook(db, "PAYMENT", verifier(), raw, "0".repeat(64))).toMatchObject({ ok: false, reason: "INVALID_SIGNATURE" });
    expect(await authenticateWebhook(db, "PAYMENT", verifier(), raw, sign(raw, "restaurant-b-webhook-secret-02"))).toMatchObject({ ok: false, reason: "INVALID_SIGNATURE" });
    const ok = await authenticateWebhook(db, "PAYMENT", verifier(), raw, sign(raw, OWN));
    expect(ok).toMatchObject({ ok: true, tenant: { connectionId: "conn-a", organizationId: "org-a", externalRef: "acc_A" } });
  });
});
