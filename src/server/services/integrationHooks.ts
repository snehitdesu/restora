/**
 * Business events → integrations (always via runAfterCommit, never inside a
 * business transaction). Every hook is a no-op unless the organization set
 * the integration up (printer / messaging connection / aggregator order), and
 * swallows its own errors (they are recorded on PrintJob / IntegrationDelivery).
 */
import type { AccessContext } from "@/server/db/scope";
import { autoPrintBillOnSend, autoPrintKots, autoPrintReceipt, kickDrawerAfter, printKotLineVoid, printKotVoids } from "@/server/services/printing";
import { queueBillEmail, queueOrderMessage } from "@/server/services/messaging";
import { log } from "@/server/observability/log";
import { isFeatureEnabled } from "@/server/config/edition";

/** New kitchen tickets: auto-print them, then the bill on printers set to "KOT & Print"; tell the guest (if enabled). */
export async function afterKotsCreated(ctx: AccessContext, orderId: string) {
  await autoPrintKots(ctx, orderId);
  await autoPrintBillOnSend(ctx, orderId);
  await queueOrderMessage(ctx, { template: "ORDER_CONFIRMED", orderId, auto: true });
}

/** Kitchen tickets were cancelled (KDS void or order cancelled): a VOID slip for each one that already printed. */
export async function afterKotsCancelled(ctx: AccessContext, orderId: string) {
  await printKotVoids(ctx, orderId);
}

/** Lines cancelled before the kitchen started them: a VOID slip for just those lines (printing.ts printKotLineVoid). */
export async function afterKotLineCancelled(ctx: AccessContext, kotId: string, kotItemIds: string[]) {
  await printKotLineVoid(ctx, kotId, kotItemIds);
}

/** The order is fully paid: receipt message (if enabled); cash → open the drawer; prepaid tickets → print; receipt → print (printers that opted in). */
export async function afterPaymentSettled(ctx: AccessContext, p: { orderId: string; outletId: string; method: string }) {
  await autoPrintKots(ctx, p.orderId);
  await autoPrintReceipt(ctx, p.orderId);
  await queueOrderMessage(ctx, { template: "PAYMENT_RECEIVED", orderId: p.orderId, auto: true });
  // The bill by e-mail (only when ticked on the e-mail connection and the guest has an address); never fails the sale.
  await queueBillEmail(ctx, { orderId: p.orderId, auto: true }).catch((e) => log.warn("bill e-mail not queued", { event: "integration_failed", kind: "BILL_EMAIL", orderId: p.orderId, error: e }));
  if (p.method === "CASH") await kickDrawerAfter(ctx, p.outletId, "Cash sale");
}

/** Every live ticket of the order is READY: tell the guest (if enabled) and the ordering platform. */
export async function afterOrderReady(ctx: AccessContext, orderId: string) {
  await queueOrderMessage(ctx, { template: "ORDER_READY", orderId, auto: true });
  // Ordering platforms are deferred in RESTORA Desktop (lib/edition.ts); loaded on demand where served.
  if (!isFeatureEnabled("aggregators")) return;
  const { pushAggregatorStatus } = await import("@/server/services/aggregatorSync");
  await pushAggregatorStatus(ctx, orderId, "READY");
}

/** Cash moved in / out of the drawer outside a sale (float, pay-in, pay-out). */
export async function afterCashMovement(ctx: AccessContext, outletId: string, reason: string) {
  await kickDrawerAfter(ctx, outletId, reason);
}

/** A dish was switched on / off or marked sold out (everywhere, or at one outlet): tell the connected ordering platforms. */
export async function afterMenuAvailabilityChanged(ctx: AccessContext, p: { menuItemId: string; outletId?: string; changeKey: string }) {
  if (!isFeatureEnabled("aggregators")) return;
  const { pushItemAvailability } = await import("@/server/services/aggregatorMenu");
  await pushItemAvailability(ctx, p);
}
