/**
 * Payment domain service.
 *
 * A payment is created PENDING and only becomes SUCCESS after server-side
 * verification via a PaymentProvider — the client's word is never trusted.
 * When an order is fully paid it transitions to PAID and inventory is consumed
 * (idempotently). Refunds are append-only Refund rows that move the payment to
 * PARTIAL/REFUNDED and, if fully refunded, the order to REFUNDED.
 */
import { assertRefundWithinLimit } from "@/server/services/orderDiscountPolicy";
import { randomUUID, createHash } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { PaymentMethod, ORDER_TRANSITIONS, canTransition, type OrderStatus } from "@/constants/enums";
import { prisma } from "@/server/db/client";
import { runInTx, lockInTx } from "@/server/services/_workflow";
import { type AccessContext, ValidationError, NotFoundError, ConflictError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { createNotificationTx } from "@/server/services/notifications";
import { raiseAnomaly } from "@/server/services/anomaly";
import { log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";
import { runAfterCommit, isRootClient } from "@/server/services/afterCommit";
import { withKeyedLock } from "@/server/services/keyedLock";
import { consumeInventoryForOrder } from "@/server/services/orderConsumption";
import { createKOTsForOrder } from "@/server/services/kot";
import { releaseTableTx } from "@/server/services/orders";
import { issueInvoiceTx, issueCreditNoteTx } from "@/server/services/invoicing";
import { reverseOrderLoyaltyTx } from "@/server/services/loyalty";
import { afterOrderPaidTx } from "@/server/services/growthHooks";
import { reverseReferralRewardTx } from "@/server/services/referrals";
import { getPaymentProvider, GATEWAY_PROVIDERS, type PaymentProvider, type VerifyResult } from "@/integrations/payment";
import { assertCounterPaymentAllowed, fulfilmentWindowMs, isGuestQrOrder, isPastFulfilmentWindow } from "@/server/services/kitchenGate";
import { isFeatureEnabled } from "@/server/config/edition";
import { D, money, moneyAmount, num, type Decimalish } from "@/domain/money";
import { IntegrationError } from "@/integrations/http";
import { ProviderUnavailableError } from "@/integrations/policy";
import { gatewayForPayment } from "@/server/services/paymentRouting";
import { MAX_SPLIT_PARTS, MIN_SPLIT_PARTS, splitShare } from "@/domain/billSplit";
import { assignOrderTokenTx, releaseIfCompleteTx, releaseOrderTokenTx } from "@/server/services/orderToken";
import { closeTicketsWithoutKdsTx } from "@/server/services/kitchenDisplay";

type Tx = Prisma.TransactionClient;
type Client = PrismaClient | Tx;

// Transactions: shared runInTx (Serializable + bounded retry) from _workflow.ts.

/**
 * Order statuses a full payment settles to PAID. Payment is independent of the
 * kitchen: a guest may pay before, during or after preparation (a prepaid QR
 * order is PAID while still PREPARING); kitchen progress lives on the KOTs.
 */
const SETTLEABLE = new Set(["OPEN", "SENT", "PREPARING", "READY", "SERVED", "BILLED"]);

const createPaymentSchema = z.object({
  method: PaymentMethod.zod,
  amount: moneyAmount(z.number().positive()),
  provider: z.string().optional(),
  providerRef: z.string().optional(),
  /** Idempotency-Key: a retry with the same key + request returns the original payment. */
  idempotencyKey: z.string().trim().min(8).max(100).regex(/^[\w.:-]+$/, "Invalid idempotency key").optional(),
  /**
   * Counter payment of one equal share of the bill ("Share 2 of 4"). The amount must be the share the server works out
   * from what is still due (domain/billSplit.ts); a screen showing an older figure gets a conflict, never a wrong amount.
   */
  share: z.object({ index: z.number().int().min(1).max(MAX_SPLIT_PARTS), count: z.number().int().min(MIN_SPLIT_PARTS).max(MAX_SPLIT_PARTS) }).strict().refine((s) => s.index <= s.count, "Share number is above the number of shares").optional(),
  /** Cash handed over (>= amount); the difference was returned as change. Cash only, informational. */
  tendered: moneyAmount(z.number().positive()).optional(),
});
export type CreatePaymentInput = z.input<typeof createPaymentSchema>;
export type CreatePaymentResult = Awaited<ReturnType<Tx["payment"]["create"]>> & { replayed?: boolean };

function paymentRequestHash(orderId: string, data: z.infer<typeof createPaymentSchema>): string {
  const base = [orderId, data.method, money(data.amount).toString(), data.provider ?? null, data.providerRef ?? null];
  // Payments without a share or tendered figure hash exactly as before (keys stored by earlier builds still replay).
  const extra = data.share || data.tendered !== undefined ? [data.share ? `${data.share.index}/${data.share.count}` : null, data.tendered !== undefined ? money(data.tendered).toString() : null] : [];
  return createHash("sha256").update(JSON.stringify([...base, ...extra])).digest("hex");
}

/** Collected payments (SUCCESS, or PARTIAL = partly refunded at full amount) that carry an equal-share label. */
const heldShares = (payments: Array<{ id: string; status: string; shareIndex: number | null; shareCount: number | null }>) =>
  payments.filter((p) => (p.status === "SUCCESS" || p.status === "PARTIAL") && p.shareCount !== null && p.shareIndex !== null);

/**
 * The next equal share of an order split `count` ways, from what is still due and the shares already collected. One
 * split plan per bill: while shares of another plan are held, a different number of shares is refused.
 */
export async function nextShareTx(tx: Tx, order: { id: string; total: Decimalish }, count: number) {
  // tenant-scope: payments of the order the caller loaded and checked
  const payments = await tx.payment.findMany({ where: { orderId: order.id }, select: { id: true, status: true, amount: true, shareIndex: true, shareCount: true } });
  const held = heldShares(payments);
  const plan = held[0]?.shareCount;
  if (plan !== undefined && plan !== count) throw new ConflictError(`This bill is being paid in ${plan} equal shares; continue with ${plan} or pay a custom amount`);
  const collected = payments.filter((p) => p.status === "SUCCESS" || p.status === "PARTIAL").reduce((a, p) => a.plus(D(p.amount)), D(0));
  const outstanding = money(D(order.total).minus(collected));
  if (outstanding.lte(0)) throw new ValidationError("Nothing is due on this order");
  const taken = new Set(held.map((p) => p.shareIndex));
  // The lowest share number not yet collected (a refunded share frees its number again).
  let index = 1;
  while (taken.has(index)) index++;
  if (index > count) throw new ValidationError(`All ${count} shares are paid; take the rest as a custom amount`);
  return { index, count, outstanding: outstanding.toFixed(2), ...splitShare(outstanding, count, held.length) };
}

/** What the next equal share is (the payment dialog shows it; createPayment checks it again when it is charged). */
export async function getNextShare(ctx: AccessContext, orderId: string, input: { count?: unknown }, db: Client = prisma) {
  const count = z.coerce.number().int().min(MIN_SPLIT_PARTS, `A bill is shared by ${MIN_SPLIT_PARTS} to ${MAX_SPLIT_PARTS} people`).max(MAX_SPLIT_PARTS, `A bill is shared by ${MIN_SPLIT_PARTS} to ${MAX_SPLIT_PARTS} people`).parse(input.count);
  const order = await db.order.findUnique({ where: { id: orderId }, select: { id: true, organizationId: true, outletId: true, status: true, total: true } });
  if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
  assertCan(ctx, "payment.take", order.outletId);
  if (["CANCELLED", "PAID", "REFUNDED"].includes(order.status)) throw new ValidationError(`This order is ${order.status.toLowerCase()}`);
  return nextShareTx(db as Tx, order, count); // a read: the binding checks run again when the share is charged
}

/**
 * Create a PENDING payment. With an idempotency key, a retry after a lost
 * response (same actor, order and request) returns the original payment —
 * never a second, orphaned PENDING row; a different request under the same key
 * is a 409. Concurrent retries race on the (organizationId, idempotencyKey)
 * unique index and the loser resolves to the winner's payment.
 */
/**
 * `internal.connectionId`: the restaurant payment connection that will take this payment (guest checkout only; set by
 * the server, never accepted from a request body).
 */
export async function createPayment(ctx: AccessContext, orderId: string, input: CreatePaymentInput, db: Client = prisma, internal: { connectionId?: string | null } = {}): Promise<CreatePaymentResult> {
  const data = createPaymentSchema.parse(input);
  // RESTORA Desktop takes counter payments only (cash, card terminal, till UPI); gateway adapters are deferred there.
  if (gatewayFor(data.provider) && !isFeatureEnabled("onlinePayments")) throw new ValidationError("Online payment gateways are not available in RESTORA Desktop: take the payment at the counter");
  // Equal shares are taken at the counter (a guest's own share on their phone goes through guestOrdering.startGuestPayment).
  if (data.share && (gatewayFor(data.provider) || data.method === "ONLINE")) throw new ValidationError("Equal shares are counter payments");
  if (data.tendered !== undefined) {
    if (data.method !== "CASH") throw new ValidationError("Cash handed over is recorded for cash payments only");
    if (D(data.tendered).lt(D(data.amount))) throw new ValidationError("Cash handed over is less than the amount paid");
  }
  const key = data.idempotencyKey;
  if (!key) return createPaymentTx(ctx, orderId, data, null, db, internal);
  const hash = paymentRequestHash(orderId, data);
  const replay = async () => {
    const prior = await db.payment.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: key } } });
    if (!prior) return null;
    const actor = ctx.userId === "system" ? null : ctx.userId;
    if (prior.actorId !== actor || prior.orderId !== orderId || prior.requestHash !== hash) throw new ConflictError("Idempotency key was already used for a different payment");
    return { ...prior, replayed: true };
  };
  const prior = await replay();
  if (prior) return prior;
  try {
    return await createPaymentTx(ctx, orderId, data, hash, db, internal);
  } catch (e) {
    if ((e as { code?: string })?.code === "P2002") {
      const winner = await replay();
      if (winner) return winner;
    }
    throw e;
  }
}

