/**
 * V6 increment 13: growth benefits are reversed exactly once when the order stops standing (full refund), also when
 * the order was paid in several parts and the last refunds race each other, and never on a partial refund.
 * Policy (current, recorded in docs/v6/RESTORA_V6_EXECUTION_TRACKER.md, decision D-4): points earned on an order that is
 * later PARTLY refunded are kept; a FULL refund reverses the order's earn, its referral reward and its coupon use.
 *
 *  G1 two parts of one order fully refunded at the same moment: one loyalty reversal, one referral clawback (the
 *     coupon release on a full refund is covered by growth-coupons K5); balances are exact
 *  G2 a replayed refund (same Idempotency-Key) and a repeated full refund do not reverse again
 *  G3 a partial refund keeps the order PAID and its benefits; refunding the rest then reverses once
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { createPayment, verifyPayment, refundPayment } from "@/server/services/payment";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { saveGrowthSettings } from "@/server/services/growthSettings";
import { attachReferral, getOrCreateReferralCode } from "@/server/services/referrals";
import { loyaltyBalance } from "@/server/services/loyalty";
import { makeEnv, guest, type Env, uniq } from "./growthSupport";

let env: Env;
beforeAll(async () => {
  env = await makeEnv("Grv");
  await saveGrowthSettings(env.manager, { referralEnabled: true, referrerPoints: 100, refereePoints: 50, referralMinOrderValue: 300, referralMonthlyCap: 5 });
});
afterAll(async () => {
  await prisma.$disconnect();
});

/** An order for `customerId` paid in two parts of `a` and `b` (no tax). */
async function paidInTwo(customerId: string, a: number, b: number) {
  const o = await createOrder(env.owner, { outletId: env.outletA, customerId, channel: "TAKEAWAY" });
  await addOrderItem(env.owner, o.id, { name: "Meal", qty: 1, unitPrice: a + b, taxPct: 0 });
  const p1 = await createPayment(env.owner, o.id, { method: "UPI", amount: a });
  await verifyPayment(env.owner, p1.id);
  const p2 = await createPayment(env.owner, o.id, { method: "CASH", amount: b });
  await verifyPayment(env.owner, p2.id);
  await settleAfterCommit();
  return { orderId: o.id, p1: p1.id, p2: p2.id };
}
const reversals = (orderId: string) => prisma.loyaltyTransaction.count({ where: { orderId, type: "ADJUST" } });

describe("growth reversal (increment 13)", () => {
  it("G1 two parts fully refunded at the same moment: loyalty and the referral reward are each reversed exactly once", async () => {
    const referrer = await guest(env, `Ref ${uniq()}`);
    const { code } = await getOrCreateReferralCode(env.cashier, referrer.id);
    const friend = await guest(env, `Fr ${uniq()}`);
    await attachReferral(env.cashier, friend.id, code);
    const { orderId, p1, p2 } = await paidInTwo(friend.id, 300, 200);
    expect(await prisma.referral.findFirstOrThrow({ where: { referredCustomerId: friend.id } })).toMatchObject({ status: "REWARDED" });
    const before = { referrer: await loyaltyBalance(prisma, env.owner, referrer.id), friend: await loyaltyBalance(prisma, env.owner, friend.id) };
    expect(before.referrer).toBe(100);
    expect(before.friend).toBeGreaterThan(50);

    const results = await Promise.allSettled([
      refundPayment(env.owner, p1, { amount: 300, reason: "race A" } as never),
      refundPayment(env.owner, p2, { amount: 200, reason: "race B" } as never),
    ]);
    // Both refunds are legitimate; on PostgreSQL one may be retried internally, never lost.
    for (const r of results) expect(r.status, String((r as PromiseRejectedResult).reason)).toBe("fulfilled");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("REFUNDED");
    expect(await reversals(orderId)).toBe(1);
    expect((await prisma.referral.findFirstOrThrow({ where: { referredCustomerId: friend.id } })).status).toBe("REJECTED");
    expect(await loyaltyBalance(prisma, env.owner, referrer.id)).toBe(0);
    expect(await loyaltyBalance(prisma, env.owner, friend.id)).toBe(0);
  });

  it("G2 replaying the refund or refunding again never reverses twice", async () => {
    const g = await guest(env, `Rep ${uniq()}`);
    const { orderId, p1, p2 } = await paidInTwo(g.id, 250, 250);
    await refundPayment(env.owner, p1, { amount: 250, reason: "first" } as never);
    const key = `rev-${uniq()}`;
    await refundPayment(env.owner, p2, { amount: 250, reason: "second", idempotencyKey: key } as never);
    await refundPayment(env.owner, p2, { amount: 250, reason: "second", idempotencyKey: key } as never); // replay
    await expect(refundPayment(env.owner, p2, { amount: 1, reason: "more" } as never)).rejects.toThrow();
    expect(await reversals(orderId)).toBe(1);
    expect(await loyaltyBalance(prisma, env.owner, g.id)).toBe(0);
    expect(await prisma.refund.count({ where: { paymentId: p2 } })).toBe(1);
  });

  it("G3 a partial refund keeps the order PAID and its points; refunding the rest reverses once", async () => {
    const g = await guest(env, `Part ${uniq()}`);
    const { orderId, p1, p2 } = await paidInTwo(g.id, 400, 100);
    const earned = await loyaltyBalance(prisma, env.owner, g.id);
    expect(earned).toBeGreaterThan(0);
    await refundPayment(env.owner, p2, { amount: 100, reason: "one dish" } as never);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("PAID");
    expect(await loyaltyBalance(prisma, env.owner, g.id)).toBe(earned); // policy D-4: kept on a partial refund
    expect(await reversals(orderId)).toBe(0);
    await refundPayment(env.owner, p1, { amount: 400, reason: "rest" } as never);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("REFUNDED");
    expect(await reversals(orderId)).toBe(1);
    expect(await loyaltyBalance(prisma, env.owner, g.id)).toBe(0);
  });
});
