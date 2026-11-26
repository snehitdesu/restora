/**
 * Per-restaurant payment routing (docs/per-restaurant-payments.md).
 *
 *  - A guest's payment is taken by the ORDER'S restaurant's own payment connection (IntegrationConnection, kind
 *    PAYMENT, status CONNECTED), built with THAT restaurant's own credentials. One restaurant's money never goes
 *    through another restaurant's connection or keys.
 *  - In production there is no fallback: a restaurant without a usable connection shows online payment as
 *    unavailable. The app-wide PAYMENT_PROVIDER is used only on NON-production deployments with no connection.
 *  - A payment records the connection that created it (Payment.connectionId); confirming, refunding and
 *    reconciling it uses that same connection (gatewayForPayment).
 *  - Health is cached per restaurant and connection, so one restaurant's failure does not change another's.
 *  - "Test connection" tests the restaurant's OWN keys (testPaymentConnection), never the app-wide ones (B1).
 *  - LIVE (real-money) gateways only on an explicitly approved production deployment (B2, config/livePayments.ts,
 *    built on the start-up server / database environment rules): a LIVE connection or LIVE keys anywhere else are
 *    never used for checkout, verification, refunds or connection tests.
 */
import type { PrismaClient } from "@prisma/client";
import { prisma as defaultDb } from "@/server/db/client";
import { decryptSecret } from "@/server/integrations/secrets";
import { ProviderUnavailableError } from "@/integrations/policy";
import type { Client } from "@/server/services/_workflow";
import { allowedPaymentModes, livePaymentsStatus } from "@/server/config/livePayments";
import {
  CHECKOUT_PROVIDERS, GATEWAY_PROVIDERS, LEGACY_PROVIDERS, RazorpayPaymentProvider, getCheckoutProvider, getPaymentProvider,
  razorpayCredentialsSchema, type IntegrationMode, type PaymentProvider,
} from "@/integrations/payment";

export type CheckoutGateway = { gateway: PaymentProvider; connectionId: string | null };
type ConnectionForGateway = { id: string; provider: string; credentialsEnc: string | null };

const isProduction = () => process.env.NODE_ENV === "production";

/** A provider a restaurant may connect for NEW guest checkouts. */
export function connectableCheckoutProvider(name: string): boolean {
  return CHECKOUT_PROVIDERS.has(name) && !LEGACY_PROVIDERS.has(name);
}

/**
 * The restaurant's own checkout connection in a mode this deployment allows (allowedPaymentModes: LIVE only on an
 * approved production deployment, SANDBOX only where no real guest pays). Newest first; null when none qualifies.
 */
export async function checkoutConnectionFor(db: PrismaClient, organizationId: string) {
  const modes = allowedPaymentModes();
  if (!modes.length) return null;
  const rows = await db.integrationConnection.findMany({
    where: { organizationId, kind: "PAYMENT", status: "CONNECTED", mode: { in: modes } },
    orderBy: { updatedAt: "desc" },
    take: 5,
  });
  return rows.find((r) => connectableCheckoutProvider(r.provider.toLowerCase())) ?? null;
}

function connectionCredentials(c: { credentialsEnc: string | null }): Record<string, string> {
  if (!c.credentialsEnc) return {};
  const v = JSON.parse(decryptSecret(c.credentialsEnc)) as unknown;
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {};
}

/**
 * The adapter for ONE restaurant's connection, with that restaurant's credentials only. Throws when the
 * connection cannot be used (unreadable credentials, a test adapter in production): callers treat that as
 * "unavailable", never as a reason to use another account.
 */
export function paymentProviderForConnection(conn: ConnectionForGateway): PaymentProvider {
  const name = conn.provider.toLowerCase();
  if (name === "razorpay") {
    const creds = connectionCredentials(conn);
    return new RazorpayPaymentProvider({ keyId: creds.keyId, keySecret: creds.keySecret, useEnvironment: false });
  }
  return getPaymentProvider(name);
}

/**
 * The gateway that takes THIS restaurant's guest payments, or null when online payment is not available.
 * Never falls back to another restaurant's connection, and never to the app-wide provider in production.
 */
