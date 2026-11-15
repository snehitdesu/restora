/**
 * RESTORA Desktop edition over HTTP (real handlers, sessions, services, database), lib/edition.ts:
 *
 *  - every deferred API answers 404 "Unknown endpoint" on the desktop, signed in or not, before authentication;
 *  - core APIs keep their behaviour (401 without a session) and a full counter sale works end to end;
 *  - security: a linked-desktop device token is not a credential on the desktop; gateway payments and
 *    gateway / platform connections are refused there; webhooks and cron do not exist there;
 *  - the hosted edition is unchanged for all of the above.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { createSession, generateToken, hashToken } from "@/server/auth/session";
import { buildAccessContext } from "@/server/auth/context";
import { upsertIntegration } from "@/server/services/integrations";
import { call } from "./routeSupport";
import * as Cloud from "@/app/api/cloud/[[...path]]/route";
import * as Sync from "@/app/api/sync/[[...path]]/route";
import * as Qr from "@/app/api/qr/[[...path]]/route";
import * as Growth from "@/app/api/growth/[[...path]]/route";
import * as Mobile from "@/app/api/mobile/[[...path]]/route";
import * as Master from "@/app/api/master/[[...path]]/route";
import * as Finance from "@/app/api/finance/[[...path]]/route";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import * as Payments from "@/app/api/payments/[[...path]]/route";
import * as Kitchen from "@/app/api/kitchen/[[...path]]/route";
import * as Menu from "@/app/api/menu/[[...path]]/route";
import * as Inventory from "@/app/api/inventory/[[...path]]/route";
import * as Recipes from "@/app/api/recipes/[[...path]]/route";
import * as Procurement from "@/app/api/procurement/[[...path]]/route";
import * as Staff from "@/app/api/staff/[[...path]]/route";
import * as Analytics from "@/app/api/analytics/[[...path]]/route";
import * as Reports from "@/app/api/reports/[[...path]]/route";
import * as Customers from "@/app/api/customers/[[...path]]/route";
import * as Loyalty from "@/app/api/loyalty/[[...path]]/route";
import * as Exports from "@/app/api/exports/[[...path]]/route";
import * as Audit from "@/app/api/audit/[[...path]]/route";
import * as Print from "@/app/api/print/[[...path]]/route";
import * as Integrations from "@/app/api/integrations/[[...path]]/route";
import * as Webhooks from "@/app/api/webhooks/[kind]/[provider]/route";
import * as CronWorker from "@/app/api/cron/worker/route";
import * as CronPayments from "@/app/api/cron/payments/route";

const RUN = Date.now().toString(36);
// RESTORA Desktop is SQLite only: on the desktop edition every write passes the mirrored-order guard, which reads
// the SQLite-only CloudRecordMap (stripped from the PostgreSQL client). Same gate as tests/sync/desktop-sync.test.ts.
const desktopEngine = !(process.env.DATABASE_URL ?? "").startsWith("postgres");
let orgId: string, outletId: string, tableId: string, ownerId: string, owner: string, cashier: string, kitchen: string, deviceToken: string;

const desktop = () => {
  vi.stubEnv("AHAROS_DESKTOP", "1");
  vi.stubEnv("AHAROS_DESKTOP_FEATURES", "");
};
const hosted = () => vi.stubEnv("AHAROS_DESKTOP", "0");
const unknown = (r: { status: number; json: any }) => r.status === 404 && r.json?.error?.message === "Unknown endpoint";

async function user(role: string, outlet: string | null) {
  const u = await prisma.user.create({ data: { organizationId: orgId, email: `${role.toLowerCase()}-${RUN}-${Math.random().toString(36).slice(2, 7)}@edition.test`, name: role, passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: orgId, userId: u.id, outletId: outlet, role } });
  return { id: u.id, token: (await createSession(prisma, u.id)).token };
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Edition ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ED${RUN}`, name: "Edition Outlet" } })).id;
  tableId = (await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId, code: "E1" } })).id;
  await prisma.kitchenStation.create({ data: { organizationId: orgId, outletId, name: "KITCHEN" } });
  const o = await user("OWNER", null);
  ownerId = o.id;
  owner = o.token;
  cashier = (await user("CASHIER", outletId)).token;
  kitchen = (await user("KITCHEN", outletId)).token;
  // A linked-desktop credential as the hosted side issues it (only its hash is stored).
  deviceToken = generateToken();
  await prisma.cloudDevice.create({ data: { organizationId: orgId, outletId, enrolledById: ownerId, name: "Till PC", tokenHash: hashToken(deviceToken), expiresAt: new Date(Date.now() + 86_400_000) } });
});
beforeEach(desktop);
afterEach(() => vi.unstubAllEnvs());
afterAll(async () => { await prisma.$disconnect(); });

/** Every deferred API mount / route, with a request that reaches its handler on the hosted edition. */
const deferred = (): Array<[string, object, string, string, unknown?]> => [
  ["cloud status", Cloud, "GET", "status"],
  ["cloud connect", Cloud, "POST", "connect", {}],
  ["sync devices", Sync, "GET", "devices"],
  ["sync pairing", Sync, "POST", "pair", {}],
  ["guest menu", Qr, "GET", "t/not-a-token"],
  ["guest order", Qr, "POST", "t/not-a-token/orders", {}],
  ["coupons", Growth, "GET", "coupons"],
  ["POS coupon", Growth, "GET", "orders/x1/coupon"],
  ["campaigns", Growth, "GET", "campaigns"],
  ["captain tables", Mobile, "GET", `tables?outletId=${outletId}`],
  ["manager summary", Mobile, "GET", `manager?outletId=${outletId}`],
  ["table QR rotate", Master, "POST", `tables/${tableId}/qr`],
  ["table QR revoke", Master, "POST", `tables/${tableId}/qr/revoke`],
  ["restaurant QR", Master, "GET", `outlets/${outletId}/common-qr`],
  ["restaurant QR rotate", Master, "POST", `outlets/${outletId}/common-qr`],
  ["table QR scan", Master, "POST", "table-qr/scan", { code: "x" }],
  ["aggregators", Finance, "GET", "aggregators"],
  ["aggregator statements", Finance, "GET", `aggregators/statements?outletId=${outletId}`],
  ["aggregator margin", Finance, "GET", `aggregators/margin?outletId=${outletId}`],
  ["POS reconciliation", Finance, "POST", "reconciliations/pos", { outletId, businessDate: "2026-10-01" }],
  ["gateway reconciliation", Finance, "POST", "reconciliations/gateway", { outletId, businessDate: "2026-10-01" }],
  ["aggregator reconciliation", Finance, "POST", "reconciliations/aggregator", { outletId, businessDate: "2026-10-01", aggregatorId: "x" }],
];

