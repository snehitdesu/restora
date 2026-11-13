/**
 * V6 increment 5 (B-11 / SEC-V6-02): cashier least privilege, over HTTP (real route handlers, sessions, services).
 *
 *  - A cashier gets 403 on every finance read that is not the till: P&L, tax summary, invoices, daily closing, vendor
 *    dues / aging / statement, reconciliations, expenses, payments / refunds lists, money desk, vendor payments,
 *    gateway refunds. Enforced on the server: these are direct API calls, no screen involved.
 *  - The same cashier still completes the till day: open the drawer, take an order and its cash payment, cash in / out,
 *    see the outlet's open drawer, and close it with a count.
 *  - The drawer list shows a cashier the open drawer and their own sessions, never another cashier's closed session
 *    (its count and variance); a manager (finance.view) sees all of them.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { createSession } from "@/server/auth/session";
import { hashPassword } from "@/server/auth/password";
import { systemContext } from "@/server/auth/context";
import { SESSION_COOKIE } from "@/constants/auth";
import { createMenuItem } from "@/server/services/menu";
import { ROLE_PERMISSIONS } from "@/server/auth/rbac";
import * as Finance from "@/app/api/finance/[[...path]]/route";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import * as Payments from "@/app/api/payments/[[...path]]/route";
import * as Procurement from "@/app/api/procurement/[[...path]]/route";

const RUN = Date.now().toString(36);
const PW = "Cashier#Pass123";
let orgId: string, outletA: string, dish: string;
let manager: string, cashier: string, cashier2: string;

type Mod = Record<string, (req: NextRequest, c: { params: Promise<{ path?: string[] }> }) => Promise<Response>>;
async function call(module: object, method: string, path: string, opts: { token?: string; body?: unknown; key?: string; query?: Record<string, string> } = {}) {
  const url = new URL(`http://localhost/api/x/${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  const headers: Record<string, string> = { host: "localhost" };
  if (opts.token) headers.cookie = `${SESSION_COOKIE}=${opts.token}`;
  if (opts.key) headers["idempotency-key"] = opts.key;
  const req = new NextRequest(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await (module as unknown as Mod)[method](req, { params: Promise.resolve({ path: path ? path.split("/") : undefined }) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function session(role: string) {
  const u = await prisma.user.create({ data: { organizationId: orgId, email: `${role}-${RUN}-${Math.random().toString(36).slice(2, 6)}@b11.test`, name: `${role} ${Math.random().toString(36).slice(2, 5)}`, passwordHash: await hashPassword(PW) } });
  await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId: outletA, role } });
  return (await createSession(prisma, u.id)).token;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `B11 ${RUN}` } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `BC${RUN}`, name: "A", gstin: "36ABCDE1234F1Z1" } })).id;
  dish = (await createMenuItem(systemContext(orgId, [outletA]), { name: `Vada ${RUN}`, price: 50, taxPct: 5 })).id;
  manager = await session("MANAGER");
  cashier = await session("CASHIER");
  cashier2 = await session("CASHIER");
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("B-11: the cashier role", () => {
  it("does not hold finance.view, finance.reconcile, expense.manage or vendor.pay", () => {
    for (const p of ["finance.view", "finance.reconcile", "expense.manage", "vendor.pay", "reports.view", "payment.refund"] as const) {
      expect(ROLE_PERMISSIONS.CASHIER, p).not.toContain(p);
    }
    expect(ROLE_PERMISSIONS.CASHIER).toContain("payment.take");
  });

  it("gets 403 on every non-till finance read (server-side; no screen involved)", async () => {
    const day = { outletId: outletA, businessDate: new Date().toISOString().slice(0, 10) };
    const range = { outletId: outletA, from: "2026-01-01", to: "2026-12-31" };
    const reads: Array<[object, string, Record<string, string>]> = [
      [Finance, "pnl", range],
      [Finance, "tax-summary", range],
      [Finance, "invoices", { outletId: outletA }],
      [Finance, "closing", day],
      [Finance, "vendor-dues", { outletId: outletA }],
      [Finance, "vendor-aging", { outletId: outletA }],
      [Finance, "vendor-statement", { outletId: outletA, vendorId: "x" }],
      [Finance, "reconciliations", { outletId: outletA }],
      [Finance, "expenses", { outletId: outletA }],
      [Finance, "expenses/by-category", range],
      [Finance, "payments", { outletId: outletA }],
      [Finance, "refunds", { outletId: outletA }],
      [Finance, "money-desk", day],
      [Finance, "petty-cash/balance", { outletId: outletA }],
      [Payments, "gateway-refunds", { outletId: outletA }],
      [Procurement, "vendor-payments", { outletId: outletA }],
    ];
    for (const [mod, path, query] of reads) {
      const r = await call(mod, "GET", path, { token: cashier, query });
      expect(r.status, `cashier GET ${path}`).toBe(403);
    }
    // The manager keeps them (spot checks).
    expect((await call(Finance, "GET", "pnl", { token: manager, query: range })).status).toBe(200);
    expect((await call(Finance, "GET", "vendor-dues", { token: manager, query: { outletId: outletA } })).status).toBe(200);
  });

  it("can still complete the till day: drawer open, order, cash payment, cash in / out, own drawer list, close", async () => {
    const open = await call(Finance, "POST", "drawer/open", { token: cashier, body: { outletId: outletA, openingFloat: 500 } });
    expect(open.status).toBe(200);
    const drawerId = open.json.data.id as string;

    const order = await call(Orders, "POST", "", { token: cashier, body: { outletId: outletA, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dish, qty: 2 }] } });
    expect(order.status).toBe(200);
    const total = Number(order.json.data.total);
    const paid = await call(Payments, "POST", "", { token: cashier, body: { orderId: order.json.data.id, method: "CASH", amount: total } });
    expect(paid.status).toBe(200);
    // The cashier confirms the cash (as on the till: a payment counts once verified).
    expect((await call(Payments, "POST", `${paid.json.data.id}/verify`, { token: cashier, body: {} })).status).toBe(200);

    expect((await call(Finance, "POST", `drawer/${drawerId}/movements`, { token: cashier, body: { type: "PAY_OUT", amount: 20, reason: "Milk" }, key: `b11-${RUN}` })).status).toBe(200);

    const list = await call(Finance, "GET", "drawer", { token: cashier, query: { outletId: outletA } });
    expect(list.status).toBe(200);
    expect(list.json.data.items.map((r: { id: string }) => r.id)).toContain(drawerId);

    const closed = await call(Finance, "POST", `drawer/${drawerId}/close`, { token: cashier, body: { closingCount: 500 + total - 20 } });
    expect(closed.status).toBe(200);
    expect(Number(closed.json.data.variance)).toBe(0);
  });

  it("sees the open drawer and their own sessions, not another cashier's closed session; the manager sees all", async () => {
    const theirs = await call(Finance, "POST", "drawer/open", { token: cashier2, body: { outletId: outletA, openingFloat: 300 } });
    expect(theirs.status).toBe(200);
    const theirsId = theirs.json.data.id as string;

    // Open (the outlet's drawer): visible to the other cashier, who operates it.
    let mine = await call(Finance, "GET", "drawer", { token: cashier, query: { outletId: outletA } });
    expect(mine.json.data.items.map((r: { id: string }) => r.id)).toContain(theirsId);

    expect((await call(Finance, "POST", `drawer/${theirsId}/close`, { token: cashier2, body: { closingCount: 290 } })).status).toBe(200);

    // Closed and opened by someone else: its count and variance are not the first cashier's to see.
    mine = await call(Finance, "GET", "drawer", { token: cashier, query: { outletId: outletA } });
    const ids = mine.json.data.items.map((r: { id: string }) => r.id);
    expect(ids).not.toContain(theirsId);
    expect(mine.json.data.items.every((r: { status: string; openedById: string | null }) => r.status === "OPEN" || r.openedById !== null)).toBe(true);

    const all = await call(Finance, "GET", "drawer", { token: manager, query: { outletId: outletA } });
    expect(all.json.data.items.map((r: { id: string }) => r.id)).toContain(theirsId);
  });
});