/**
 * Reject a payment the order cannot take: a closed order, or an amount above
 * the outstanding balance. Split payments are fine up to the outstanding
 * balance; more would double-charge the guest. Collected money is SUCCESS plus
 * PARTIAL (partially refunded) payments at their full amount — the POS
 * amount-due rule; FAILED, REFUNDED and still-PENDING payments hold nothing.
 */
/**
 * Money collected on an order (SUCCESS and PARTIAL payments at their full amount), added exactly. Not the database's
 * SUM: SQLite sums a DECIMAL column as floating point (3 x 33.33 comes back as 99.98999999999999), which would leave a
 * fully paid split bill open; each stored amount reads back exactly, so the rows are added here.
 */
async function collectedTx(tx: Tx, orderId: string): Promise<Prisma.Decimal> {
  // tenant-scope: payments of the order the caller loaded and checked
  const rows = await tx.payment.findMany({ where: { orderId, status: { in: ["SUCCESS", "PARTIAL"] } }, select: { amount: true } });
  return rows.reduce((a, p) => a.plus(D(p.amount)), D(0));
}

async function assertPayableTx(tx: Tx, order: { id: string; status: string; total: Decimalish }, amount: Decimalish): Promise<void> {
  if (["CANCELLED", "PAID", "REFUNDED"].includes(order.status)) throw new ValidationError(`Cannot take payment for a ${order.status} order`);
  const outstanding = D(order.total).minus(await collectedTx(tx, order.id));
  if (D(amount).gt(outstanding)) throw new ValidationError(`Payment ${amount.toString()} exceeds outstanding ${money(outstanding).toString()}`);
}

async function createPaymentTx(ctx: AccessContext, orderId: string, data: z.infer<typeof createPaymentSchema>, hash: string | null, db: Client, internal: { connectionId?: string | null } = {}): Promise<CreatePaymentResult> {
  // Same per-outlet queue as verification: a payment created while another
  // payment at the outlet settles would otherwise collide with it on shared
  // Payment / Order index pages (SSI) and be retried.
  const at = isRootClient(db) ? await db.order.findUnique({ where: { organizationId: ctx.organizationId, id: orderId }, select: { outletId: true } }) : null;
  const lockKey = at ? `settle:${at.outletId}` : undefined;
  return runInTx(db, async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId } });
    if (!order || order.organizationId !== ctx.organizationId) throw new NotFoundError("Order not found");
    assertCan(ctx, "payment.take", order.outletId);
    // A guest QR order waiting for its online payment is settled only by a gateway (kitchenGate.ts).
    assertCounterPaymentAllowed(order, gatewayFor(data.provider) !== null);
    // An early check only: PENDING payments are not counted (none can be
    // cancelled, so an abandoned one would block the order forever). The
    // binding check is in verifyPayment, where a payment becomes SUCCESS.
    await assertPayableTx(tx, order, data.amount);
    if (data.share) {
      const next = await nextShareTx(tx, order, data.share.count);
      if (next.index !== data.share.index || !D(next.amount).eq(money(data.amount))) {
        throw new ConflictError(`The next share is Share ${next.index} of ${next.count}, ${money(next.amount).toFixed(2)}; reload the bill`);
      }
    }

    const payment = await tx.payment.create({
      data: {
        organizationId: ctx.organizationId,
        outletId: order.outletId,
        orderId,
        method: data.method,
        status: "PENDING",
        amount: money(data.amount),
        provider: data.provider,
        connectionId: internal.connectionId ?? null,
        providerRef: data.providerRef,
        actorId: ctx.userId === "system" ? null : ctx.userId,
        idempotencyKey: data.idempotencyKey,
        requestHash: hash,
        shareIndex: data.share?.index ?? null,
        shareCount: data.share?.count ?? null,
        tendered: data.tendered !== undefined ? money(data.tendered) : null,
      },
    });
    return { ...payment, replayed: false };
  }, { lockKey });
}

/** The gateway adapter for a payment's provider, or null for a counter payment (cash, card terminal, till UPI). */
function gatewayFor(provider: string | null | undefined): PaymentProvider | null {
  return provider && GATEWAY_PROVIDERS.has(provider) ? getPaymentProvider(provider) : null;
}

/**
 * Verify a payment server-side and, if the order is now fully paid, mark it PAID
 * and consume inventory. Returns the updated payment plus whether the order was
 * settled.
 *
 * The gateway is asked first, OUTSIDE any database transaction and outside the
 * outlet's settlement queue: a slow or timing-out gateway must not hold the
 * outlet lock or a database connection. Its answer is then applied in one short
 * transaction that re-reads the payment and applies it only while the payment
 * is still in the state, with the reference and amount, that the gateway was
 * asked about (compare-and-set). A gateway error or timeout changes nothing:
 * the payment stays PENDING.
 */
