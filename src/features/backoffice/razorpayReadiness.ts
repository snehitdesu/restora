/**
 * Go-live checklist for a restaurant's own Razorpay connection, shown in the integration form.
 * Pure: the form passes what it knows; nothing here calls Razorpay or stores anything.
 *
 * The automatic items mirror the server's rules (key id prefix per mode, account id format,
 * webhook secret, a passing health check). The manual items are things only a person can confirm
 * (Razorpay dashboard webhook, a real test payment, the payment-adviser sign-off); they stay open
 * until someone ticks them off outside the app.
 */

export type RazorpayReadinessInput = {
  mode: "SANDBOX" | "LIVE";
  /** Key id typed in the form right now (empty when not typed). */
  typedKeyId: string;
  /** Key secret typed in the form right now (empty when not typed). */
  typedKeySecret: string;
  /** The connection already has keys stored (write-only; the UI never shows them). */
  keysStored: boolean;
  /** Razorpay account id (acc_…) from the "Provider account / store id" field. */
  accountId: string;
  /** Webhook secret typed in the form right now. */
  typedWebhookSecret: string;
  /** The connection already has a webhook secret stored. */
  webhookSecretStored: boolean;
  /** Last successful health check, if any. */
  lastSuccessAt: string | null;
};

export type ReadinessItem = { id: string; label: string; done: boolean; manual: boolean; note: string };

export type RazorpayReadiness = { items: ReadinessItem[]; automaticReady: boolean };

const ACCOUNT_ID = /^acc_[A-Za-z0-9]{6,}$/;
const WEBHOOK_SECRET_MIN = 16;

export function razorpayReadiness(input: RazorpayReadinessInput): RazorpayReadiness {
  const expectedPrefix = input.mode === "LIVE" ? "rzp_live_" : "rzp_test_";
  const keyId = input.typedKeyId.trim();
  const keySecret = input.typedKeySecret.trim();
  const keyIdOk = keyId ? keyId.startsWith(expectedPrefix) : input.keysStored;
  const keyIdNote = keyId
    ? keyId.startsWith(expectedPrefix) ? `Starts with ${expectedPrefix}` : `Must start with ${expectedPrefix} for ${input.mode === "LIVE" ? "Live" : "Sandbox"} mode`
    : input.keysStored ? "Keys are stored (hidden)" : `Enter the key id (${expectedPrefix}…)`;
  const keysComplete = (keyId && keySecret) || input.keysStored;
  const accountOk = ACCOUNT_ID.test(input.accountId.trim());
  const webhookTyped = input.typedWebhookSecret.trim();
  const webhookOk = webhookTyped ? webhookTyped.length >= WEBHOOK_SECRET_MIN : input.webhookSecretStored;

  const items: ReadinessItem[] = [
    { id: "keyId", label: "Razorpay key id matches the mode", done: keyIdOk, manual: false, note: keyIdNote },
    { id: "keySecret", label: "Razorpay key secret entered", done: Boolean(keysComplete), manual: false, note: keysComplete ? "Both keys are set" : "Enter both the key id and the key secret" },
    { id: "accountId", label: "Razorpay account id (acc_…)", done: accountOk, manual: false, note: accountOk ? "Format looks right" : "Enter the account id from the Razorpay dashboard, starting with acc_" },
    { id: "webhookSecret", label: "Webhook secret set in RESTORA", done: Boolean(webhookOk), manual: false, note: webhookTyped ? (webhookOk ? "Long enough" : `At least ${WEBHOOK_SECRET_MIN} characters`) : input.webhookSecretStored ? "A secret is stored (hidden)" : "Enter the same secret you set on the Razorpay webhook" },
    { id: "healthCheck", label: "Health check passed", done: input.lastSuccessAt !== null, manual: false, note: input.lastSuccessAt !== null ? "Keys were accepted by Razorpay" : "Save first; the check runs after saving" },
    { id: "webhookUrl", label: "Webhook URL added in the Razorpay dashboard", done: false, manual: true, note: "Use your RESTORA address followed by /api/webhooks/payment/razorpay, with the same secret" },
    { id: "testPayment", label: "One test payment completed end to end", done: false, manual: true, note: "Pay from a phone, confirm the order, then refund it (Sandbox first)" },
    { id: "settlement", label: "Settlement model confirmed by a payment-regulation adviser", done: false, manual: true, note: "Required before any LIVE payment. Not recorded in this app." },
  ];

  const automaticReady = items.filter((i) => !i.manual).every((i) => i.done);
  return { items, automaticReady };
}
