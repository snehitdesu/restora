/**
 * BUG-06: hmacMatches refused only a falsy key, so a whitespace-only secret
 * (a blank PETPOOJA_WEBHOOK_SECRET, or a blank tenant secret) was used as the
 * HMAC key and anyone could compute a valid signature. A blank key is a
 * missing key: every real adapter must refuse every signature.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { createHmac } from "node:crypto";
import { hmacMatches } from "@/integrations/hmac";
import { PetpoojaPOSProvider } from "@/integrations/pos";

const RAW = JSON.stringify({ restID: "r1", order: { id: "o1" } });
const sig = (key: string) => createHmac("sha256", key).update(RAW).digest("hex");

afterEach(() => vi.unstubAllEnvs());

describe("hmacMatches with a blank key", () => {
  it.each([["empty", ""], ["spaces", "   "], ["tab", "\t"], ["newline", "\n"]])("%s key refuses a signature made with that key", (_l, key) => {
    expect(hmacMatches(RAW, sig(key), key)).toBe(false);
  });

  it("a real key still verifies, and only its own signature", () => {
    expect(hmacMatches(RAW, sig("synthetic-key"), "synthetic-key")).toBe(true);
    expect(hmacMatches(RAW, sig("other-key"), "synthetic-key")).toBe(false);
    expect(hmacMatches(RAW, undefined, "synthetic-key")).toBe(false);
  });

  it.each([["spaces", "   "], ["tab", "\t"]])("the real Petpooja adapter with a %s PETPOOJA_WEBHOOK_SECRET refuses a forgeable signature", (_l, value) => {
    vi.stubEnv("PETPOOJA_WEBHOOK_SECRET", value);
    expect(new PetpoojaPOSProvider().verifyWebhook(RAW, sig(value))).toBe(false);
  });

  it("a blank tenant secret is refused rather than used as the key", () => {
    vi.stubEnv("PETPOOJA_WEBHOOK_SECRET", "synthetic-env-secret");
    expect(new PetpoojaPOSProvider().verifyWebhook(RAW, sig("  "), "  ")).toBe(false);
  });
});