export async function verifyPayment(ctx: AccessContext, paymentId: string, opts: { providerRef?: string; payload?: unknown } = {}, db: Client = prisma) {
  let result: VerifyPaymentResult;
  try {
    const check = await askGateway(ctx, paymentId, opts, db);
    result = await serialByOutlet(db, paymentId, () => verifyPaymentTx(ctx, paymentId, opts, check, db));
  } catch (e) {
    // Domain refusals (4xx: not found / forbidden / overpayment) are client errors; anything else is a payment-path failure.
    if (!((e as { status?: number })?.status && (e as { status: number }).status < 500)) {
      inc("restora_payment_failures_total", { reason: "verify_error" });
      log.error("payment verification error", { event: "payment_failed", paymentId, error: e });
    }
    throw e;
  }
  if (result.unapplied) {
    inc("restora_payment_failures_total", { reason: "unapplied_capture" });
    log.error("gateway captured a payment the order cannot take", { event: "payment_unapplied", paymentId, orderId: result.payment.orderId, provider: result.payment.provider ?? "counter" });
  } else if (result.payment.status === "FAILED" && !result.pending) {
    inc("restora_payment_failures_total", { reason: "not_verified" });
    log.warn("payment not verified", { event: "payment_failed", paymentId, orderId: result.payment.orderId, provider: result.payment.provider ?? "counter" });
  }
  // Integrations (receipt message, drawer kick, prepaid KOT print) only after the commit.
  if (result.orderSettled && isRootClient(db)) {
    const p = result.payment;
    runAfterCommit("payment-settled", async () => (await import("@/server/services/integrationHooks")).afterPaymentSettled(ctx, { orderId: p.orderId, outletId: p.outletId, method: p.method }));
  }
  return result;
}

/** What the gateway said about a payment, and the reference and amount it was asked about. */
type GatewayCheck = { providerRef: string | null; amount: string; result: VerifyResult };

/**
 * Ask the gateway about a PENDING (or FAILED, possibly captured late) gateway
 * payment. Reads only: no transaction, no lock. Null for counter payments and
 * for payments already decided (verifyPaymentTx returns those as they are).
 */
async function askGateway(ctx: AccessContext, paymentId: string, opts: { providerRef?: string; payload?: unknown }, db: Client): Promise<GatewayCheck | null> {
  const payment = await db.payment.findUnique({ where: { id: paymentId }, select: { organizationId: true, outletId: true, orderId: true, status: true, provider: true, connectionId: true, providerRef: true, amount: true } });
  if (!payment || payment.organizationId !== ctx.organizationId) throw new NotFoundError("Payment not found");
  assertCan(ctx, "payment.take", payment.outletId);
  if (!gatewayFor(payment.provider) || (payment.status !== "PENDING" && payment.status !== "FAILED")) return null;
  // Asked through the connection (and keys) of the restaurant that created the payment.
  const gateway = await gatewayForPayment(payment, db);
  if (!gateway) return null;
  // The reference stored when the checkout was created is authoritative: a
  // client-supplied one may not redirect verification to another gateway order.
  if (payment.providerRef && opts.providerRef && opts.providerRef !== payment.providerRef) throw new ValidationError("Payment reference does not match this payment");
  const providerRef = payment.providerRef ?? opts.providerRef ?? null;
  const result = await gateway.verify({ orderId: payment.orderId, amount: Number(payment.amount), providerRef: providerRef ?? undefined, payload: opts.payload });
  return { providerRef, amount: money(payment.amount).toString(), result };
}

/**
 * Settlement-path transactions (verify -> invoice number, refund -> credit-note
 * number) at one outlet queue in-process instead of colliding on the outlet's
 * gap-free counter row under SERIALIZABLE (keyedLock.ts). Nested calls run in
 * their caller's transaction and are not queued again.
 */
async function serialByOutlet<T>(db: Client, paymentId: string, fn: () => Promise<T>): Promise<T> {
  if (!isRootClient(db)) return fn();
  // tenant-scope: only finds the outlet whose settle lock to take; the caller checks the payment inside the transaction
  const p = await db.payment.findUnique({ where: { id: paymentId }, select: { outletId: true } });
  return p ? withKeyedLock(`settle:${p.outletId}`, fn) : fn();
}

export type VerifyPaymentResult = {
  payment: Awaited<ReturnType<Tx["payment"]["update"]>>;
  orderSettled: boolean;
  /** The gateway has not decided yet: the payment stays PENDING. */
  pending?: boolean;
  /** The gateway captured money the order can no longer take (raised as an anomaly; refund it). */
  unapplied?: boolean;
  /** Verified, but after the fulfilment window: the money is recorded, the order waits for staff (not sent to the kitchen). */
  heldForReview?: boolean;
};

const CHANGED_DURING_VERIFY = "The payment changed while it was being verified; check it again";

