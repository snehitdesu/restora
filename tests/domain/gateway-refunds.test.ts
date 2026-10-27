/**
 * Gateway refunds (production hardening, Batch 1.1 / 1.2): the gateway is never asked with a database transaction
 * open; the request is recorded first; only a confirmed success writes the books; a refusal frees the amount; a lost
 * answer (timeout, crash) is UNKNOWN — never assumed, never re-sent to a gateway that does not dedupe refunds — and is
 * settled from the gateway's records. Every refund needs a reason.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ConflictError, ForbiddenError, ValidationError } from "@/server/db/scope";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { createPayment, verifyPayment, refundPayment, retryGatewayRefund, resolveGatewayRefund, listGatewayRefunds, GATEWAY_REFUND_CALL_DEADLINE_MS } from "@/server/services/payment";
import { runInTx } from "@/server/services/_workflow";
import { receiveWebhook } from "@/server/services/webhooks";
import { IntegrationError } from "@/integrations/http";
import { signPaymentPayload, type RefundRequest } from "@/integrations/payment";
import { bindWebhook } from "./webhookBinding";
import { findFinancialViolations } from "@/server/services/financialIntegrity";

/** The "mock" gateway with a scripted refund answer and a switchable idempotency guarantee. */
const gw = vi.hoisted(() => ({
  answer: null as null | ((input: RefundRequest) => Promise<{ refundRef: string }>),
  idempotent: true,
  calls: [] as RefundRequest[],
}));
vi.mock("@/integrations/payment", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/integrations/payment")>();
  return {
    ...real,
    getPaymentProvider: (name?: string) => {
      const p = real.getPaymentProvider(name);
      if (name !== "mock") return p;
      return Object.assign(Object.create(Object.getPrototypeOf(p)), p, {
        refundIdempotent: gw.idempotent,
        refund: async (input: RefundRequest) => {
          gw.calls.push(input);
          return gw.answer ? gw.answer(input) : real.getPaymentProvider("mock").refund!(input);
        },
      });
    },
  };
});

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, ctx: AccessContext, cashier: AccessContext;
let seq = 0;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Gateway refunds ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `GR${RUN}`, name: "GR" } })).id;
  ctx = systemContext(orgId, [outletId]);
  cashier = { userId: `cashier-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: ["CASHIER"], outletRoles: { [outletId]: ["CASHIER"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
  await bindWebhook({ kind: "PAYMENT", provider: "mock", organizationId: orgId, externalRef: `acct-${orgId}` });
});
afterAll(async () => { await prisma.$disconnect(); });
beforeEach(() => { gw.answer = null; gw.idempotent = true; gw.calls = []; });

async function gatewayPayment(amount = 1000) {
  const ref = `gr-${RUN}-${++seq}`;
  const o = await createOrder(ctx, { outletId });
  await addOrderItem(ctx, o.id, { name: "Online order", qty: 1, unitPrice: amount });
  const p = await createPayment(ctx, o.id, { method: "UPI", amount, provider: "mock", providerRef: ref });
  await verifyPayment(ctx, p.id);
  return { ...p, ref };
}
const key = (n: string) => `grk-${RUN}-${n}`;
const timeout = () => Promise.reject(new IntegrationError("TIMEOUT", "Provider did not answer in time", true));
const requestOf = (paymentId: string) => prisma.gatewayRefund.findFirstOrThrow({ where: { paymentId }, orderBy: { createdAt: "desc" } });
const refundEvent = (paymentRef: string, refundRef: string, amount: number) => {
  const raw = JSON.stringify({ accountId: `acct-${orgId}`, eventId: `ev-${refundRef}`, event: "refund.processed", providerRef: paymentRef, refundRef, amount });
  return receiveWebhook({ kind: "PAYMENT", provider: "mock", rawBody: raw, signature: signPaymentPayload(raw) });
};

describe("gateway refund lifecycle", () => {
  it("asks the gateway with no transaction open, then records the refund and links the request", async () => {
    const p = await gatewayPayment();
    let writeDuringCall: "done" | "blocked" = "blocked";
    gw.answer = async (input) => {
      // If the refund held a write transaction (SQLite: the single write lock) this write could not finish.
      await Promise.race([
        runInTx(prisma, (tx) => tx.organization.update({ where: { id: orgId }, data: { legalName: `during-${input.idempotencyKey}` } })).then(() => { writeDuringCall = "done"; }),
        new Promise((r) => setTimeout(r, 3000)),
      ]);
      return { refundRef: `rf-ok-${RUN}` };
    };
    const { refund, payment, duplicate } = await refundPayment(ctx, p.id, { amount: 200, reason: "Wrong dish served", idempotencyKey: key("ok") });
    expect(writeDuringCall).toBe("done");
    expect(duplicate).toBe(false);
    expect(refund).toMatchObject({ providerRef: `rf-ok-${RUN}`, reason: "Wrong dish served" });
    expect(payment.status).toBe("PARTIAL");
    expect(gw.calls).toHaveLength(1);
    expect(gw.calls[0]).toMatchObject({ providerRef: p.ref, amount: 200, idempotencyKey: key("ok") });
    expect(await requestOf(p.id)).toMatchObject({ status: "SUCCEEDED", refundId: refund.id, providerRef: `rf-ok-${RUN}`, reason: "Wrong dish served" });
    // A retried submit returns the same refund without asking the gateway again; the webhook is recognized.
    expect((await refundPayment(ctx, p.id, { amount: 200, reason: "Wrong dish served", idempotencyKey: key("ok") })).duplicate).toBe(true);
    expect((await refundEvent(p.ref, `rf-ok-${RUN}`, 200)).status).toBe("DUPLICATE");
    expect(gw.calls).toHaveLength(1);
    expect(await prisma.refund.count({ where: { paymentId: p.id } })).toBe(1);
  });

  it("a timeout is UNKNOWN: nothing booked, the amount stays held, nothing is re-sent, staff are alerted", async () => {
    const p = await gatewayPayment();
    gw.answer = timeout;
    await expect(refundPayment(ctx, p.id, { amount: 300, reason: "Guest complaint", idempotencyKey: key("to") })).rejects.toThrow(ConflictError);
    const request = await requestOf(p.id);
    expect(request).toMatchObject({ status: "UNKNOWN", refundId: null, lastError: "Provider did not answer in time" });
    expect(await prisma.refund.count({ where: { paymentId: p.id } })).toBe(0);
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("SUCCESS");
    expect(await prisma.anomaly.count({ where: { organizationId: orgId, type: "RECONCILIATION_MISMATCH", entityId: request.id } })).toBe(1);
    // The same submit again: refused without calling the gateway. A new refund on the payment: refused until settled.
    await expect(refundPayment(ctx, p.id, { amount: 300, reason: "Guest complaint", idempotencyKey: key("to") })).rejects.toThrow(/not confirmed this refund/);
    await expect(refundPayment(ctx, p.id, { amount: 100, reason: "Guest complaint", idempotencyKey: key("to2") })).rejects.toThrow(/was not confirmed by the gateway/);
    expect(gw.calls).toHaveLength(1);
    const listed = await listGatewayRefunds(ctx, { outletId });
    expect(listed.find((r) => r.id === request.id)).toMatchObject({ needsCheck: true, canRetry: true, amount: 300, reason: "Guest complaint" });
  });

  it("a definite refusal is FAILED: nothing booked and the amount is free again", async () => {
    const p = await gatewayPayment();
    gw.answer = () => Promise.reject(new IntegrationError("REJECTED", "Gateway refused the request (400): refund window closed", false, 400));
    await expect(refundPayment(ctx, p.id, { amount: 1000, reason: "Order cancelled", idempotencyKey: key("rej") })).rejects.toThrow(ValidationError);
    expect(await requestOf(p.id)).toMatchObject({ status: "FAILED" });
    await expect(refundPayment(ctx, p.id, { amount: 1000, reason: "Order cancelled", idempotencyKey: key("rej") })).rejects.toThrow(/refused this refund/);
    gw.answer = null;
    const { refund } = await refundPayment(ctx, p.id, { amount: 1000, reason: "Order cancelled", idempotencyKey: key("rej2") });
    expect(Number(refund.amount)).toBe(1000);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: p.orderId } })).status).toBe("REFUNDED");
  });

  it("a gateway webhook settles the unconfirmed request it answers, keeping the staff reason", async () => {
    const p = await gatewayPayment();
    gw.answer = timeout;
    await expect(refundPayment(ctx, p.id, { amount: 250, reason: "Cold food", idempotencyKey: key("wh") })).rejects.toThrow(ConflictError);
    expect((await refundEvent(p.ref, `rf-wh-${RUN}`, 250)).status).toBe("PROCESSED");
    const request = await requestOf(p.id);
    expect(request.status).toBe("SUCCEEDED");
    const refund = await prisma.refund.findUniqueOrThrow({ where: { id: request.refundId! } });
    expect(refund).toMatchObject({ providerRef: `rf-wh-${RUN}`, reason: "Cold food" });
  });

  it("retry re-sends the same key only to a gateway that dedupes refunds", async () => {
    const p = await gatewayPayment();
    gw.answer = timeout;
    await expect(refundPayment(ctx, p.id, { amount: 400, reason: "Overcharged", idempotencyKey: key("rt") })).rejects.toThrow(ConflictError);
    const request = await requestOf(p.id);
    gw.idempotent = false;
    await expect(retryGatewayRefund(ctx, request.id)).rejects.toThrow(/does not guarantee/);
    expect(gw.calls).toHaveLength(1);
    gw.idempotent = true;
    gw.answer = async () => ({ refundRef: `rf-rt-${RUN}` });
    const res = await retryGatewayRefund(ctx, request.id);
    expect(res.refund).toMatchObject({ providerRef: `rf-rt-${RUN}` });
    expect(gw.calls.map((c) => c.idempotencyKey)).toEqual([key("rt"), key("rt")]);
    expect(await requestOf(p.id)).toMatchObject({ status: "SUCCEEDED", attempts: 2 });
    await expect(retryGatewayRefund(ctx, request.id)).rejects.toThrow(/already settled/);
  });

  it("a request cut off mid-call (crash) is settled by hand from the gateway's records", async () => {
    const p = await gatewayPayment();
    // The state a crash between the gateway's success and the local write leaves: PENDING, past the call deadline.
    const stale = await prisma.gatewayRefund.create({ data: { organizationId: orgId, outletId, paymentId: p.id, provider: "mock", amount: 600, reason: "Double charge", gatewayKey: key("crash"), status: "PENDING", attempts: 1, attemptedAt: new Date(Date.now() - GATEWAY_REFUND_CALL_DEADLINE_MS - 1000) } });
    const fresh = await prisma.gatewayRefund.create({ data: { organizationId: orgId, outletId, paymentId: (await gatewayPayment()).id, provider: "mock", amount: 10, reason: "In flight", gatewayKey: key("fresh"), status: "PENDING", attempts: 1, attemptedAt: new Date() } });
    await expect(resolveGatewayRefund(ctx, fresh.id, { outcome: "NOT_REFUNDED", note: "Checked dashboard" })).rejects.toThrow(/being sent to the gateway now/);
    await expect(resolveGatewayRefund(cashier, stale.id, { outcome: "NOT_REFUNDED", note: "Checked dashboard" })).rejects.toThrow(ForbiddenError);
    await expect(resolveGatewayRefund(ctx, stale.id, { outcome: "REFUNDED", providerRef: "rf", note: "x" } as never)).rejects.toThrow(ZodError);
    // The reservation holds the amount until it is settled: 600 of 1000 is not free.
    await expect(refundPayment(ctx, p.id, { amount: 500, reason: "Another", idempotencyKey: key("blocked") })).rejects.toThrow(ConflictError);
    const settled = await resolveGatewayRefund(ctx, stale.id, { outcome: "REFUNDED", providerRef: `rf-crash-${RUN}`, note: "Dashboard shows refund processed 10:42" });
    expect(settled.request).toMatchObject({ status: "SUCCEEDED", resolutionNote: "Dashboard shows refund processed 10:42", reason: "Double charge" });
    expect(await prisma.refund.findFirstOrThrow({ where: { paymentId: p.id } })).toMatchObject({ providerRef: `rf-crash-${RUN}`, reason: "Double charge" });
    expect((await refundEvent(p.ref, `rf-crash-${RUN}`, 600)).status).toBe("DUPLICATE");
    expect(await prisma.auditLog.count({ where: { entityType: "GatewayRefund", entityId: stale.id } })).toBe(1);
    await expect(resolveGatewayRefund(ctx, stale.id, { outcome: "NOT_REFUNDED", note: "Changed my mind" })).rejects.toThrow(/already settled/);
  });

  it("NOT_REFUNDED closes the request with nothing moved and frees the amount", async () => {
    const p = await gatewayPayment(500);
    gw.answer = timeout;
    await expect(refundPayment(ctx, p.id, { amount: 500, reason: "Guest left", idempotencyKey: key("nr") })).rejects.toThrow(ConflictError);
    const request = await requestOf(p.id);
    await resolveGatewayRefund(ctx, request.id, { outcome: "NOT_REFUNDED", note: "Not on the gateway statement" });
    expect(await requestOf(p.id)).toMatchObject({ status: "FAILED", resolutionNote: "Not on the gateway statement" });
    expect(await prisma.refund.count({ where: { paymentId: p.id } })).toBe(0);
    gw.answer = null;
    await refundPayment(ctx, p.id, { amount: 500, reason: "Guest left", idempotencyKey: key("nr2") });
    expect((await prisma.payment.findUniqueOrThrow({ where: { id: p.id } })).status).toBe("REFUNDED");
  });

  it("concurrent refunds of one payment never exceed it", async () => {
    const p = await gatewayPayment(1000);
    gw.answer = async (input) => { await new Promise((r) => setTimeout(r, 50)); return { refundRef: `rf-cc-${input.idempotencyKey}` }; };
    const results = await Promise.allSettled([1, 2, 3].map((i) => refundPayment(ctx, p.id, { amount: 600, reason: "Concurrent test", idempotencyKey: key(`cc${i}`) })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refunded = (await prisma.refund.findMany({ where: { paymentId: p.id } })).reduce((a, r) => a + Number(r.amount), 0);
    expect(refunded).toBe(600);
    expect(gw.calls).toHaveLength(1);
  });
});

describe("refund reasons", () => {
  it("are required, trimmed and at least 3 characters, for counter and gateway refunds alike", async () => {
    const o = await createOrder(ctx, { outletId });
    await addOrderItem(ctx, o.id, { name: "Tea", qty: 1, unitPrice: 100 });
    const cash = await createPayment(ctx, o.id, { method: "CASH", amount: 100 });
    await verifyPayment(ctx, cash.id);
    const gateway = await gatewayPayment();
    for (const id of [cash.id, gateway.id]) {
      await expect(refundPayment(ctx, id, { amount: 10 } as never)).rejects.toThrow(ZodError);
      await expect(refundPayment(ctx, id, { amount: 10, reason: "   " })).rejects.toThrow(ZodError);
      await expect(refundPayment(ctx, id, { amount: 10, reason: "ok" })).rejects.toThrow(ZodError);
      await expect(refundPayment(ctx, id, { amount: 10, reason: "x".repeat(501) })).rejects.toThrow(ZodError);
    }
    expect(gw.calls).toHaveLength(0);
    const { refund } = await refundPayment(ctx, cash.id, { amount: 10, reason: "  Spilled drink  " });
    expect(refund.reason).toBe("Spilled drink");
    // Who refunded and why is in the audit trail.
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "Payment", entityId: cash.id, action: "REFUND" } });
    expect(JSON.parse(audit.after as string)).toMatchObject({ reason: "Spilled drink", refundId: refund.id });
  });

  it("a cashier cannot refund, by any path", async () => {
    const p = await gatewayPayment();
    await expect(refundPayment(cashier, p.id, { amount: 10, reason: "Not allowed" })).rejects.toThrow(ForbiddenError);
    expect(gw.calls).toHaveLength(0);
    expect(await prisma.gatewayRefund.count({ where: { paymentId: p.id } })).toBe(0);
  });
});

describe("financial integrity with gateway refund requests", () => {
  it("every state produced above reads as healthy; a succeeded request without its refund row is caught", async () => {
    expect(await findFinancialViolations(prisma, { organizationId: orgId })).toEqual([]);
    const p = await gatewayPayment(300);
    await prisma.gatewayRefund.create({ data: { organizationId: orgId, outletId, paymentId: p.id, provider: "mock", amount: 100, reason: "Written behind the service", gatewayKey: key("bad"), status: "SUCCEEDED", refundId: "missing" } });
    await prisma.gatewayRefund.create({ data: { organizationId: orgId, outletId, paymentId: p.id, provider: "mock", amount: 301, reason: "Written behind the service", gatewayKey: key("bad2"), status: "UNKNOWN" } });
    const found = await findFinancialViolations(prisma, { organizationId: orgId, orderIds: [p.orderId] });
    expect(found.map((v) => v.kind).sort()).toEqual(["gateway_refund_overheld", "gateway_refund_unlinked"]);
  });
});

describe("tenant and outlet boundaries of the refund-check endpoints (hardening 3.2)", () => {
  it("another organization, or staff of another outlet, can neither list, retry nor settle a request", async () => {
    const p = await gatewayPayment();
    gw.answer = timeout;
    await expect(refundPayment(ctx, p.id, { amount: 50, reason: "Boundary test", idempotencyKey: key("tenant") })).rejects.toThrow(ConflictError);
    const request = await requestOf(p.id);
    const otherOrg = (await prisma.organization.create({ data: { name: `Other ${RUN}` } })).id;
    const otherOutlet = (await prisma.outlet.create({ data: { organizationId: otherOrg, code: `OT${RUN}`, name: "Other" } })).id;
    const outsider: AccessContext = { userId: `owner-other-${RUN}`, organizationId: otherOrg, outletIds: [otherOutlet], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };
    const sisterOutlet = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SO${RUN}`, name: "Sister" } })).id;
    const sisterManager: AccessContext = { userId: `mgr-sister-${RUN}`, organizationId: orgId, outletIds: [sisterOutlet], roles: ["MANAGER"], outletRoles: { [sisterOutlet]: ["MANAGER"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
    expect((await listGatewayRefunds(outsider, { outletId: otherOutlet })).map((r) => r.id)).not.toContain(request.id);
    expect(await listGatewayRefunds(outsider, { outletId })).toEqual([]); // org-scoped: another tenant sees nothing
    await expect(listGatewayRefunds(sisterManager, { outletId })).rejects.toThrow(ForbiddenError);
    await expect(resolveGatewayRefund(outsider, request.id, { outcome: "NOT_REFUNDED", note: "Not mine to settle" })).rejects.toThrow(/not found/);
    await expect(retryGatewayRefund(outsider, request.id)).rejects.toThrow(/not found/);
    await expect(resolveGatewayRefund(sisterManager, request.id, { outcome: "NOT_REFUNDED", note: "Wrong outlet here" })).rejects.toThrow(ForbiddenError);
    expect((await requestOf(p.id)).status).toBe("UNKNOWN");
  });
});
