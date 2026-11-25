/**
 * Payment security gates (docs/per-restaurant-payments.md, audit 2026-11-26):
 *   B1 — "Test connection" uses the restaurant's OWN Razorpay keys, never the app-wide ones;
 *   B2 — live (real-money) payments only on an explicitly approved production deployment, judged by the start-up
 *        server / database environment rules (database-environment.mjs), fail closed;
 *   B4 — real-money payment webhooks accept only the restaurant's own webhook secret, no app-wide fallback.
 * Fake database and fake fetch: the rules are tested without the payment stack or the network.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createHmac } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { livePaymentsStatus, sandboxPaymentsAllowed, allowedPaymentModes } from "@/server/config/livePayments";
import { resolveCheckoutGateway, gatewayForPayment, testPaymentConnection } from "@/server/services/paymentRouting";
import { upsertIntegration } from "@/server/services/integrations";
import { systemContext } from "@/server/auth/context";
import { ProviderUnavailableError } from "@/integrations/policy";
import { ValidationError } from "@/server/db/scope";
import { authenticateWebhook, requiresTenantSecret } from "@/server/services/webhookTenant";
import { encryptSecret } from "@/server/integrations/secrets";
import { RazorpayPaymentProvider } from "@/integrations/payment";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const PROD_HOST = "ep-prod-db.example.invalid";
/** An approved production server with no hosting-platform variable (Antideploy): every condition holds. */
const APPROVED: NodeJS.ProcessEnv = {
  NODE_ENV: "production", RESTORA_DEPLOYMENT_ENVIRONMENT: "production", RESTORA_DATABASE_ENVIRONMENT: "production",
  DATABASE_URL: `postgresql://app:pw@${PROD_HOST}:5432/restora`, PRODUCTION_DATABASE_HOST: PROD_HOST, RESTORA_LIVE_PAYMENTS: "enabled",
};
/** A correctly declared staging server on its own database. */
const STAGING: NodeJS.ProcessEnv = {
  NODE_ENV: "production", RESTORA_DEPLOYMENT_ENVIRONMENT: "staging", RESTORA_DATABASE_ENVIRONMENT: "staging",
  DATABASE_URL: "postgresql://app:pw@ep-staging-db.example.invalid:5432/restora", PRODUCTION_DATABASE_HOST: PROD_HOST,
};
function stubEnv(env: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(env)) if (v !== undefined) vi.stubEnv(k, v);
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