function verifyPaymentTx(ctx: AccessContext, paymentId: string, opts: { providerRef?: string; payload?: unknown }, check: GatewayCheck | null, db: Client): Promise<VerifyPaymentResult> {
  return runInTx(db, async (tx) => {
    const payment = await tx.payment.findUnique({ where: { id: paymentId }, include: { order: true } });
    if (!payment || payment.organizationId !== ctx.organizationId) throw new NotFoundError("Payment not found");
    assertCan(ctx, "payment.take", payment.outletId);

    // Gateway payments are verified with the gateway. Counter payments (cash,
    // card terminal, UPI QR at the till — no gateway provider on the payment)
    // are attested by the staff member holding payment.take at this outlet.
    const gateway = gatewayFor(payment.provider);
    // A FAILED gateway payment can still turn out captured: the guest retried
    // inside the same checkout after a declined attempt, or the capture arrived
    // late. Only the gateway can say so — it is asked again, never the client.
    const recovering = payment.status === "FAILED" && gateway !== null;
    // Already decided (a concurrent verification or webhook got here first): nothing to apply.
    if (payment.status !== "PENDING" && !recovering) return { payment, orderSettled: false };
    if (gateway) {
      // The gateway's answer (askGateway) is about the payment as it was read before the call: it is
      // applied only to that payment — same amount, same reference.
      if (!check || !money(payment.amount).eq(D(check.amount)) || (payment.providerRef !== null && payment.providerRef !== check.providerRef)) throw new ConflictError(CHANGED_DURING_VERIFY);
      if (opts.providerRef && payment.providerRef && opts.providerRef !== payment.providerRef) throw new ValidationError("Payment reference does not match this payment");
    } else {
      // A guest QR order waiting for its online payment is never settled by staff attestation (kitchenGate.ts).
      assertCounterPaymentAllowed(payment.order, false);
    }

    // Successful payments must never exceed the order total. Re-check the
    // balance here, in the transaction that makes the payment SUCCESS (several
    // PENDING payments may each have fit the balance when created). Writing the
    // order row first makes concurrent verifications on one order conflict on
    // that row, so one commits and the other is retried (runInTx) against the
    // committed SUCCESS — on PostgreSQL this does not depend on the query plan.
    await tx.order.update({ where: { organizationId: ctx.organizationId, id: payment.orderId }, data: { updatedAt: new Date() } });
    // Counter payments are refused outright when the order cannot take them. A
    // gateway payment is still checked with the gateway first: money it already
    // captured must be surfaced for a refund, not silently refused (a webhook
    // that keeps failing would also be redelivered forever).
    let notPayable: ValidationError | null = null;
    try {
      await assertPayableTx(tx, payment.order, payment.amount);
    } catch (e) {
      if (!(e instanceof ValidationError) || !gateway) throw e;
      notPayable = e;
    }
    // An equal-share label is held by one collected payment at a time: two tills (or a retry after a restart) taking
    // "Share 2 of 4" cannot both succeed. Refused without effect; the payment stays PENDING (decline it, take the next share).
    if (payment.shareIndex !== null && payment.shareCount !== null) {
      const clash = await tx.payment.findFirst({ where: { organizationId: ctx.organizationId, orderId: payment.orderId, id: { not: payment.id }, status: { in: ["SUCCESS", "PARTIAL"] }, shareCount: { not: null }, OR: [{ shareIndex: payment.shareIndex }, { shareCount: { not: payment.shareCount } }] }, select: { shareIndex: true, shareCount: true } });
      if (clash) throw new ValidationError(clash.shareCount === payment.shareCount ? `Share ${payment.shareIndex} of ${payment.shareCount} has already been paid; take the next share instead` : `This bill is being paid in ${clash.shareCount} equal shares, not ${payment.shareCount}`);
    }

    const result: VerifyResult = gateway && check ? check.result : { verified: D(payment.amount).gt(0), providerRef: undefined, pending: false };

    // Compare-and-set on the status read above: of two verifications that both got past the reads, one applies.
    const claim = async (data: Prisma.PaymentUpdateManyMutationInput) => {
      const moved = await tx.payment.updateMany({ where: { organizationId: ctx.organizationId, id: paymentId, status: payment.status }, data });
      if (moved.count !== 1) throw new ConflictError(CHANGED_DURING_VERIFY);
      return tx.payment.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: paymentId } });
    };

    // The bank says "paid", but not for this payment as we created it (merchant / reference / amount /
    // currency): never accepted. It stays PENDING — money may have moved — and a person must look.
    if (result.mismatch && !result.verified) {
      await raiseAnomaly(tx, ctx, { type: "RECONCILIATION_MISMATCH", severity: "HIGH", outletId: payment.outletId, entityType: "Payment", entityId: payment.id, message: `${payment.provider} reported a successful payment for ${payment.providerRef ?? "this payment"} that does not match RESTORA's payment of ₹${money(payment.amount).toFixed(2)} for order #${payment.orderId.slice(-6).toUpperCase()} (${result.mismatch}). It was NOT accepted as paid and the order was not sent to the kitchen. Check the bank statement, then refund or reconcile it.` });
      return { payment, orderSettled: false, pending: true };
    }
    // Undecided at the gateway: nothing changes (no FAILED, no notification).
    if (result.pending && !result.verified) return { payment, orderSettled: false, pending: true };
    if (!result.verified) {
      if (recovering) return { payment, orderSettled: false }; // still not captured: stays FAILED
      if (notPayable) throw notPayable; // nothing captured: refused without effect, as for counter payments
    } else if (notPayable) {
      // Captured at the gateway, but the order is already settled / cancelled
      // (paid another way meanwhile): the money must go back to the guest.
      await raiseAnomaly(tx, ctx, { type: "RECONCILIATION_MISMATCH", severity: "HIGH", outletId: payment.outletId, entityType: "Payment", entityId: payment.id, message: `Gateway ${payment.provider} captured ₹${money(payment.amount).toFixed(2)} (${payment.providerRef ?? "no reference"}) for order #${payment.orderId.slice(-6).toUpperCase()}, which cannot take it (${notPayable.message}). Refund the guest at the gateway.` });
      const closed = payment.status === "PENDING" ? await claim({ status: "FAILED" }) : payment;
      await writeAudit(tx, ctx, { action: "PAYMENT", entityType: "Payment", entityId: paymentId, outletId: payment.outletId, before: { status: payment.status }, after: { status: closed.status, via: payment.provider, unappliedCapture: true } });
      return { payment: closed, orderSettled: false, unapplied: true };
    }

    const updated = await claim({
      status: result.verified ? "SUCCESS" : "FAILED",
      providerRef: result.providerRef ?? payment.providerRef,
      verifiedAt: result.verified ? new Date() : null,
    });
    await writeAudit(tx, ctx, { action: "PAYMENT", entityType: "Payment", entityId: paymentId, outletId: payment.outletId, before: recovering ? { status: "FAILED" } : undefined, after: { status: updated.status, via: gateway ? gateway.name : "counter", ...(result.bankRef ? { bankRef: result.bankRef } : {}), ...(recovering ? { recovered: "gateway confirmed capture" } : {}) } });

    if (!result.verified) {
      // Cashiers see failed attempts in the alert centre (the guest / cashier retries; nothing is charged).
      await createNotificationTx(tx, ctx, { outletId: payment.outletId, type: "PAYMENT_FAILED", title: `Payment failed · ${payment.method}`, body: `Order #${payment.orderId.slice(-6).toUpperCase()} · ₹${money(payment.amount).toFixed(2)} was not confirmed` });
      return { payment: updated, orderSettled: false };
    }

    // Is the order fully paid now? Collected money as in assertPayableTx and the bill: SUCCESS plus PARTIAL
    // (partly refunded) at full amount. Counting SUCCESS alone left a split bill with a partly refunded part
    // unable to settle while it refused any further payment.
    const paidTotal = await collectedTx(tx, payment.orderId);
    const orderTotal = D(payment.order.total);

    let orderSettled = false;
    if (paidTotal.gte(orderTotal) && orderTotal.gt(0)) {
      if (canTransition(ORDER_TRANSITIONS, payment.order.status as OrderStatus, "PAID") || SETTLEABLE.has(payment.order.status)) {
        // A guest's prepaid QR order: the verified payment is what releases it
        // to the kitchen (same KOT routing as submitOrder; kitchenGate.ts checks
        // that verified online payments cover the total), or the food would never be made.
        if (payment.order.status === "OPEN" && payment.order.source === "QR") {
          // ...unless it arrived after the fulfilment window: the guest may have left or ordered again.
          // The money stays recorded (SUCCESS above); the order waits, unsent, for staff to send or refund it.
          if (isGuestQrOrder(payment.order) && isPastFulfilmentWindow(payment.order)) {
            await holdLatePaidOrderTx(tx, ctx, payment.order, updated);
            return { payment: updated, orderSettled: false, heldForReview: true };
          }
          const kots = await createKOTsForOrder(tx, ctx, payment.orderId);
          await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: payment.orderId, outletId: payment.outletId, before: { status: "OPEN" }, after: { status: "PAID", kots: kots.map((k) => k.number), via: "prepaid" } });
        }
        await settleOrderTx(tx, ctx, payment.order);
        orderSettled = true;
      }
    }
    return { payment: updated, orderSettled };
  });
}

const declineSchema = z.object({ reason: z.string().trim().max(200).optional() }).strict();

/**
 * A counter payment that was never received: the card terminal declined it, the guest changed their mind, or the till
 * restarted before the cashier confirmed it. PENDING -> FAILED (compare-and-set, audited). A PENDING payment holds no
 * money, so nothing else changes: the balance, the order and the invoice are untouched. Asking again returns the same
 * FAILED payment. A confirmed payment is refunded instead; a gateway payment is decided only by its gateway.
 */
