/**
 * AUTH-01 (docs/security/AUTHENTICATION_SECURITY_AUDIT.md): a linked desktop's device credential (`Authorization:
 * Bearer`, server/sync/device.ts) is a sign-in ONLY on the routes that declare `device: true` (the Cloud Sync feed and
 * operations, and the forwarded counter payment). On every other hosted route it is not a credential: 401, even though
 * the enrolling manager's own session may do the same thing. Step-up routes stay closed to devices. A normal session
 * cookie keeps working everywhere it did.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
vi.mock("next/headers", async () => (await import("../sync/harness")).nextHeadersMock());
import { prisma } from "@/server/db/client";
import { placeOrder } from "@/server/services/orders";
import * as Sync from "@/app/api/sync/[[...path]]/route";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import * as Payments from "@/app/api/payments/[[...path]]/route";
import * as Kitchen from "@/app/api/kitchen/[[...path]]/route";
import * as Exports from "@/app/api/exports/[[...path]]/route";
import * as Analytics from "@/app/api/analytics/[[...path]]/route";
import { call } from "./routeSupport";
import { makeStaff, makeWorld, PASSWORD, RUN, type World } from "../sync/harness";

let w: World;
let manager: { id: string; email: string; session: string };
let bearer: { authorization: string };
let n = 0;

async function onlineOrder() {
  const table = await prisma.restaurantTable.create({ data: { organizationId: w.orgId, outletId: w.outletId, code: `D${++n}` } });
  return placeOrder(w.ctx, { outletId: w.outletId, channel: "ONLINE", source: "ONLINE", tableId: table.id, items: [{ menuItemId: w.coffee, qty: 1 }], idempotencyKey: `dev-scope-${RUN}-${n}` });
}

beforeAll(async () => {
  w = await makeWorld("DevScope");
  manager = await makeStaff(w, "MANAGER");
  const enrolled = await call(Sync, "POST", "enroll", { body: { email: manager.email, password: PASSWORD } });
  expect(enrolled.status).toBe(200);
  bearer = { authorization: `Bearer ${(enrolled.json.data as { token: string }).token}` };
});
afterAll(async () => {
  await prisma.$disconnect();
});

describe("device credential: permitted routes (sync + forwarded payment)", () => {
  it("reads the order feed, one order, the outlets and the guest QR codes", async () => {
    const o = await onlineOrder();
    expect((await call(Sync, "GET", `orders?outletId=${w.outletId}`, { headers: bearer })).status).toBe(200);
    expect((await call(Sync, "GET", `orders/${o.id}`, { headers: bearer })).status).toBe(200);
    expect((await call(Sync, "GET", "outlets", { headers: bearer })).status).toBe(200);
    expect((await call(Sync, "GET", `qr?outletId=${w.outletId}`, { headers: bearer })).status).toBe(200);
  });

  it("sends an operation, then creates and confirms a forwarded counter payment", async () => {
    const o = await onlineOrder();
    const op = await call(Sync, "POST", "ops", { headers: bearer, body: { action: "ACCEPT", opId: `op-${RUN}-dev-scope-1`, orderId: o.id } });
    expect(op.status).toBe(200);
    const total = Number((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total);
    const pay = await call(Payments, "POST", "", { headers: { ...bearer, "idempotency-key": `dev-scope-pay-${RUN}` }, body: { orderId: o.id, method: "CASH", amount: total } });
    expect(pay.status).toBe(200);
    expect((await call(Payments, "POST", `${pay.json.data.id}/verify`, { headers: bearer, body: {} })).status).toBe(200);
  });
});

describe("device credential: every other route is refused with 401", () => {
  it("orders, kitchen, analytics and exports: 401 with the device credential, served for the manager's session", async () => {
    const o = await onlineOrder();
    const refused: Array<[object, string, string, unknown?]> = [
      [Orders, "GET", `?outletId=${w.outletId}`],
      [Orders, "GET", o.id],
      [Orders, "POST", `${o.id}/cancel`, { reason: "device attempt" }],
      [Kitchen, "GET", `kots?outletId=${w.outletId}`],
      [Analytics, "GET", `sales-summary?outletId=${w.outletId}`],
      [Exports, "GET", ""],
    ];
    for (const [mod, method, path, body] of refused) {
      const r = await call(mod, method, path, { headers: bearer, ...(body ? { body } : {}) });
      expect(r.status, `${method} ${path}`).toBe(401);
    }
    // The order was not cancelled by the refused request.
    expect((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).status).not.toBe("CANCELLED");
    // Normal sessions are unchanged.
    expect((await call(Orders, "GET", `?outletId=${w.outletId}`, { session: manager.session })).status).toBe(200);
    expect((await call(Orders, "GET", o.id, { session: manager.session })).status).toBe(200);
  });

  it("device management and refunds are not device routes: pairing, the device list, revoking another device, refund", async () => {
    expect((await call(Sync, "POST", "pair", { headers: bearer, body: { outletId: w.outletId } })).status).toBe(401);
    expect((await call(Sync, "GET", "devices", { headers: bearer })).status).toBe(401);
    expect((await call(Sync, "POST", "devices/nonexistent/revoke", { headers: bearer, body: {} })).status).toBe(401);
    expect((await call(Payments, "POST", "nonexistent/refund", { headers: bearer, body: { amount: 1, reason: "device attempt" } })).status).toBe(401);
    // The manager's own session may still list devices (permission unchanged).
    expect((await call(Sync, "GET", "devices", { session: manager.session })).status).toBe(200);
  });

  it("a forged or revoked credential is refused on device routes too; a device revokes its own enrolment last", async () => {
    expect((await call(Sync, "GET", `orders?outletId=${w.outletId}`, { headers: { authorization: "Bearer not-a-real-token" } })).status).toBe(401);
    expect((await call(Sync, "POST", "device/revoke", { headers: bearer, body: {} })).status).toBe(200);
    expect((await call(Sync, "GET", `orders?outletId=${w.outletId}`, { headers: bearer })).status).toBe(401);
  });
});