describe("B2 — live payments only on an explicitly approved production deployment", () => {
  it("is allowed only when every condition holds (no platform variable, or Railway production)", () => {
    expect(livePaymentsStatus(APPROVED)).toEqual({ allowed: true, reason: "approved production deployment" });
    const railway: NodeJS.ProcessEnv = { NODE_ENV: "production", RAILWAY_ENVIRONMENT_NAME: "production", RESTORA_DATABASE_ENVIRONMENT: "production", DATABASE_URL: `postgresql://app:pw@${PROD_HOST}:5432/restora`, RESTORA_LIVE_PAYMENTS: "enabled" };
    expect(livePaymentsStatus(railway).allowed).toBe(true);
  });

  it("is refused by default and on every misconfiguration (fail closed)", () => {
    const cases: Array<[string, NodeJS.ProcessEnv, RegExp]> = [
      ["development build", { ...APPROVED, NODE_ENV: "development" }, /not a production build/],
      ["test build", { ...APPROVED, NODE_ENV: "test" }, /not a production build/],
      ["desktop app", { ...APPROVED, AHAROS_DESKTOP: "1" }, /desktop/],
      ["deployment environment not declared (identity unknown)", { ...APPROVED, RESTORA_DEPLOYMENT_ENVIRONMENT: undefined }, /ambiguous/],
      ["deployment environment not a known tier", { ...APPROVED, RESTORA_DEPLOYMENT_ENVIRONMENT: "prod" }, /ambiguous/],
      ["declared staging, flag on", { ...STAGING, RESTORA_LIVE_PAYMENTS: "enabled" }, /classified as declared staging/],
      ["production's settings copied to another app on its own database", { ...APPROVED, DATABASE_URL: "postgresql://app:pw@ep-other-app.example.invalid:5432/restora" }, /database environment check failed/],
      ["PRODUCTION_DATABASE_HOST missing (no platform variable)", { ...APPROVED, PRODUCTION_DATABASE_HOST: undefined }, /database environment check failed/],
      ["database declared staging", { ...APPROVED, RESTORA_DATABASE_ENVIRONMENT: "staging" }, /database environment check failed/],
      ["Railway staging with production declared (copied settings)", { ...APPROVED, RAILWAY_ENVIRONMENT_NAME: "staging" }, /ambiguous/],
      ["Railway staging", { ...APPROVED, RESTORA_DEPLOYMENT_ENVIRONMENT: undefined, RAILWAY_ENVIRONMENT_NAME: "staging", RESTORA_DATABASE_ENVIRONMENT: "staging" }, /classified as Railway staging/],
      ["Vercel preview", { ...APPROVED, RESTORA_DEPLOYMENT_ENVIRONMENT: undefined, VERCEL: "1", VERCEL_ENV: "preview", RESTORA_DATABASE_ENVIRONMENT: "staging" }, /classified as Vercel preview/],
      ["not a PostgreSQL production server and no platform", { NODE_ENV: "production", DATABASE_URL: "file:./prod.db", RESTORA_LIVE_PAYMENTS: "enabled" }, /not classified/],
      ["live payments flag absent (default)", { ...APPROVED, RESTORA_LIVE_PAYMENTS: undefined }, /not enabled/],
      ["live payments flag not exactly 'enabled'", { ...APPROVED, RESTORA_LIVE_PAYMENTS: "true" }, /not enabled/],
    ];
    for (const [name, env, reason] of cases) {
      const s = livePaymentsStatus(env);
      expect(s.allowed, name).toBe(false);
      expect(s.reason, name).toMatch(reason);
      expect(s.reason, name).not.toContain("pw@"); // reasons never carry a variable's value
    }
  });

  it("test-mode payments run only where no real guest pays", () => {
    expect(sandboxPaymentsAllowed({ NODE_ENV: "test" })).toBe(true);
    expect(sandboxPaymentsAllowed(STAGING)).toBe(true);
    expect(sandboxPaymentsAllowed({ ...STAGING, DATABASE_URL: `postgresql://app:pw@${PROD_HOST}:5432/restora` })).toBe(false); // staging on the production database
    expect(sandboxPaymentsAllowed(APPROVED)).toBe(false);
    expect(sandboxPaymentsAllowed({ ...APPROVED, RESTORA_DEPLOYMENT_ENVIRONMENT: undefined })).toBe(false); // identity unknown
    expect(sandboxPaymentsAllowed({ ...STAGING, AHAROS_DESKTOP: "1" })).toBe(false);
    expect(allowedPaymentModes(APPROVED)).toEqual(["LIVE"]);
    expect(allowedPaymentModes({ ...APPROVED, RESTORA_LIVE_PAYMENTS: undefined })).toEqual([]);
    expect(allowedPaymentModes({ ...APPROVED, RESTORA_DEPLOYMENT_ENVIRONMENT: undefined })).toEqual([]);
    expect(allowedPaymentModes({ ...STAGING, RESTORA_LIVE_PAYMENTS: "enabled" })).toEqual(["SANDBOX"]);
  });

  it("staging never uses a LIVE connection; its SANDBOX connection still works", async () => {
    stubEnv({ ...STAGING, RESTORA_LIVE_PAYMENTS: "enabled" });
    expect(await resolveCheckoutGateway("org-a", fakeDb([conn({ mode: "LIVE", credentialsEnc: keys("rzp_live_RestA1", "secret-a") })]))).toBeNull();
    const sandbox = fakeDb([conn({ mode: "SANDBOX", credentialsEnc: keys("rzp_test_RestA1", "secret-a") })]);
    expect((await resolveCheckoutGateway("org-a", sandbox))?.gateway.mode).toBe("SANDBOX");
  });

  it("production without approval offers no online payment at all, LIVE or SANDBOX", async () => {
    stubEnv({ ...APPROVED, RESTORA_LIVE_PAYMENTS: "" });
    expect(await resolveCheckoutGateway("org-a", fakeDb([conn({ mode: "LIVE", credentialsEnc: keys("rzp_live_RestA1", "s") })]))).toBeNull();
    expect(await resolveCheckoutGateway("org-a", fakeDb([conn({ mode: "SANDBOX", credentialsEnc: keys("rzp_test_RestA1", "s") })]))).toBeNull();
  });

  it("the approved production deployment uses the LIVE connection", async () => {
    stubEnv(APPROVED);
    const g = await resolveCheckoutGateway("org-a", fakeDb([conn({ mode: "LIVE", credentialsEnc: keys("rzp_live_RestA1", "s") })]));
    expect(g?.gateway.mode).toBe("LIVE");
  });

  it("a development build never uses app-wide LIVE keys as its test fallback", async () => {
    stubEnv({ NODE_ENV: "development", PAYMENT_PROVIDER: "razorpay", RAZORPAY_KEY_ID: "rzp_live_AppWide9", RAZORPAY_KEY_SECRET: "app-wide" });
    expect(await resolveCheckoutGateway("org-new", fakeDb([]))).toBeNull();
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_AppWide9");
    expect((await resolveCheckoutGateway("org-new", fakeDb([])))?.gateway.mode).toBe("SANDBOX");
  });

  it("an existing LIVE payment is not verified or refunded outside approved production", async () => {
    const db = fakeDb([conn({ mode: "LIVE", credentialsEnc: keys("rzp_live_RestA1", "s") })]);
    const payment = { provider: "razorpay", connectionId: "conn-a", organizationId: "org-a" };
    stubEnv(STAGING);
    await expect(gatewayForPayment(payment, db)).rejects.toBeInstanceOf(ProviderUnavailableError);
    vi.unstubAllEnvs();
    stubEnv(APPROVED);
    expect((await gatewayForPayment(payment, db))?.mode).toBe("LIVE");
  });

  it("a LIVE payment connection cannot be saved outside approved production", async () => {
    stubEnv(STAGING);
    const owner = systemContext("org-gate-test");
    await expect(upsertIntegration(owner, { kind: "PAYMENT", provider: "razorpay", externalRef: "acc_gate", mode: "LIVE", webhookSecret: "w".repeat(20), credentials: { keyId: "rzp_live_GateTest1", keySecret: "secret-gate" } }))
      .rejects.toThrow(ValidationError);
    await expect(upsertIntegration(owner, { kind: "PAYMENT", provider: "sbi_upi", externalRef: "sbi_gate", mode: "LIVE" })).rejects.toThrow(/Live payment connections are not allowed/);
  });
});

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

  it("LIVE keys are not tested outside approved production; on approved production they are, with its own keys", async () => {
    const calls = fakeRazorpay();
    const live = conn({ mode: "LIVE", credentialsEnc: keys("rzp_live_RestA1", "live-secret") });
    stubEnv(STAGING);
    expect(await testPaymentConnection(live)).toMatchObject({ ok: false, error: /not allowed on this deployment/ });
    expect(calls).toHaveLength(0);
    vi.unstubAllEnvs();
    stubEnv(APPROVED);
    expect(await testPaymentConnection(live)).toEqual({ ok: true });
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