export async function declineCounterPayment(ctx: AccessContext, paymentId: string, input: z.input<typeof declineSchema> = {}, db: Client = prisma) {
  const { reason } = declineSchema.parse(input ?? {});
  return serialByOutlet(db, paymentId, () => runInTx(db, async (tx) => {
    const payment = await tx.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.organizationId !== ctx.organizationId) throw new NotFoundError("Payment not found");
    assertCan(ctx, "payment.take", payment.outletId);
    if (gatewayFor(payment.provider)) throw new ValidationError("An online payment is decided by its payment gateway");
    if (payment.status === "FAILED") return { payment, replayed: true };
    if (payment.status !== "PENDING") throw new ValidationError("This payment is already confirmed; refund it instead");
    const moved = await tx.payment.updateMany({ where: { organizationId: ctx.organizationId, id: paymentId, status: "PENDING" }, data: { status: "FAILED" } });
    if (moved.count !== 1) throw new ConflictError(CHANGED_DURING_VERIFY);
    await writeAudit(tx, ctx, { action: "PAYMENT", entityType: "Payment", entityId: paymentId, outletId: payment.outletId, before: { status: "PENDING" }, after: { status: "FAILED", via: "counter", notReceived: true, ...(reason ? { reason } : {}) } });
    return { payment: await tx.payment.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: paymentId } }), replayed: false };
  }));
}

/**
 * Mark a fully paid order PAID, with its sequential invoice (frozen tax breakdown), inventory consumption,
 * loyalty / referral / feedback hooks and the table released — all in the caller's transaction. Used when a
 * verification completes the bill, and when staff send a held, already-paid guest QR order (orders.submitOrder).
 */
export async function settleOrderTx(tx: Tx, ctx: AccessContext, order: { id: string; billedAt: Date | null; tableId: string | null }) {
  await tx.order.update({ where: { organizationId: ctx.organizationId, id: order.id }, data: { status: "PAID", paidAt: new Date(), billedAt: order.billedAt ?? new Date() } });
  await assignOrderTokenTx(tx, order.id); // no-op when the kitchen ticket already issued it; a counter-only sale gets it here
  await closeTicketsWithoutKdsTx(tx, ctx, order.id); // no kitchen display at this outlet: paid = its printed tickets are done
  await releaseIfCompleteTx(tx, ctx, order.id); // cyclic tokens: paid with every kitchen ticket out = done
  await issueInvoiceTx(tx, ctx, order.id);
  await consumeInventoryForOrder(tx, ctx, order.id);
  await afterOrderPaidTx(tx, ctx, order.id); // loyalty, referral reward, feedback request: idempotent, no-ops without a customer
  if (order.tableId) await releaseTableTx(tx, order.tableId, order.id);
}

/** A late verified payment: record why the order did not go to the kitchen, and ask staff to decide (send or refund). */
async function holdLatePaidOrderTx(tx: Tx, ctx: AccessContext, order: { id: string; outletId: string; createdAt: Date; total: Prisma.Decimal }, payment: { id: string; provider: string | null; providerRef: string | null; amount: Prisma.Decimal }) {
  const ref = `#${order.id.slice(-6).toUpperCase()}`;
  const minutes = Math.round((Date.now() - order.createdAt.getTime()) / 60_000);
  await raiseAnomaly(tx, ctx, { type: "LATE_PAYMENT_HELD", severity: "HIGH", outletId: order.outletId, entityType: "Order", entityId: order.id, message: `Guest QR order ${ref}: the online payment of ₹${money(payment.amount).toFixed(2)} (${payment.provider ?? "gateway"} ${payment.providerRef ?? ""}) was verified ${minutes} min after the order was placed, past the ${fulfilmentWindowMs() / 60_000}-minute fulfilment window. The money is recorded; the order was NOT sent to the kitchen. Check with the guest, then send it from the POS or refund the payment.` });
  await createNotificationTx(tx, ctx, { outletId: order.outletId, type: "NEW_ORDER", title: `Paid late · order ${ref} needs a decision`, body: `₹${money(payment.amount).toFixed(2)} received ${minutes} min after ordering. Not sent to the kitchen: send it from the POS, or refund it.` });
  await writeAudit(tx, ctx, { action: "UPDATE", entityType: "Order", entityId: order.id, outletId: order.outletId, before: { status: "OPEN" }, after: { status: "OPEN", heldForReview: true, reason: "payment verified after the fulfilment window", paymentId: payment.id, minutesAfterOrder: minutes } });
}

/** Every refund states why (shown on the refunds list, the credit note and the audit log). */
export const refundReason = z.string().trim().min(3, "Give the reason for this refund (at least 3 characters)").max(500, "Keep the reason under 500 characters");
const refundSchema = z.object({ amount: moneyAmount(z.number().positive()), reason: refundReason, idempotencyKey: z.string().min(8).max(100).optional() });
type RefundData = z.infer<typeof refundSchema>;

/** GatewayRefund statuses that still hold their amount: the gateway may have refunded it. */
const OPEN_GATEWAY_REFUNDS = ["PENDING", "UNKNOWN"];
/**
 * A PENDING gateway refund older than this was cut off mid-call (the process stopped): it counts as UNKNOWN. Longer than
 * any adapter's deadline, so a call still in flight is never second-guessed.
 */
export const GATEWAY_REFUND_CALL_DEADLINE_MS = 2 * 60_000;
const NEEDS_CHECKING = "It is listed under Payments & refunds → Refunds needing a check";

const isGatewayPayment = (p: { method: string; provider: string | null; providerRef: string | null }) =>
  p.method !== "CASH" && !!p.provider && GATEWAY_PROVIDERS.has(p.provider) && !!p.providerRef;

/** UNKNOWN, or a PENDING call that can no longer be in flight. */
export function gatewayRefundNeedsCheck(r: { status: string; attemptedAt: Date | null }, now = Date.now()): boolean {
  return r.status === "UNKNOWN" || (r.status === "PENDING" && (!r.attemptedAt || now - r.attemptedAt.getTime() > GATEWAY_REFUND_CALL_DEADLINE_MS));
}

/**
 * Refund a payment (append-only Refund row, payment -> PARTIAL/REFUNDED, order
 * -> REFUNDED + loyalty reversal when nothing is left). A reason is required.
 *
 * Gateway payments (non-cash, provider in GATEWAY_PROVIDERS) are refunded AT the gateway, never with a database
 * transaction open (refundAtGateway): the request is recorded first (GatewayRefund), the gateway is asked, and only a
 * success writes the Refund row, whose providerRef (unique) lets the gateway's later refund.processed webhook be
 * recognized, not re-applied. `opts.gatewayRefundRef` (internal only — not reachable from the API) records a refund the
 * gateway already executed, e.g. from a webhook.
 */
