/**
 * V6 increment 7 (payment hardening): many tills racing on ONE order, on the real services (SQLite and PostgreSQL;
 * PostgreSQL runs SERIALIZABLE with retries). tests/domain/payment-balance.test.ts covers two or three actors; here the
 * race is wider and mixes the steps a real counter does (create + confirm at once):
 *  - 8 cashiers each take the whole bill with a different method at the same moment: exactly one payment succeeds,
 *    the order settles once, the money collected equals the bill, every loser is a clean refusal (ValidationError);
 *  - 4 guests pay their split shares at the same moment: the shares that succeed never exceed the bill, and paying
 *    what is left afterwards settles it exactly;
 *  - after a part payment, 5 tills take "the rest" at once: one succeeds, the bill is exactly paid.
 * Money is compared in exact decimals (domain/money D), never floats.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ValidationError, ConflictError } from "@/server/db/scope";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { createPayment, verifyPayment, getNextShare } from "@/server/services/payment";
import { D } from "@/domain/money";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, ctx: AccessContext;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Pay race ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PR${RUN}`, name: "PR" } })).id;
  ctx = systemContext(orgId, [outletId]);
});

afterAll(async () => {
  await prisma.$disconnect();
});

async function order(total: string) {
  const o = await createOrder(ctx, { outletId });
  await addOrderItem(ctx, o.id, { name: "Family thali", qty: 1, unitPrice: Number(total) });
  const saved = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
  expect(D(saved.total).toFixed(2)).toBe(D(total).toFixed(2));
  return saved;
}
async function collected(orderId: string) {
  const rows = await prisma.payment.findMany({ where: { orderId, status: { in: ["SUCCESS", "PARTIAL"] } }, select: { amount: true } });
  return rows.reduce((a, r) => a.plus(D(r.amount)), D(0));
}
/** A till: create the payment and confirm it straight away. */
const till = (orderId: string, method: string, amount: string) => createPayment(ctx, orderId, { method, amount: Number(amount) } as never).then((p) => verifyPayment(ctx, p.id));
const refusal = (e: unknown) => e instanceof ValidationError || e instanceof ConflictError;

describe("tills racing on one order (increment 7)", () => {
  it("8 cashiers take the whole bill at once: one payment, one settlement, collected = bill", async () => {
    const o = await order("1234.56");
    const methods = ["CASH", "UPI", "CARD", "CASH", "UPI", "CARD", "CASH", "UPI"];
    const results = await Promise.allSettled(methods.map((m) => till(o.id, m, "1234.56")));
    const ok = results.filter((r) => r.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof verifyPayment>>>[];
    expect(ok).toHaveLength(1);
    expect(ok[0].value.orderSettled).toBe(true);
    for (const r of results) if (r.status === "rejected") expect(refusal(r.reason), String(r.reason)).toBe(true);
    expect((await collected(o.id)).toFixed(2)).toBe("1234.56");
    expect(await prisma.payment.count({ where: { orderId: o.id, status: "SUCCESS" } })).toBe(1);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PAID");
    expect(await prisma.auditLog.count({ where: { entityType: "Payment", action: "PAYMENT", entityId: { in: (await prisma.payment.findMany({ where: { orderId: o.id }, select: { id: true } })).map((p) => p.id) } } })).toBe(1);
  });

  it("4 guests pay their split shares at once: never more than the bill; the rest settles it exactly", async () => {
    const o = await order("1000.03");
    const shares = await Promise.all([0, 1, 2, 3].map(() => getNextShare(ctx, o.id, { count: 4 })));
    const results = await Promise.allSettled(shares.map((s, i) => till(o.id, i % 2 ? "UPI" : "CASH", String((s as { amount: string }).amount))));
    for (const r of results) if (r.status === "rejected") expect(refusal(r.reason), String(r.reason)).toBe(true);
    const after = await collected(o.id);
    expect(after.lte(D("1000.03"))).toBe(true);
    const left = D("1000.03").minus(after);
    if (left.gt(0)) await till(o.id, "CASH", left.toFixed(2));
    expect((await collected(o.id)).toFixed(2)).toBe("1000.03");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PAID");
  });

  it("after a part payment, 5 tills take the rest at once: one succeeds and the bill is exactly paid", async () => {
    const o = await order("799.99");
    await till(o.id, "CASH", "300.00");
    const results = await Promise.allSettled([0, 1, 2, 3, 4].map((i) => till(o.id, ["CASH", "UPI", "CARD"][i % 3], "499.99")));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results) if (r.status === "rejected") expect(refusal(r.reason), String(r.reason)).toBe(true);
    expect((await collected(o.id)).toFixed(2)).toBe("799.99");
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).toBe("PAID");
  });
});
