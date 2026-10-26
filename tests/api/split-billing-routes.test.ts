/**
 * Split billing over HTTP: the next equal share, paying a share with its Idempotency-Key, declining a counter payment
 * that was not received, a payment's acknowledgment (read and printed), and the split route the desktop POS calls. Who
 * may do each, validation, replays, and tenant isolation.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { makeEnv, type Env } from "../domain/growthSupport";
import * as Payments from "@/app/api/payments/[[...path]]/route";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import * as Print from "@/app/api/print/[[...path]]/route";
import { call, sessionFor } from "./routeSupport";

let env: Env;
let dish: string;
const s: Record<string, string> = {};
let n = 0;
const k = (label: string) => `route-${label}-${Date.now().toString(36)}-${++n}`;
const order = async (qty = 3) => placeOrder(env.owner, { outletId: env.outletA, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dish, qty }] });

beforeAll(async () => {
  env = await makeEnv("Spr");
  dish = (await createMenuItem(env.owner, { name: "Route Bowl", price: 100, taxPct: 0 })).id;
  s.cashier = await sessionFor(env.orgId, "CASHIER", env.outletA);
  s.captain = await sessionFor(env.orgId, "CAPTAIN", env.outletA);
  s.kitchen = await sessionFor(env.orgId, "KITCHEN", env.outletA);
  s.foreign = await sessionFor((await prisma.organization.create({ data: { name: `Other ${Date.now()}` } })).id, "OWNER", null);
  await prisma.printer.create({ data: { organizationId: env.orgId, outletId: env.outletA, name: "Counter", role: "RECEIPT", transport: "SIMULATED", width: 42 } });
});
afterAll(async () => { await prisma.$disconnect(); });

describe("GET /api/payments/next-share", () => {
  it("cashiers read the next share; the kitchen and strangers cannot; a bad count is a 422", async () => {
    const o = await order();
    const r = await call(Payments, "GET", `next-share?orderId=${o.id}&count=3`, { session: s.cashier });
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ index: 1, count: 3, amount: "100.00", outstanding: "300.00", remainingParts: 3, last: false });
    expect((await call(Payments, "GET", `next-share?orderId=${o.id}&count=3`)).status).toBe(401);
    expect((await call(Payments, "GET", `next-share?orderId=${o.id}&count=3`, { session: s.kitchen })).status).toBe(403);
    expect((await call(Payments, "GET", `next-share?orderId=${o.id}&count=3`, { session: s.foreign })).status).toBe(404);
    for (const count of ["1", "13", "abc"]) expect((await call(Payments, "GET", `next-share?orderId=${o.id}&count=${count}`, { session: s.cashier })).status, count).toBe(422);
  });
});

describe("POST /api/payments with a share, then verify", () => {
  it("pays Share 1 of 3; the same Idempotency-Key replays it; a stale share is a 409", async () => {
    const o = await order();
    const key = k("share");
    const body = { orderId: o.id, method: "CASH", amount: 100, share: { index: 1, count: 3 }, tendered: 200 };
    const created = await call(Payments, "POST", "", { session: s.cashier, body, headers: { "idempotency-key": key } });
    expect(created.status).toBe(200);
    expect(created.json.data).toMatchObject({ status: "PENDING", shareIndex: 1, shareCount: 3 });
    const replay = await call(Payments, "POST", "", { session: s.cashier, body, headers: { "idempotency-key": key } });
    expect(replay.json.data).toMatchObject({ id: created.json.data.id, replayed: true });
    const verified = await call(Payments, "POST", `${created.json.data.id}/verify`, { session: s.cashier, body: {} });
    expect(verified.json.data).toMatchObject({ orderSettled: false, payment: { status: "SUCCESS" } });
    const stale = await call(Payments, "POST", "", { session: s.cashier, body: { orderId: o.id, method: "CARD", amount: 100, share: { index: 1, count: 3 } }, headers: { "idempotency-key": k("stale") } });
    expect(stale.status).toBe(409);
    expect(stale.json.error.message).toMatch(/Share 2 of 3/);
    expect((await call(Payments, "POST", "", { session: s.cashier, body: { orderId: o.id, method: "CARD", amount: 100, share: { index: 9, count: 3 } } })).status).toBe(422);
  });
});

describe("POST /api/payments/:id/decline", () => {
  it("a cashier declines a counter payment that was not received; a confirmed one is a 422; strangers get a 404", async () => {
    const o = await order(1);
    const p = await call(Payments, "POST", "", { session: s.cashier, body: { orderId: o.id, method: "CARD", amount: 100 }, headers: { "idempotency-key": k("dec") } });
    expect((await call(Payments, "POST", `${p.json.data.id}/decline`, { session: s.kitchen, body: {} })).status).toBe(403);
    expect((await call(Payments, "POST", `${p.json.data.id}/decline`, { session: s.foreign, body: {} })).status).toBe(404);
    const d = await call(Payments, "POST", `${p.json.data.id}/decline`, { session: s.cashier, body: { reason: "card declined" } });
    expect(d.status).toBe(200);
    expect(d.json.data).toMatchObject({ replayed: false, payment: { status: "FAILED" } });
    expect((await call(Payments, "POST", `${p.json.data.id}/decline`, { session: s.cashier, body: {} })).json.data.replayed).toBe(true);
    const paid = await call(Payments, "POST", "", { session: s.cashier, body: { orderId: o.id, method: "UPI", amount: 100 }, headers: { "idempotency-key": k("paid") } });
    await call(Payments, "POST", `${paid.json.data.id}/verify`, { session: s.cashier, body: {} });
    expect((await call(Payments, "POST", `${paid.json.data.id}/decline`, { session: s.cashier, body: {} })).status).toBe(422);
    expect((await call(Payments, "POST", `${paid.json.data.id}/decline`, { session: s.cashier, body: { extra: 1 } })).status).toBe(422);
  });
});

describe("GET /api/payments/:id/acknowledgment and POST /api/print/payments/:id/acknowledgment", () => {
  it("reads and prints one part payment's acknowledgment; first print once; the captain may read but strangers may not", async () => {
    const o = await order(2);
    const p = await call(Payments, "POST", "", { session: s.cashier, body: { orderId: o.id, method: "UPI", amount: 100, share: { index: 1, count: 2 } }, headers: { "idempotency-key": k("ack") } });
    await call(Payments, "POST", `${p.json.data.id}/verify`, { session: s.cashier, body: {} });
    const ack = await call(Payments, "GET", `${p.json.data.id}/acknowledgment`, { session: s.captain });
    expect(ack.status).toBe(200);
    expect(ack.json.data).toMatchObject({ kind: "PAYMENT_ACK", settled: false, balanceDue: "100.00", invoiceNumber: null, payment: { share: "Share 1 of 2", amount: "100.00" } });
    expect((await call(Payments, "GET", `${p.json.data.id}/acknowledgment`, { session: s.foreign })).status).toBe(404);
    const first = await call(Print, "POST", `payments/${p.json.data.id}/acknowledgment`, { session: s.cashier, body: {} });
    expect(first.status).toBe(200);
    expect(first.json.data).toMatchObject({ status: "SIMULATED", duplicate: false });
    expect((await call(Print, "POST", `payments/${p.json.data.id}/acknowledgment`, { session: s.cashier, body: {} })).json.data.duplicate).toBe(true);
    expect((await call(Print, "POST", `payments/${p.json.data.id}/acknowledgment`, { session: s.cashier, body: { reprint: true } })).status).toBe(422);
    expect((await call(Print, "POST", `payments/${p.json.data.id}/acknowledgment`, { session: s.foreign, body: {} })).status).toBe(404);
  });
});

describe("POST /api/orders/:id/split from the desktop POS", () => {
  it("splits part of a line with the Idempotency-Key header; a replay answers the same new bill; a cashier may, the kitchen may not", async () => {
    const o = await order(3);
    const key = k("split");
    const body = { lines: [{ orderItemId: o.items[0].id, qty: 2 }], covers: 1 };
    expect((await call(Orders, "POST", `${o.id}/split`, { session: s.kitchen, body, headers: { "idempotency-key": key } })).status).toBe(403);
    const r = await call(Orders, "POST", `${o.id}/split`, { session: s.cashier, body, headers: { "idempotency-key": key } });
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ replayed: false, original: { total: "100" }, order: { total: "200" } });
    const again = await call(Orders, "POST", `${o.id}/split`, { session: s.cashier, body, headers: { "idempotency-key": key } });
    expect(again.json.data).toMatchObject({ replayed: true, order: { id: r.json.data.order.id } });
  });
});