describe("deferred APIs on RESTORA Desktop", () => {
  it.each(deferred())("%s: 404 Unknown endpoint, signed in or not", async (_n, mod, method, path, body) => {
    for (const session of [undefined, owner, "forged-session"]) {
      const r = await call(mod, method, path, { session, body: body ?? (method === "GET" ? undefined : {}) });
      expect(unknown(r), `${method} ${path} as ${session ? "signed in" : "anonymous"} → ${r.status} ${JSON.stringify(r.json)}`).toBe(true);
    }
  });

  it("nothing was written by any of them", async () => {
    const before = await prisma.restaurantTable.findUnique({ where: { id: tableId }, select: { qrToken: true } });
    for (const [, mod, method, path, body] of deferred()) await call(mod, method, path, { session: owner, body: body ?? (method === "GET" ? undefined : {}) });
    expect(await prisma.restaurantTable.findUnique({ where: { id: tableId }, select: { qrToken: true } })).toEqual(before);
    expect(await prisma.devicePairing.count({ where: { organizationId: orgId } })).toBe(0);
  });

  it("webhooks and Vercel Cron do not exist on the desktop", async () => {
    const hook = await Webhooks.POST(new NextRequest("http://localhost/api/webhooks/payment/mock", { method: "POST", body: "{}" }), { params: Promise.resolve({ kind: "payment", provider: "mock" }) });
    expect(hook.status).toBe(404);
    for (const r of [await CronWorker.GET(new Request("http://localhost/api/cron/worker")), await CronPayments.GET(new Request("http://localhost/api/cron/payments"))]) {
      expect(r.status).toBe(404);
      expect((await r.json()).error.message).toBe("Unknown endpoint");
    }
  });
});

