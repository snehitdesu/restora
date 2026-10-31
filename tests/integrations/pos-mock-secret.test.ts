/**
 * Mock POS webhook secret selection. A `.env` copied from `.env.example`
 * carries `PETPOOJA_WEBHOOK_SECRET=` (empty), and Prisma loads that file into
 * process.env. The mock then signed with an empty key but refused to verify
 * with it, so every mock POS delivery was INVALID_SIGNATURE (E-23). Empty means
 * unset, as in src/server/config/env.ts; the real Petpooja adapter stays
 * fail-closed without a secret.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { MockPOSProvider, PetpoojaPOSProvider } from "@/integrations/pos";

const RAW = JSON.stringify({ eventId: "e1", externalRef: "r1", storeId: "s1", items: [] });

afterEach(() => vi.unstubAllEnvs());

describe("mock POS webhook secret", () => {
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["blank", "   "],
  ])("%s PETPOOJA_WEBHOOK_SECRET: sign and verify use the same development secret", (_label, value) => {
    vi.stubEnv("PETPOOJA_WEBHOOK_SECRET", value);
    const sig = MockPOSProvider.sign(RAW);
    expect(sig).toBe(MockPOSProvider.sign(RAW, "dev-webhook-secret"));
    expect(new MockPOSProvider().verifyWebhook(RAW, sig)).toBe(true);
  });

  it("a configured secret is the only one accepted", () => {
    vi.stubEnv("PETPOOJA_WEBHOOK_SECRET", "synthetic-pos-secret-for-tests");
    const mock = new MockPOSProvider();
    expect(mock.verifyWebhook(RAW, MockPOSProvider.sign(RAW))).toBe(true);
    expect(mock.verifyWebhook(RAW, MockPOSProvider.sign(RAW, "dev-webhook-secret"))).toBe(false);
    expect(mock.verifyWebhook(RAW, MockPOSProvider.sign(RAW, ""))).toBe(false);
    expect(mock.verifyWebhook(RAW, undefined)).toBe(false);
  });

  it("a tenant secret overrides the environment", () => {
    vi.stubEnv("PETPOOJA_WEBHOOK_SECRET", "");
    const mock = new MockPOSProvider();
    expect(mock.verifyWebhook(RAW, MockPOSProvider.sign(RAW, "tenant-secret"), "tenant-secret")).toBe(true);
    expect(mock.verifyWebhook(RAW, MockPOSProvider.sign(RAW), "tenant-secret")).toBe(false);
  });

  it("the real Petpooja adapter with an empty secret still refuses every signature", () => {
    vi.stubEnv("PETPOOJA_WEBHOOK_SECRET", "");
    const real = new PetpoojaPOSProvider();
    expect(real.verifyWebhook(RAW, MockPOSProvider.sign(RAW, ""))).toBe(false);
    expect(real.verifyWebhook(RAW, MockPOSProvider.sign(RAW, "dev-webhook-secret"))).toBe(false);
  });
});
