import { describe, expect, it } from "vitest";
import { razorpayReadiness, type RazorpayReadinessInput } from "@/features/backoffice/razorpayReadiness";

const base: RazorpayReadinessInput = {
  mode: "SANDBOX",
  typedKeyId: "",
  typedKeySecret: "",
  keysStored: false,
  accountId: "",
  typedWebhookSecret: "",
  webhookSecretStored: false,
  lastSuccessAt: null,
};

const item = (input: RazorpayReadinessInput, id: string) => razorpayReadiness(input).items.find((i) => i.id === id)!;

describe("razorpayReadiness", () => {
  it("starts with every automatic item open", () => {
    const r = razorpayReadiness(base);
    expect(r.automaticReady).toBe(false);
    expect(r.items.filter((i) => !i.manual).every((i) => !i.done)).toBe(true);
  });

  it("accepts a complete Sandbox setup and still leaves the manual items open", () => {
    const r = razorpayReadiness({
      ...base,
      typedKeyId: "rzp_test_abc123",
      typedKeySecret: "secret",
      accountId: "acc_ABCDEF12",
      typedWebhookSecret: "0123456789abcdef",
      lastSuccessAt: "2026-11-27T10:00:00.000Z",
    });
    expect(r.automaticReady).toBe(true);
    expect(r.items.filter((i) => i.manual).every((i) => !i.done)).toBe(true);
  });

  it("refuses a live key id in Sandbox mode and a test key id in Live mode", () => {
    expect(item({ ...base, typedKeyId: "rzp_live_abc" }, "keyId").done).toBe(false);
    expect(item({ ...base, mode: "LIVE", typedKeyId: "rzp_test_abc" }, "keyId").done).toBe(false);
    expect(item({ ...base, mode: "LIVE", typedKeyId: "rzp_live_abc" }, "keyId").done).toBe(true);
  });

  it("needs both key id and key secret unless keys are already stored", () => {
    expect(item({ ...base, typedKeyId: "rzp_test_abc" }, "keySecret").done).toBe(false);
    expect(item({ ...base, keysStored: true }, "keySecret").done).toBe(true);
    expect(item({ ...base, keysStored: true }, "keyId").done).toBe(true);
  });

  it("checks the account id format", () => {
    expect(item({ ...base, accountId: "acc_ABCDEF12" }, "accountId").done).toBe(true);
    expect(item({ ...base, accountId: "ABCDEF12" }, "accountId").done).toBe(false);
    expect(item({ ...base, accountId: "acc_x" }, "accountId").done).toBe(false);
  });

  it("requires a webhook secret of at least 16 characters, or a stored one", () => {
    expect(item({ ...base, typedWebhookSecret: "short" }, "webhookSecret").done).toBe(false);
    expect(item({ ...base, typedWebhookSecret: "0123456789abcdef" }, "webhookSecret").done).toBe(true);
    expect(item({ ...base, webhookSecretStored: true }, "webhookSecret").done).toBe(true);
  });

  it("never marks a manual item done from the form", () => {
    const r = razorpayReadiness({ ...base, typedKeyId: "rzp_test_a", typedKeySecret: "s", accountId: "acc_ABCDEF12", typedWebhookSecret: "0123456789abcdef", lastSuccessAt: "x" });
    for (const id of ["webhookUrl", "testPayment", "settlement"]) expect(r.items.find((i) => i.id === id)!.done).toBe(false);
  });
});