describe("the hosted edition is unchanged", () => {
  it.each(deferred().filter(([n]) => !n.startsWith("cloud")))("%s reaches its handler", async (_n, mod, method, path, body) => {
    hosted();
    const r = await call(mod, method, path, { session: owner, body: body ?? (method === "GET" ? undefined : {}) });
    expect(unknown(r), `${method} ${path} → ${r.status} ${JSON.stringify(r.json)}`).toBe(false);
    expect(r.status).toBeLessThan(500);
    expect((await call(mod, method, path, { body: body ?? (method === "GET" ? undefined : {}) })).status, "anonymous").not.toBe(200);
  });

  it("/api/cloud stays desktop-only (404 on hosted, as before)", async () => {
    hosted();
    expect(unknown(await call(Cloud, "GET", "status", { session: owner }))).toBe(true);
  });

  it("webhooks and cron still authenticate their callers", async () => {
    hosted();
    const hook = await Webhooks.POST(new NextRequest("http://localhost/api/webhooks/payment/mock", { method: "POST", body: "{}" }), { params: Promise.resolve({ kind: "payment", provider: "mock" }) });
    expect(hook.status).not.toBe(404);
    expect((await CronWorker.GET(new Request("http://localhost/api/cron/worker"))).status).toBe(401);
    expect((await CronPayments.GET(new Request("http://localhost/api/cron/payments"))).status).toBe(401);
  });
});

describe("core APIs on RESTORA Desktop", () => {
  const core: Array<[string, object, string]> = [
    ["orders", Orders, `?outletId=${outletId}`], ["kitchen", Kitchen, `kots?outletId=${outletId}`], ["menu", Menu, "categories"],
    ["inventory", Inventory, `stock?outletId=${outletId}`], ["recipes", Recipes, ""], ["procurement", Procurement, `purchase-orders?outletId=${outletId}`],
    ["staff", Staff, "roles"], ["analytics", Analytics, `sales?outletId=${outletId}`], ["reports", Reports, ""], ["customers", Customers, ""],
    ["loyalty", Loyalty, "customers/x1"], ["exports", Exports, ""], ["audit", Audit, ""], ["print", Print, `printers?outletId=${outletId}`],
    ["integrations", Integrations, ""], ["finance", Finance, `money-desk?outletId=${outletId}`], ["master", Master, `tables?outletId=${outletId}`],
  ];

  it.each(core)("%s still requires a session (401, not 404)", async (_n, mod, path) => {
    const r = await call(mod, "GET", path);
    expect(r.status, JSON.stringify(r.json)).toBe(401);
  });

  it("the owner reads core screens' data", async () => {
    for (const [mod, path] of [[Orders, `?outletId=${outletId}`], [Reports, ""], [Master, `tables?outletId=${outletId}`], [Integrations, ""]] as const) {
      const r = await call(mod, "GET", path, { session: owner });
      expect(r.status, `${path} ${JSON.stringify(r.json)}`).toBe(200);
    }
  });

  it("local bookkeeping stays: money desk, drawer, expenses, vendor dues, tax, invoices, reconciliations", async () => {
    for (const path of [`money-desk?outletId=${outletId}&businessDate=2026-10-01`, `drawer?outletId=${outletId}`, `expenses?outletId=${outletId}`, `vendor-dues?outletId=${outletId}`, `tax-summary?outletId=${outletId}`, `invoices?outletId=${outletId}`, `reconciliations?outletId=${outletId}`]) {
      const r = await call(Finance, "GET", path, { session: owner });
      expect(r.status, `${path} ${JSON.stringify(r.json)}`).toBe(200);
    }
  });

  // A desktop write runs the mirrored-order guard, which reads the desktop-only (SQLite) sync tables: desktop engine only.
  it.runIf(desktopEngine)("vendor payment reconciliation runs: it needs no outside provider, unlike the POS / gateway / platform runs", async () => {
    const vendor = await call(Finance, "POST", "reconciliations/vendor", { session: owner, body: { outletId, businessDate: "2026-10-01" } });
    expect(vendor.status, JSON.stringify(vendor.json)).toBe(200);
  });

  it.runIf(desktopEngine)("a counter sale: order → KOT → kitchen → cash payment → PAID", async () => {
    const created = await call(Orders, "POST", "", { session: owner, body: { outletId, channel: "DINE_IN", tableId } });
    expect(created.status, JSON.stringify(created.json)).toBe(200);
    const orderId = created.json.data.id;
    expect((await call(Orders, "POST", `${orderId}/items`, { session: owner, body: { name: "Thali", qty: 1, unitPrice: 250 } })).status).toBe(200);
    expect((await call(Orders, "POST", `${orderId}/submit`, { session: owner })).json.data.status).toBe("SENT");
    const kot = (await call(Kitchen, "GET", `kots?outletId=${outletId}`, { session: kitchen })).json.data.find((k: { orderId: string }) => k.orderId === orderId);
    for (const s of ["ACCEPTED", "PREPARING", "READY", "SERVED"]) expect((await call(Kitchen, "POST", `kots/${kot.id}/status`, { session: kitchen, body: { status: s } })).status).toBe(200);
    const total = Number((await call(Orders, "GET", orderId, { session: owner })).json.data.total);
    const pay = await call(Payments, "POST", "", { session: cashier, body: { orderId, method: "CASH", amount: total } });
    expect(pay.json.data.status).toBe("PENDING");
    expect((await call(Payments, "POST", `${pay.json.data.id}/verify`, { session: cashier })).json.data.orderSettled).toBe(true);
    expect((await call(Orders, "GET", orderId, { session: owner })).json.data.status).toBe("PAID");
  });
});