export async function resolveCheckoutGateway(organizationId: string, db: PrismaClient = defaultDb): Promise<CheckoutGateway | null> {
  const conn = await checkoutConnectionFor(db, organizationId);
  if (conn) {
    try {
      const gateway = paymentProviderForConnection(conn);
      return liveGatewayAllowed(gateway) ? { gateway, connectionId: conn.id } : null;
    } catch {
      return null; // unusable connection: unavailable, not a fallback
    }
  }
  if (isProduction()) return null;
  try {
    const gateway = getCheckoutProvider();
    // The app-wide (development / test) gateway with LIVE keys would move real money: refused.
    return liveGatewayAllowed(gateway) ? { gateway, connectionId: null } : null;
  } catch {
    return null;
  }
}

/** A gateway in LIVE mode (real money) is usable only on an approved production deployment. */
function liveGatewayAllowed(gateway: PaymentProvider): boolean {
  return gateway.mode !== "LIVE" || livePaymentsStatus().allowed;
}

/** Verifying or refunding a LIVE payment moves or reveals real money: only on an approved production deployment. */
function assertLiveAllowed(gateway: PaymentProvider): PaymentProvider {
  const live = livePaymentsStatus();
  if (gateway.mode === "LIVE" && !live.allowed) throw new ProviderUnavailableError(`Live payments are not allowed on this deployment: ${live.reason}`);
  return gateway;
}

/**
 * The gateway for an EXISTING payment: the connection that created it (any status, so a disconnected restaurant
 * can still confirm and refund what it already took), or, for a payment made before connections were recorded,
 * the app-wide adapter for its provider. Null for a counter payment.
 */
export async function gatewayForPayment(
  payment: { provider: string | null; connectionId?: string | null; organizationId: string },
  db: Client = defaultDb,
): Promise<PaymentProvider | null> {
  if (!payment.provider || !GATEWAY_PROVIDERS.has(payment.provider)) return null;
  if (payment.connectionId) {
    const conn = await db.integrationConnection.findFirst({ where: { id: payment.connectionId, organizationId: payment.organizationId, kind: "PAYMENT" } });
    if (!conn) throw new ProviderUnavailableError("The payment connection that took this payment no longer exists");
    return assertLiveAllowed(paymentProviderForConnection(conn));
  }
  return assertLiveAllowed(getPaymentProvider(payment.provider));
}

/**
 * "Test connection" for a restaurant's payment connection (B1): reaches the provider with THAT restaurant's own
 * credentials only — never the app-wide RAZORPAY_* keys — and, for Razorpay, checks that the stored key matches the
 * connection's declared mode.
 *
 * LIMITATION: a successful test proves only that Razorpay accepted the keys. It does NOT prove that the account id
 * entered on the connection (acc_…, used to bind webhooks) belongs to those keys: no documented key-authenticated
 * Razorpay endpoint returns the account id. A signed webhook proves only that the account id and the webhook secret
 * belong together, not that the keys do. If they were mixed up, guests would pay into the account whose keys were
 * entered and that account's webhooks would be refused. Proof needs one test-mode payment end to end: its
 * payment.captured webhook must arrive with the expected account id and settle that same order.
 */
export async function testPaymentConnection(conn: ConnectionForGateway & { mode: string }): Promise<{ ok: boolean; error?: string }> {
  if (conn.provider.toLowerCase() === "razorpay") {
    let keys;
    try {
      keys = razorpayCredentialsSchema.safeParse(connectionCredentials(conn));
    } catch {
      return { ok: false, error: "The stored Razorpay keys cannot be read" };
    }
    if (!keys.success) return { ok: false, error: "No Razorpay key id and key secret are stored for this restaurant" };
    const liveKey = keys.data.keyId.startsWith("rzp_live_");
    if (liveKey !== (conn.mode === "LIVE")) return { ok: false, error: "The stored key does not match the connection's mode" };
    const live = livePaymentsStatus();
    if (liveKey && !live.allowed) return { ok: false, error: `Live keys are not allowed on this deployment: ${live.reason}` };
    const gateway = new RazorpayPaymentProvider({ keyId: keys.data.keyId, keySecret: keys.data.keySecret, useEnvironment: false });
    return (await gateway.healthCheck()) ? { ok: true } : { ok: false, error: "Razorpay did not accept this restaurant's keys" };
  }
  const gateway = paymentProviderForConnection(conn);
  return (await gateway.healthCheck()) ? { ok: true } : { ok: false, error: "Provider did not confirm the connection" };
}

/** Health-cache key: one entry per restaurant, connection and gateway mode. */
export function healthCacheKey(organizationId: string, connectionId: string | null, gatewayName: string, mode: IntegrationMode | null): string {
  return [organizationId, connectionId ?? "app-wide", gatewayName, mode ?? "none"].join("|");
}
