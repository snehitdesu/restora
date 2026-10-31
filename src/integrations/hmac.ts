import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Constant-time check of a hex HMAC-SHA256 signature over the raw body. Missing secret/signature → false.
 * A blank secret is a missing one (as in config/env.ts): whitespace would otherwise be a key anyone can sign with.
 */
/**
 * The webhook secret a MOCK provider (development / tests only) signs and verifies with: the variable when it is
 * set, else the fixed development secret. Empty or blank counts as unset (as in config/env.ts), so a `.env` copied
 * from an example with `NAME=` never makes a mock sign with "" and then refuse its own signature. Real adapters do
 * not use this: they read their secret directly and fail closed without one.
 */
export function devWebhookSecret(name: "PETPOOJA_WEBHOOK_SECRET" | "PAYMENT_WEBHOOK_SECRET" | "AGGREGATOR_WEBHOOK_SECRET"): string {
  const v = process.env[name];
  return v !== undefined && v.trim() !== "" ? v : "dev-webhook-secret";
}

export function hmacMatches(rawBody: string, signature: string | undefined, secret: string | undefined): boolean {
  if (!secret || secret.trim() === "" || !signature) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(rawBody).digest("hex"));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** Read a string id from a parsed payload path, or undefined. */
export function stringAt(payload: unknown, ...path: string[]): string | undefined {
  let v: unknown = payload;
  for (const k of path) v = v && typeof v === "object" ? (v as Record<string, unknown>)[k] : undefined;
  return typeof v === "string" && v.length > 0 ? v : typeof v === "number" ? String(v) : undefined;
}
