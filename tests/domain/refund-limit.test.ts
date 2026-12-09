/** Owner decision 2026-12-01: refunds above the Owner's limit are made by the Owner; no limit until the Owner sets one. */
import { describe, it, expect, beforeAll } from "vitest";
import { ZodError } from "zod";
import { prisma } from "@/server/db/client";
import { refundPayment } from "@/server/services/payment";
import { getDiscountPolicy, updateDiscountPolicy } from "@/server/services/orderDiscountPolicy";
import { ForbiddenError } from "@/server/db/scope";
import { makeEnv, paidOrder, uniq, type Env } from "./growthSupport";

let env: Env;
const payment = async (amount: number) => {
  const { orderId } = await paidOrder(env, env.outletA, undefined, amount);
  return (await prisma.payment.findFirstOrThrow({ where: { orderId } })).id;
};
const policy = (refundLimit: number | null) => updateDiscountPolicy(env.owner, { enforced: true, cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100, refundLimit });

beforeAll(async () => {
  env = await makeEnv("Rfl");
});

describe("refund limit", () => {
  it("is off until the Owner sets it", async () => {
    expect((await getDiscountPolicy(env.owner)).refundLimit).toBeNull();
    await refundPayment(env.manager, await payment(900), { amount: 900, reason: "wrong order", idempotencyKey: uniq() } as never);
  });

  it("above the limit only the Owner refunds; at or below it the manager may", async () => {
    await policy(500);
    expect((await getDiscountPolicy(env.owner)).refundLimit).toBe(500);
    const big = await payment(800);
    await expect(refundPayment(env.manager, big, { amount: 600, reason: "cold food", idempotencyKey: uniq() } as never)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await prisma.refund.count({ where: { paymentId: big } })).toBe(0);
    await refundPayment(env.manager, big, { amount: 500, reason: "cold food", idempotencyKey: uniq() } as never);
    await refundPayment(env.owner, await payment(800), { amount: 800, reason: "owner refund", idempotencyKey: uniq() } as never);
  });

  it("only the Owner changes it, and it must be a positive amount", async () => {
    await expect(updateDiscountPolicy(env.manager, { enforced: true, cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100, refundLimit: null })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(policy(0)).rejects.toBeInstanceOf(ZodError);
    await policy(null);
    expect((await getDiscountPolicy(env.owner)).refundLimit).toBeNull();
  });
});