export async function refundPayment(ctx: AccessContext, paymentId: string, input: z.input<typeof refundSchema>, db: Client = prisma, opts: { gatewayRefundRef?: string } = {}) {
  const data = refundSchema.parse(input);
  if (!opts.gatewayRefundRef) {
    await assertRefundWithinLimit(db, ctx, data.amount);
    const peek = await db.payment.findUnique({ where: { id: paymentId }, select: { organizationId: true, method: true, provider: true, providerRef: true } });
    if (peek && peek.organizationId === ctx.organizationId && isGatewayPayment(peek)) {
      if (!isRootClient(db)) throw new Error("A gateway refund is never asked from inside a database transaction");
      return refundAtGateway(ctx, paymentId, data, db as PrismaClient);
    }
  }
  return serialByOutlet(db, paymentId, () => runInTx(db, (tx) => recordRefundTx(tx, ctx, paymentId, data, { providerRef: opts.gatewayRefundRef })));
}

/**
 * The books' side of a refund, in the caller's transaction: the Refund row, credit note, payment / order status, loyalty,
 * referral and coupon reversal, audit. `gatewayRefundId` finalizes that recorded gateway refund (its own reservation is
 * not counted against it); without one, a gateway-reported refund (`providerRef`) takes over a matching open request.
 */
async function recordRefundTx(tx: Tx, ctx: AccessContext, paymentId: string, data: RefundData, opts: { providerRef?: string; gatewayRefundId?: string } = {}) {
  const payment = await tx.payment.findUnique({ where: { id: paymentId }, include: { refunds: true, order: true } });
  if (!payment || payment.organizationId !== ctx.organizationId) throw new NotFoundError("Payment not found");
  assertCan(ctx, "payment.refund", payment.outletId);
  // Replay of the same request (retry / double submit) returns the original refund.
  if (data.idempotencyKey && !opts.gatewayRefundId) {
    const prior = await tx.refund.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: data.idempotencyKey } } });
    if (prior) {
      if (prior.paymentId !== paymentId || !D(prior.amount).eq(D(data.amount))) throw new ValidationError("Idempotency key was already used for a different refund");
      return { refund: prior, payment, duplicate: true };
    }
  }
  const providerRef = opts.providerRef;
  if (providerRef) {
    const known = await tx.refund.findUnique({ where: { organizationId_providerRef: { organizationId: ctx.organizationId, providerRef } } });
    if (known) {
      if (opts.gatewayRefundId) await tx.gatewayRefund.update({ where: { organizationId: ctx.organizationId, id: opts.gatewayRefundId }, data: { status: "SUCCEEDED", providerRef, refundId: known.id } });
      return { refund: known, payment, duplicate: true };
    }
  }
  if (payment.status !== "SUCCESS" && payment.status !== "PARTIAL") throw new ValidationError("Only successful payments can be refunded");

  // A refund the gateway reports (webhook) settles the open request it answers: same payment and amount, oldest first.
  let gatewayRefundId = opts.gatewayRefundId;
  let actorId = ctx.userId === "system" ? null : ctx.userId;
  if (!gatewayRefundId && providerRef) {
    const open = await tx.gatewayRefund.findMany({ where: { organizationId: ctx.organizationId, paymentId, status: { in: OPEN_GATEWAY_REFUNDS } }, orderBy: { createdAt: "asc" } });
    const answered = open.find((r) => D(r.amount).eq(D(data.amount)));
    if (answered) {
      // The refund staff asked for: it keeps their reason and name.
      gatewayRefundId = answered.id;
      data = { ...data, reason: answered.reason };
      actorId = answered.actorId;
    }
  }
  const alreadyRefunded = payment.refunds.reduce((a, r) => a.plus(D(r.amount)), D(0));
  const reserved = (await tx.gatewayRefund.findMany({ where: { organizationId: ctx.organizationId, paymentId, status: { in: OPEN_GATEWAY_REFUNDS }, ...(gatewayRefundId ? { id: { not: gatewayRefundId } } : {}) }, select: { amount: true } }))
    .reduce((a, r) => a.plus(D(r.amount)), D(0));
  const remaining = D(payment.amount).minus(alreadyRefunded).minus(reserved);
  if (D(data.amount).gt(remaining)) {
    throw new ValidationError(reserved.gt(0) ? `Refund exceeds refundable amount (₹${money(reserved).toFixed(2)} is held by a refund waiting for the gateway's answer)` : "Refund exceeds refundable amount");
  }

  const refund = await tx.refund.create({
    data: { organizationId: ctx.organizationId, outletId: payment.outletId, paymentId, amount: money(data.amount), reason: data.reason, idempotencyKey: data.idempotencyKey, providerRef, actorId },
  });
  if (gatewayRefundId) await tx.gatewayRefund.update({ where: { organizationId: ctx.organizationId, id: gatewayRefundId }, data: { status: "SUCCEEDED", providerRef, refundId: refund.id, lastError: null } });

  // A refund on an invoiced order issues a credit note for the refunded amount.
  await issueCreditNoteTx(tx, ctx, refund, data.reason);

  const totalRefunded = alreadyRefunded.plus(D(data.amount));
  const fullyRefunded = totalRefunded.gte(D(payment.amount));
  const updated = await tx.payment.update({ where: { organizationId: ctx.organizationId, id: paymentId }, data: { status: fullyRefunded ? "REFUNDED" : "PARTIAL" } });

  // If every successful payment on the order is fully refunded, refund the order.
  if (fullyRefunded) {
    // PARTIAL payments still hold money, so they keep the order PAID.
    const outstanding = await tx.payment.count({ where: { organizationId: ctx.organizationId, orderId: payment.orderId, status: { in: ["SUCCESS", "PARTIAL"] } } });
    if (outstanding === 0 && (payment.order.status === "PAID")) {
      await tx.order.update({ where: { organizationId: ctx.organizationId, id: payment.orderId }, data: { status: "REFUNDED" } });
      await releaseOrderTokenTx(tx, ctx, payment.orderId, "refunded");
      await reverseOrderLoyaltyTx(tx, ctx, payment.orderId);
      await reverseReferralRewardTx(tx, ctx, payment.orderId);
      // A fully refunded order frees its coupon (usage limits count only orders that stood).
      await tx.couponRedemption.updateMany({ where: { organizationId: ctx.organizationId, orderId: payment.orderId, status: "APPLIED" }, data: { status: "REVERSED", reversedAt: new Date(), reverseReason: "Order refunded" } });
    }
  }
  await writeAudit(tx, ctx, { action: "REFUND", entityType: "Payment", entityId: paymentId, outletId: payment.outletId, after: { amount: data.amount, status: updated.status, refundId: refund.id, providerRef, reason: data.reason, ...(gatewayRefundId ? { gatewayRefundId } : {}) } });
  return { refund, payment: updated, duplicate: false };
}

type GatewayRefundRow = Awaited<ReturnType<Tx["gatewayRefund"]["create"]>>;

/**
 * A refund at the payment gateway, in three steps so the gateway is never called with a transaction open:
 *  1. record the request (GatewayRefund PENDING) in its own transaction — this reserves the amount, and one payment has
 *     at most one request waiting for an answer;
 *  2. ask the gateway, with the request's stable key;
 *  3. write the answer: success → the Refund row (recordRefundTx); a refusal → FAILED (nothing moved, reservation freed);
 *     anything else (timeout, lost answer, unexpected reply) → UNKNOWN: never assumed to have failed or succeeded, never
 *     re-sent unless the provider dedupes refunds by key; staff settle it from the gateway's own records
 *     (resolveGatewayRefund). A crash between 2 and 3 leaves PENDING, which counts as UNKNOWN after the call deadline.
 */
