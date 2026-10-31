/**
 * BUG-05 (latent half): the payment and aggregator mock signers had the same
 * `?? "dev-webhook-secret"` default as the POS mock, so an empty
 * PAYMENT_WEBHOOK_SECRET / AGGREGATOR_WEBHOOK_SECRET (a `.env` copied from an
 * example) signed with "" while verification refused "" — every mock delivery
 * would be INVALID_SIGNATURE. Empty or blank now means unset for every mock
 * (devWebhookSecret in integrations/hmac.ts), so sign and verify agree.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { devWebhookSecret } from "@/integrations/hmac";
import { MockPaymentProvider, signPaymentPayload } from "@/integrations/payment";
import { MockAggregatorProvider, signAggregatorPayload } from "@/integrations/aggregator";

const RAW = JSON.stringify({ eventId: "e1", accountId: "a1", storeId: "s1" });

afterEach(() => vi.unstubAllEnvs());

const MOCKS = [
  ["payment", "PAYMENT_WEBHOOK_SECRET", signPaymentPayload, () => new MockPaymentProvider()],
  ["aggregator", "AGGREGATOR_WEBHOOK_SECRET", signAggregatorPayload, () => new MockAggregatorProvider()],
] as const;

describe.each(MOCKS)("%s mock webhook secret", (_name, envName, sign, make) => {
  it.each([["unset", undefined], ["empty", ""], ["blank", "  \t"]])("%s: sign and verify use the same development secret", (_l, value) => {
    vi.stubEnv(envName, value);
    const sig = sign(RAW);
    expect(sig).toBe(sign(RAW, "dev-webhook-secret"));
    expect(make().verifyWebhook(RAW, sig)).toBe(true);
  });

  it("a configured secret is the only one accepted", () => {
    vi.stubEnv(envName, "synthetic-secret-for-tests");
    expect(make().verifyWebhook(RAW, sign(RAW))).toBe(true);
    expect(make().verifyWebhook(RAW, sign(RAW, "dev-webhook-secret"))).toBe(false);
    expect(make().verifyWebhook(RAW, undefined)).toBe(false);
  });
});

describe("devWebhookSecret", () => {
  it("returns a configured value unchanged and the development secret otherwise", () => {
    vi.stubEnv("PAYMENT_WEBHOOK_SECRET", " padded ");
    expect(devWebhookSecret("PAYMENT_WEBHOOK_SECRET")).toBe(" padded ");
    vi.stubEnv("PAYMENT_WEBHOOK_SECRET", " ");
    expect(devWebhookSecret("PAYMENT_WEBHOOK_SECRET")).toBe("dev-webhook-secret");
  });
});
