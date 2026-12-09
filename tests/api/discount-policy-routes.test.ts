/** Staff discount limits over HTTP: a direct request is held to the same limits as the POS, and staff cannot change them. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { makeEnv, type Env } from "../domain/growthSupport";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import * as Staff from "@/app/api/staff/[[...path]]/route";
import { call, sessionFor } from "./routeSupport";

let env: Env;
const s: Record<string, string> = {};

/** A ₹1,000 bill: ₹600 + ₹400. */
async function bill() {
  const o = await createOrder(env.owner, { outletId: env.outletA });
  const thali = ((await addOrderItem(env.owner, o.id, { name: "Thali", qty: 2, unitPrice: 300 })) as { id: string }).id;
  const lassi = ((await addOrderItem(env.owner, o.id, { name: "Lassi", qty: 4, unitPrice: 100 })) as { id: string }).id;
  return { id: o.id, thali, lassi };
}
const discountOf = async (id: string) => Number((await prisma.order.findUniqueOrThrow({ where: { id } })).discount);

beforeAll(async () => {
  env = await makeEnv("Dpr");
  for (const r of ["CASHIER", "MANAGER", "CAPTAIN"]) s[r] = await sessionFor(env.orgId, r, env.outletA);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("discount limits on the order routes", () => {
  it("POST /:id/discount: cashier up to 5%, manager up to 20%, a captain not at all", async () => {
    const b = await bill();
    expect((await call(Orders, "POST", `${b.id}/discount`, { session: s.CAPTAIN, body: { reason: "CUSTOMER_COMPLAINT", amount: 10 } })).status).toBe(403);
    const over = await call(Orders, "POST", `${b.id}/discount`, { session: s.CASHIER, body: { reason: "CUSTOMER_COMPLAINT", amount: 50.01 } });
    expect(over.status).toBe(403);
    expect(JSON.stringify(over.json)).toMatch(/above your limit of 5%/);
    expect((await call(Orders, "POST", `${b.id}/discount`, { session: s.CASHIER, body: { reason: "CUSTOMER_COMPLAINT", amount: 50 } })).status).toBe(200);
    expect((await call(Orders, "POST", `${b.id}/discount`, { session: s.MANAGER, body: { reason: "CUSTOMER_COMPLAINT", amount: 200.01 } })).status).toBe(403);
    expect((await call(Orders, "POST", `${b.id}/discount`, { session: s.MANAGER, body: { reason: "CUSTOMER_COMPLAINT", amount: 200 } })).status).toBe(200);
    expect(await discountOf(b.id)).toBe(200);
  });

  it("PATCH items/:id: line discounts and quantity cuts are measured with the order discount", async () => {
    const b = await bill();
    expect((await call(Orders, "POST", `${b.id}/discount`, { session: s.CASHIER, body: { reason: "CUSTOMER_COMPLAINT", amount: 30 } })).status).toBe(200);
    expect((await call(Orders, "PATCH", `items/${b.lassi}`, { session: s.CASHIER, body: { discount: 20.01 } })).status).toBe(403);
    expect((await call(Orders, "PATCH", `items/${b.lassi}`, { session: s.CASHIER, body: { discount: 20 } })).status).toBe(200);
    expect((await call(Orders, "PATCH", `items/${b.lassi}`, { session: s.CASHIER, body: { qty: 3 } })).status).toBe(403); // 50 / 900
    expect(Number((await prisma.orderItem.findUniqueOrThrow({ where: { id: b.lassi } })).qty)).toBe(4);
  });

  it("POST /:id/split: a cashier cannot move a discounted line onto its own bill above the limit", async () => {
    const b = await bill();
    expect((await call(Orders, "PATCH", `items/${b.lassi}`, { session: s.CASHIER, body: { discount: 50 } })).status).toBe(200);
    const res = await call(Orders, "POST", `${b.id}/split`, { session: s.CASHIER, body: { lines: [{ orderItemId: b.lassi }] }, headers: { "idempotency-key": `dpr-${Date.now()}` } });
    expect(res.status).toBe(403);
    expect((await prisma.orderItem.findUniqueOrThrow({ where: { id: b.lassi } })).orderId).toBe(b.id);
  });
});

describe("/api/staff/discount-policy", () => {
  it("staff read the policy in force (enabled by default) and their own limit", async () => {
    const cashier = await call(Staff, "GET", `discount-policy?outletId=${env.outletA}`, { session: s.CASHIER });
    expect(cashier.status).toBe(200);
    expect(cashier.json.data).toMatchObject({ enforced: true, cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100, myLimitPct: 5 });
    expect((await call(Staff, "GET", `discount-policy?outletId=${env.outletA}`, { session: s.MANAGER })).json.data.myLimitPct).toBe(20);
    expect((await call(Staff, "GET", `discount-policy?outletId=${env.outletA}`, { session: s.CAPTAIN })).status).toBe(403);
  });

  it("a cashier or a manager cannot change the limits (their own included) or switch them off", async () => {
    for (const who of ["CASHIER", "MANAGER"]) {
      for (const body of [{ enforced: true, cashierMaxPct: 20, managerMaxPct: 100, adminMaxPct: 100 }, { enforced: false, cashierMaxPct: 5, managerMaxPct: 20, adminMaxPct: 100 }]) {
        const res = await call(Staff, "PATCH", "discount-policy", { session: s[who], body });
        expect([401, 403], `${who} ${res.status}`).toContain(res.status);
      }
    }
    expect(await prisma.discountPolicy.count({ where: { organizationId: env.orgId } })).toBe(0);
  });
});
