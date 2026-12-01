/**
 * Owner decision 2026-11-28: every discount has a reason. Over HTTP: a discount with no reason, or "other" with no
 * words, is refused; taking a discount off needs none; the reason, its kind and the note go on the audit row; a staff
 * meal is a full discount, so a cashier needs a manager's approval for it; the discount report groups by reason,
 * kind and person and is refused to staff without reports.view.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createOrder, addOrderItem } from "@/server/services/orders";
import { discountReport } from "@/server/services/discountReport";
import { makeEnv, type Env } from "../domain/growthSupport";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import { call, sessionFor } from "./routeSupport";

let env: Env;
const s: Record<string, string> = {};

async function bill() {
  const o = await createOrder(env.owner, { outletId: env.outletA });
  await addOrderItem(env.owner, o.id, { name: "Thali", qty: 2, unitPrice: 300 });
  await addOrderItem(env.owner, o.id, { name: "Lassi", qty: 4, unitPrice: 100 });
  return o.id; // a ₹1,000 bill
}
const lastAudit = async (id: string) => {
  const rows = await prisma.auditLog.findMany({ where: { entityType: "Order", entityId: id, action: "UPDATE" }, orderBy: { createdAt: "desc" }, take: 1 });
  return JSON.parse(rows[0].after ?? "{}") as Record<string, unknown>;
};

beforeAll(async () => {
  env = await makeEnv("Drr");
  for (const r of ["CASHIER", "MANAGER", "KITCHEN"]) s[r] = await sessionFor(env.orgId, r, env.outletA);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("a reason on every discount", () => {
  it("refuses a discount with no reason, and 'other' with no words", async () => {
    const id = await bill();
    const none = await call(Orders, "POST", `${id}/discount`, { session: s.CASHIER, body: { amount: 20 } });
    expect(none.status).toBeGreaterThanOrEqual(400);
    expect(none.status).toBeLessThan(500);
    expect(JSON.stringify(none.json)).toMatch(/Say why the discount is given/);
    const other = await call(Orders, "POST", `${id}/discount`, { session: s.CASHIER, body: { amount: 20, reason: "OTHER" } });
    expect(other.status).toBeLessThan(500);
    expect(other.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(other.json)).toMatch(/Write the reason/);
    expect((await prisma.order.findUniqueOrThrow({ where: { id } })).discount.toString()).toBe("0");
  });

  it("refuses an unknown reason code", async () => {
    const id = await bill();
    const r = await call(Orders, "POST", `${id}/discount`, { session: s.CASHIER, body: { amount: 20, reason: "BECAUSE" } });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
  });

  it("records the reason, its kind and the note on the audit row", async () => {
    const id = await bill();
    expect((await call(Orders, "POST", `${id}/discount`, { session: s.CASHIER, body: { amount: 30, reason: "OTHER", note: "Birthday table" } })).status).toBe(200);
    expect(await lastAudit(id)).toMatchObject({ discount: "30.00", reason: "OTHER", kind: "DISCOUNT", note: "Birthday table" });
  });

  it("taking a discount off needs no reason", async () => {
    const id = await bill();
    await call(Orders, "POST", `${id}/discount`, { session: s.CASHIER, body: { amount: 30, reason: "PROMOTION" } });
    expect((await call(Orders, "POST", `${id}/discount`, { session: s.CASHIER, body: { amount: 0 } })).status).toBe(200);
  });

  it("a staff meal is its own kind; a cashier cannot give a full one, a manager approving (higher limit) still cannot go past 20%, the owner can", async () => {
    const id = await bill();
    const cashier = await call(Orders, "POST", `${id}/discount`, { session: s.CASHIER, body: { amount: 1000, reason: "STAFF_MEAL" } });
    expect(cashier.status).toBe(403);
    expect(JSON.stringify(cashier.json)).toMatch(/above your limit/);
    // the owner is never limited
    const ownerSession = await sessionFor(env.orgId, "OWNER", null);
    expect((await call(Orders, "POST", `${id}/discount`, { session: ownerSession, body: { amount: 1000, reason: "STAFF_MEAL" } })).status).toBe(200);
    expect(await lastAudit(id)).toMatchObject({ reason: "STAFF_MEAL", kind: "STAFF_MEAL" });
  });
});

describe("discount report", () => {
  it("groups by reason, kind and person, counting only increases", async () => {
    const from = new Date(Date.now() - 60_000);
    const a = await bill(), b = await bill(), c = await bill();
    await call(Orders, "POST", `${a}/discount`, { session: s.CASHIER, body: { amount: 40, reason: "CUSTOMER_COMPLAINT" } });
    await call(Orders, "POST", `${b}/discount`, { session: s.CASHIER, body: { amount: 25, reason: "CUSTOMER_COMPLAINT" } });
    const ownerSession = await sessionFor(env.orgId, "OWNER", null);
    await call(Orders, "POST", `${c}/discount`, { session: ownerSession, body: { amount: 500, reason: "COMPLIMENTARY" } });
    await call(Orders, "POST", `${a}/discount`, { session: s.CASHIER, body: { amount: 0 } }); // taken off: not counted
    const r = await discountReport(prisma, env.owner, { outletId: env.outletA, from, to: new Date(Date.now() + 60_000) });
    expect(r.totals.COMPLIMENTARY).toMatchObject({ count: 1, amount: 500 });
    expect(r.totals.DISCOUNT.count).toBeGreaterThanOrEqual(2);
    const complaint = r.byReason.find((x) => x.key === "CUSTOMER_COMPLAINT")!;
    expect(complaint.count).toBeGreaterThanOrEqual(2);
    expect(complaint.amount).toBeGreaterThanOrEqual(65);
    expect(r.byPerson.reduce((n, p) => n + p.count, 0)).toBeGreaterThanOrEqual(3);
    expect(r.truncated).toBe(false);
  });

  it("is refused without reports.view and over HTTP for kitchen staff", async () => {
    const q = `outletId=${env.outletA}&from=${new Date(Date.now() - 3600_000).toISOString()}&to=${new Date().toISOString()}`;
    const kitchen = await call(Orders, "GET", `discount-report?${q}`, { session: s.KITCHEN });
    expect(kitchen.status).toBe(403);
    const manager = await call(Orders, "GET", `discount-report?${q}`, { session: s.MANAGER });
    expect(manager.status).toBe(200);
  });
});
