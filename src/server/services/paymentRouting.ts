/**
 * Per-restaurant checkout routing (docs/per-restaurant-payments.md, items 1, 3 and 6).
 *
 *  - A guest's payment is taken by the ORDER'S restaurant's own payment connection (IntegrationConnection, kind
 *    PAYMENT, status CONNECTED). One restaurant's money never goes through another restaurant's connection.
 *  - In production there is no fallback: a restaurant without a usable connection shows online payment as
 *    unavailable. The app-wide PAYMENT_PROVIDER is used only on NON-production deployments with no connection.
 *  - Razorpay is legacy-only and is never offered for a new checkout.
 *  - Health is cached per restaurant and connection, so one restaurant's failure does not change another's.
 *
 * Not yet done (see the spec): the adapter still reads its credentials from the environment. Per-restaurant
 * credentials (credentialsEnc) are passed to the adapter once a real checkout provider is implemented.
 */
import type { PrismaClient } from "@prisma/client";
import { prisma as defaultDb } from "@/server/db/client";
import { CHECKOUT_PROVIDERS, LEGACY_PROVIDERS, getCheckoutProvider, getPaymentProvider, type IntegrationMode, type PaymentProvider } from "@/integrations/payment";

export type CheckoutGateway = { gateway: PaymentProvider; connectionId: string | null };

const isProduction = () => process.env.NODE_ENV === "production";

/** A provider a restaurant may connect for NEW guest checkouts (Razorpay is legacy-only). */
export function connectableCheckoutProvider(name: string): boolean {
  return CHECKOUT_PROVIDERS.has(name) && !LEGACY_PROVIDERS.has(name);
}

/** The restaurant's own checkout connection: LIVE in production; LIVE or SANDBOX elsewhere. Newest first. */
export async function checkoutConnectionFor(db: PrismaClient, organizationId: string) {
  const modes = isProduction() ? ["LIVE"] : ["LIVE", "SANDBOX"];
  const rows = await db.integrationConnection.findMany({
    where: { organizationId, kind: "PAYMENT", status: "CONNECTED", mode: { in: modes } },
    orderBy: { updatedAt: "desc" },
    take: 5,
  });
  return rows.find((r) => connectableCheckoutProvider(r.provider.toLowerCase())) ?? null;
}

/**
 * The gateway that takes THIS restaurant's guest payments, or null when online payment is not available.
 * Never falls back to another restaurant's connection, and never to the app-wide provider in production.
 */
export async function resolveCheckoutGateway(organizationId: string, db: PrismaClient = defaultDb): Promise<CheckoutGateway | null> {
  const conn = await checkoutConnectionFor(db, organizationId);
  if (conn) {
    try {
      return { gateway: getPaymentProvider(conn.provider.toLowerCase()), connectionId: conn.id };
    } catch {
      return null; // refused here (for example a test adapter in production): unavailable, not a fallback
    }
  }
  if (isProduction()) return null;
  try {
    return { gateway: getCheckoutProvider(), connectionId: null };
  } catch {
    return null;
  }
}

/** Health-cache key: one entry per restaurant, connection and gateway mode. */
export function healthCacheKey(organizationId: string, connectionId: string | null, gatewayName: string, mode: IntegrationMode | null): string {
  return [organizationId, connectionId ?? "app-wide", gatewayName, mode ?? "none"].join("|");
}