describe("security on RESTORA Desktop", () => {
  it("a linked-desktop device token is not a credential here, nor on hosted outside the sync routes (AUTH-01)", async () => {
    const auth = { authorization: `Bearer ${deviceToken}` };
    expect((await call(Orders, "GET", `?outletId=${outletId}`, { headers: auth })).status).toBe(401);
    hosted();
    // AUTH-01: on hosted the device credential is accepted only on routes declaring `device: true` (sync feed and
    // operations, forwarded counter payment: tests/sync/cloud-sync-api.test.ts); the orders API is not one of them.
    expect((await call(Orders, "GET", `?outletId=${outletId}`, { headers: auth })).status).toBe(401);
  });

  it.runIf(desktopEngine)("refuses a gateway payment and keeps counter payments", async () => {
    const orderId = (await call(Orders, "POST", "", { session: owner, body: { outletId, channel: "TAKEAWAY" } })).json.data.id;
    await call(Orders, "POST", `${orderId}/items`, { session: owner, body: { name: "Chai", qty: 1, unitPrice: 40 } });
    for (const provider of ["mock", "upi_emulator", "sbi_upi", "razorpay"]) {
      const r = await call(Payments, "POST", "", { session: cashier, body: { orderId, method: "UPI", amount: 40, provider } });
      expect(r.status, provider).toBe(422);
      expect(r.json.error.message).toMatch(/not available in RESTORA Desktop/);
    }
    expect(await prisma.payment.count({ where: { orderId } })).toBe(0);
    const upi = await call(Payments, "POST", "", { session: cashier, body: { orderId, method: "UPI", amount: 40 } });
    expect(upi.status, JSON.stringify(upi.json)).toBe(200);
    expect(upi.json.data.provider ?? null).toBeNull();
  });

  it("refuses gateway and ordering-platform connections; messaging and accounting stay", async () => {
    const ctx = await buildAccessContext(prisma, ownerId);
    for (const kind of ["PAYMENT", "AGGREGATOR", "POS"] as const) {
      await expect(upsertIntegration(ctx, { kind, provider: "mock", outletId: kind === "PAYMENT" ? null : outletId, externalRef: `ref-${kind}-${RUN}`, mode: "SANDBOX", status: "CONNECTED" } as never)).rejects.toThrow(/not available in RESTORA Desktop/);
    }
    await expect(upsertIntegration(ctx, { kind: "MESSAGING", provider: "mock", mode: "SANDBOX", status: "CONNECTED" } as never)).resolves.toBeTruthy();
    expect(await prisma.integrationConnection.count({ where: { organizationId: orgId, kind: { in: ["PAYMENT", "AGGREGATOR", "POS"] } } })).toBe(0);
  });
});