async function refundAtGateway(ctx: AccessContext, paymentId: string, data: RefundData, db: PrismaClient) {
  const opened = await serialByOutlet(db, paymentId, () => runInTx(db, async (tx) => {
    const payment = await tx.payment.findUnique({ where: { id: paymentId } });
    if (!payment || payment.organizationId !== ctx.organizationId) throw new NotFoundError("Payment not found");
    assertCan(ctx, "payment.refund", payment.outletId);
    if (data.idempotencyKey) {
      const prior = await tx.refund.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: data.idempotencyKey } } });
      if (prior) {
        if (prior.paymentId !== paymentId || !D(prior.amount).eq(D(data.amount))) throw new ValidationError("Idempotency key was already used for a different refund");
        return { done: { refund: prior, payment, duplicate: true } };
      }
      const asked = await tx.gatewayRefund.findUnique({ where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: data.idempotencyKey } } });
      if (asked) {
        if (asked.paymentId !== paymentId || !D(asked.amount).eq(D(data.amount))) throw new ValidationError("Idempotency key was already used for a different refund");
        if (asked.status === "SUCCEEDED" && asked.refundId) return { done: { refund: await tx.refund.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id: asked.refundId } }), payment, duplicate: true } };
        if (asked.status === "FAILED") throw new ValidationError(`The gateway refused this refund${asked.lastError ? `: ${asked.lastError}` : ""}. Nothing was refunded; start a new refund to try again.`);
        throw new ConflictError(gatewayRefundNeedsCheck(asked) ? `The gateway has not confirmed this refund. Do not refund again. ${NEEDS_CHECKING}.` : "This refund is being sent to the gateway; check the refunds list in a minute.");
      }
    }
    if (payment.status !== "SUCCESS" && payment.status !== "PARTIAL") throw new ValidationError("Only successful payments can be refunded");
    // One request per payment waits for the gateway at a time: on PostgreSQL every instance passes here in turn.
    await lockInTx(tx, `gateway-refund:${paymentId}`);
    const waiting = await tx.gatewayRefund.findFirst({ where: { organizationId: ctx.organizationId, paymentId, status: { in: OPEN_GATEWAY_REFUNDS } } });
    if (waiting) throw new ConflictError(gatewayRefundNeedsCheck(waiting) ? `An earlier refund of ₹${money(waiting.amount).toFixed(2)} on this payment was not confirmed by the gateway. Settle it before refunding again. ${NEEDS_CHECKING}.` : "Another refund of this payment is being sent to the gateway; try again in a minute.");
    const refunded = (await tx.refund.findMany({ where: { organizationId: ctx.organizationId, paymentId }, select: { amount: true } })).reduce((a, r) => a.plus(D(r.amount)), D(0));
    if (D(data.amount).gt(D(payment.amount).minus(refunded))) throw new ValidationError("Refund exceeds refundable amount");
    const gateway = getPaymentProvider(payment.provider!);
    if (!gateway.refund) throw new ValidationError(`Provider ${payment.provider} cannot execute refunds`);
    const request = await tx.gatewayRefund.create({
      data: {
        organizationId: ctx.organizationId, outletId: payment.outletId, paymentId, provider: payment.provider!, amount: money(data.amount), reason: data.reason,
        idempotencyKey: data.idempotencyKey, gatewayKey: data.idempotencyKey ?? `rf-${randomUUID()}`, status: "PENDING", attempts: 1, attemptedAt: new Date(),
        actorId: ctx.userId === "system" ? null : ctx.userId,
      },
    });
    await writeAudit(tx, ctx, { action: "REFUND", entityType: "GatewayRefund", entityId: request.id, outletId: payment.outletId, after: { stage: "REQUESTED", paymentId, provider: payment.provider, amount: money(data.amount).toFixed(2), reason: data.reason } });
    return { request };
  }));
  if (opened.done) return opened.done;
  return sendGatewayRefund(ctx, opened.request!, db);
}

/** Steps 2 and 3 of refundAtGateway, for a request this caller has just claimed (PENDING, attemptedAt now). */
async function sendGatewayRefund(ctx: AccessContext, request: GatewayRefundRow, db: PrismaClient) {
  const payment = await db.payment.findUniqueOrThrow({ where: { id: request.paymentId }, select: { providerRef: true, provider: true, connectionId: true, organizationId: true } });
  const amount = num(request.amount);
  let refundRef: string;
  let sent = false;
  try {
    // Refunded through the same restaurant connection (and keys) that took the payment.
    const gateway = (await gatewayForPayment({ ...payment, provider: request.provider }, db)) ?? getPaymentProvider(request.provider);
    if (!gateway.refund) throw new ValidationError(`Provider ${request.provider} cannot execute refunds`);
    sent = true;
    refundRef = (await gateway.refund({ providerRef: payment.providerRef!, amount, idempotencyKey: request.gatewayKey })).refundRef;
  } catch (e) {
    // Refused = the gateway was never asked, or answered with a definite no. Anything else may have moved money.
    const refused = !sent || e instanceof ProviderUnavailableError || (e instanceof IntegrationError && !e.retryable && (e.code === "REJECTED" || e.code === "NOT_CONFIGURED"));
    const why = safeError(e);
    await runInTx(db, async (tx) => {
      const moved = await tx.gatewayRefund.updateMany({ where: { organizationId: ctx.organizationId, id: request.id, status: "PENDING" }, data: { status: refused ? "FAILED" : "UNKNOWN", lastError: why } });
      if (moved.count !== 1) return; // a webhook answered meanwhile
      await writeAudit(tx, ctx, { action: "REFUND", entityType: "GatewayRefund", entityId: request.id, outletId: request.outletId, after: { stage: refused ? "REFUSED" : "UNCONFIRMED", paymentId: request.paymentId, amount: amount.toFixed(2), error: why } });
      if (!refused) await raiseAnomaly(tx, ctx, { type: "RECONCILIATION_MISMATCH", severity: "HIGH", outletId: request.outletId, entityType: "GatewayRefund", entityId: request.id, message: `A refund of ₹${amount.toFixed(2)} was sent to ${request.provider} but not confirmed (${why}). The guest may or may not have been refunded: check the gateway's records, then settle it under Payments & refunds. Do not refund again until then.` });
    });
    inc("restora_payment_failures_total", { reason: refused ? "refund_refused" : "refund_unconfirmed" });
    log.error("gateway refund not completed", { event: refused ? "refund_refused" : "refund_unconfirmed", gatewayRefundId: request.id, paymentId: request.paymentId, provider: request.provider, error: why });
    if (refused) throw new ValidationError(`The gateway refused the refund: ${why}. Nothing was refunded.`);
    throw new ConflictError(`The gateway did not confirm the refund (${why}). The guest may or may not have been refunded: do not refund again. ${NEEDS_CHECKING}.`);
  }
  return finishGatewayRefund(ctx, request, refundRef, db);
}

/** The gateway refunded: write the books. If that cannot be done now, the request is left for a person, never dropped. */
async function finishGatewayRefund(ctx: AccessContext, request: GatewayRefundRow, refundRef: string, db: PrismaClient) {
  try {
    return await serialByOutlet(db, request.paymentId, () => runInTx(db, (tx) => recordRefundTx(tx, ctx, request.paymentId, { amount: num(request.amount), reason: request.reason, idempotencyKey: request.idempotencyKey ?? undefined }, { providerRef: refundRef, gatewayRefundId: request.id })));
  } catch (e) {
    const why = safeError(e);
    await db.gatewayRefund.updateMany({ where: { organizationId: ctx.organizationId, id: request.id, status: "PENDING" }, data: { status: "UNKNOWN", providerRef: refundRef, lastError: `Refunded at the gateway (${refundRef}) but not recorded: ${why}` } }).catch(() => undefined);
    log.error("gateway refund made but not recorded", { event: "refund_unrecorded", gatewayRefundId: request.id, paymentId: request.paymentId, refundRef, error: why });
    throw new ConflictError(`The gateway refunded ₹${num(request.amount).toFixed(2)} (reference ${refundRef}) but it could not be recorded here. ${NEEDS_CHECKING}.`);
  }
}

const safeError = (e: unknown) => String((e as { message?: unknown })?.message ?? e).replace(/\s+/g, " ").slice(0, 300);

/** A request to settle by hand must be one that can no longer be answered by a call in flight. */
async function claimForCheck(tx: Tx, ctx: AccessContext, id: string) {
  const request = await tx.gatewayRefund.findUnique({ where: { id } });
  if (!request || request.organizationId !== ctx.organizationId) throw new NotFoundError("Refund request not found");
  assertCan(ctx, "payment.refund", request.outletId);
  if (request.status === "SUCCEEDED" || request.status === "FAILED") throw new ValidationError(`This refund is already settled (${request.status === "SUCCEEDED" ? "refunded" : "not refunded"})`);
  if (!gatewayRefundNeedsCheck(request)) throw new ConflictError("This refund is being sent to the gateway now; wait for its answer");
  return request;
}

/**
 * Ask the gateway again about a refund it did not confirm — only for a provider that guarantees a repeated key is the
 * same refund (PaymentProvider.refundIdempotent). Others are settled by hand (resolveGatewayRefund): asking twice could
 * refund twice.
 */
export async function retryGatewayRefund(ctx: AccessContext, id: string, db: PrismaClient = prisma) {
  const claimed = await runInTx(db, async (tx) => {
    const request = await claimForCheck(tx, ctx, id);
    if (!getPaymentProvider(request.provider).refundIdempotent) throw new ValidationError(`${request.provider} does not guarantee that a repeated refund is not paid twice. Check the refund in the gateway's records and settle it by hand.`);
    const now = new Date();
    const moved = await tx.gatewayRefund.updateMany({ where: { organizationId: ctx.organizationId, id, status: request.status, attemptedAt: request.attemptedAt }, data: { status: "PENDING", attempts: { increment: 1 }, attemptedAt: now } });
    if (moved.count !== 1) throw new ConflictError("Someone else is checking this refund; refresh");
    await writeAudit(tx, ctx, { action: "REFUND", entityType: "GatewayRefund", entityId: id, outletId: request.outletId, after: { stage: "RETRIED", attempt: request.attempts + 1 } });
    return { ...request, status: "PENDING", attempts: request.attempts + 1, attemptedAt: now };
  });
  return sendGatewayRefund(ctx, claimed, db);
}

const resolveSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("REFUNDED"), providerRef: z.string().trim().min(3, "Enter the gateway's refund reference").max(100), note: z.string().trim().min(5, "Say what you checked").max(500) }).strict(),
  z.object({ outcome: z.literal("NOT_REFUNDED"), note: z.string().trim().min(5, "Say what you checked").max(500) }).strict(),
]);

/**
 * Settle a refund the gateway did not confirm, from what the gateway's own records (dashboard, statement) show:
 * REFUNDED with the gateway's refund reference writes the books as for any refund; NOT_REFUNDED closes it with nothing
 * moved and frees the amount. Who settled it, when and what they checked are kept; the original reason is never changed.
 */
export async function resolveGatewayRefund(ctx: AccessContext, id: string, input: z.input<typeof resolveSchema>, db: PrismaClient = prisma) {
  const data = resolveSchema.parse(input);
  const first = await db.gatewayRefund.findUnique({ where: { id }, select: { paymentId: true } });
  if (!first) throw new NotFoundError("Refund request not found");
  return serialByOutlet(db, first.paymentId, () => runInTx(db, async (tx) => {
    const request = await claimForCheck(tx, ctx, id);
    const resolution = { resolvedById: ctx.userId === "system" ? null : ctx.userId, resolvedAt: new Date(), resolutionNote: data.note };
    let result: { refund: unknown; payment: unknown; duplicate: boolean } | null = null;
    if (data.outcome === "REFUNDED") {
      result = await recordRefundTx(tx, ctx, request.paymentId, { amount: num(request.amount), reason: request.reason, idempotencyKey: request.idempotencyKey ?? undefined }, { providerRef: data.providerRef, gatewayRefundId: id });
      await tx.gatewayRefund.update({ where: { organizationId: ctx.organizationId, id }, data: resolution });
    } else {
      await tx.gatewayRefund.update({ where: { organizationId: ctx.organizationId, id }, data: { status: "FAILED", ...resolution } });
    }
    await writeAudit(tx, ctx, { action: "REFUND", entityType: "GatewayRefund", entityId: id, outletId: request.outletId, before: { status: request.status }, after: { stage: "SETTLED_BY_HAND", outcome: data.outcome, providerRef: data.outcome === "REFUNDED" ? data.providerRef : null, note: data.note } });
    return { request: await tx.gatewayRefund.findUniqueOrThrow({ where: { organizationId: ctx.organizationId, id } }), ...(result ?? {}) };
  }));
}

/** Gateway refund requests at an outlet: those needing a check first, then the latest answered ones. */
export async function listGatewayRefunds(ctx: AccessContext, input: { outletId?: unknown; take?: unknown }, db: PrismaClient = prisma) {
  const f = z.object({ outletId: z.string().min(1), take: z.coerce.number().int().min(1).max(100).default(50) }).parse(input);
  assertCan(ctx, "finance.view", f.outletId);
  const rows = await db.gatewayRefund.findMany({ where: { organizationId: ctx.organizationId, outletId: f.outletId }, orderBy: { createdAt: "desc" }, take: f.take });
  const now = Date.now();
  const users = await db.user.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.flatMap((r) => [r.actorId, r.resolvedById]).filter((x): x is string => !!x))] } }, select: { id: true, name: true } });
  const name = new Map(users.map((u) => [u.id, u.name]));
  const view = rows.map((r) => ({
    id: r.id, paymentId: r.paymentId, provider: r.provider, amount: num(r.amount), reason: r.reason, status: r.status, needsCheck: gatewayRefundNeedsCheck(r, now),
    providerRef: r.providerRef, lastError: r.lastError, attempts: r.attempts, createdAt: r.createdAt, attemptedAt: r.attemptedAt,
    requestedBy: r.actorId ? name.get(r.actorId) ?? null : null, resolvedBy: r.resolvedById ? name.get(r.resolvedById) ?? null : null, resolvedAt: r.resolvedAt, resolutionNote: r.resolutionNote,
    canRetry: gatewayRefundNeedsCheck(r, now) && !!safeProvider(r.provider)?.refundIdempotent,
  }));
  return view.sort((a, b) => Number(b.needsCheck) - Number(a.needsCheck));
}

function safeProvider(name: string): PaymentProvider | null {
  try {
    return getPaymentProvider(name);
  } catch {
    return null;
  }
}
