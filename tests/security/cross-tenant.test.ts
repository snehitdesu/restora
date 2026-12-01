/**
 * V6 increment 4 (tenant isolation): record-level cross-tenant checks with REAL foreign ids.
 *
 * tests/api/route-authz-sweep.test.ts proves the route layer for every route, but with made-up path ids, so the
 * record-level checks are mostly not reached there. Here organization B has real rows (outlet, menu item, order and its
 * kitchen ticket, payment, printer, print job, cash drawer session, export job) and organization A's Owner (the widest
 * role, organization-wide) tries to read, change and delete them:
 *  - over HTTP (the real route handlers, a real session): every attempt answers 404, never 2xx, and never 403 (which
 *    would reveal that the id exists);
 *  - through the services for the step-up routes (cancel an order, refund a payment): NotFoundError;
 *  - afterwards every row of organization B is unchanged.
 * Rules: src/server/db/scope.ts (application-layer isolation; there is no database RLS, SEC-V6-01).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { NotFoundError } from "@/server/db/scope";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder, cancelOrder } from "@/server/services/orders";
import { createPayment, refundPayment } from "@/server/services/payment";
import { createPrinter, printKot, updatePrinter } from "@/server/services/printing";
import { openCashDrawer, closeCashDrawer } from "@/server/services/finance";
import { updateKOTStatus } from "@/server/services/kot";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import * as Kitchen from "@/app/api/kitchen/[[...path]]/route";
import * as Print from "@/app/api/print/[[...path]]/route";
import * as Payments from "@/app/api/payments/[[...path]]/route";
import * as Menu from "@/app/api/menu/[[...path]]/route";
import * as Finance from "@/app/api/finance/[[...path]]/route";
import * as Exports from "@/app/api/exports/[[...path]]/route";
import { call, sessionFor } from "../api/routeSupport";

const RUN = Date.now().toString(36);
let orgA: string, orgB: string, outletA: string, outletB: string;
let ownerA: string, ctxA: AccessContext, ctxB: AccessContext;
const b: Record<string, string> = {};

async function snapshotB() {
  const [order, kot, payment, printer, drawer, item, job, exportJob] = await Promise.all([
    prisma.order.findUniqueOrThrow({ where: { id: b.order } }),
    prisma.kot.findUniqueOrThrow({ where: { id: b.kot } }),
    prisma.payment.findUniqueOrThrow({ where: { id: b.payment } }),
    prisma.printer.findUniqueOrThrow({ where: { id: b.printer } }),
    prisma.cashDrawerSession.findUniqueOrThrow({ where: { id: b.drawer } }),
    prisma.menuItem.findUniqueOrThrow({ where: { id: b.item } }),
    prisma.printJob.findUniqueOrThrow({ where: { id: b.job } }),
    prisma.exportJob.findUniqueOrThrow({ where: { id: b.export } }),
  ]);
  return JSON.stringify({ order, kot, payment, printer, drawer, item, job, exportJob, refunds: await prisma.refund.count({ where: { organizationId: orgB } }) });
}

beforeAll(async () => {
  orgA = (await prisma.organization.create({ data: { name: `Tenant A ${RUN}` } })).id;
  orgB = (await prisma.organization.create({ data: { name: `Tenant B ${RUN}` } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgA, code: `TA${RUN}`, name: "A" } })).id;
  outletB = (await prisma.outlet.create({ data: { organizationId: orgB, code: `TB${RUN}`, name: "B" } })).id;
  ownerA = await sessionFor(orgA, "OWNER", null);
  ctxA = systemContext(orgA);
  ctxB = systemContext(orgB, [outletB]);

  b.item = (await createMenuItem(ctxB, { name: `Secret dish ${RUN}`, price: 100, taxPct: 5 })).id;
  b.printer = (await createPrinter(ctxB, { outletId: outletB, name: "B pass", role: "BOTH", transport: "SIMULATED", width: 42 })).id;
  b.drawer = (await openCashDrawer(ctxB, { outletId: outletB, openingFloat: 100 })).id;
  const placed = await placeOrder(ctxB, { outletId: outletB, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: b.item, qty: 1 }] } as Parameters<typeof placeOrder>[1]);
  b.order = placed.id;
  b.kot = (await prisma.kot.findFirstOrThrow({ where: { orderId: b.order } })).id;
  b.job = (await printKot(ctxB, b.kot))[0].id;
  b.payment = (await createPayment(ctxB, b.order, { method: "CASH", amount: Number(placed.total) })).id;
  b.export = (await prisma.exportJob.create({ data: { organizationId: orgB, outletId: outletB, kind: "DAILY_SALES", format: "CSV", status: "SUCCESS", filePath: `${orgB}/x.csv`, params: "{}" } })).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("cross-tenant record access (increment 4)", () => {
  it("organization A's Owner gets 404 for every read, change and delete of organization B's real records over HTTP", async () => {
    const before = await snapshotB();
    const attempts: Array<[string, object, string, string, unknown?]> = [
      ["read order", Orders, "GET", b.order],
      ["read bill", Orders, "GET", `${b.order}/bill`],
      ["add item to order", Orders, "POST", `${b.order}/items`, { name: "Injected", qty: 1, unitPrice: 1 }],
      ["discount order", Orders, "POST", `${b.order}/discount`, { amount: 1, reason: "CUSTOMER_COMPLAINT" }],
      ["request bill", Orders, "POST", `${b.order}/request-bill`, {}],
      ["move KOT", Kitchen, "POST", `kots/${b.kot}/status`, { status: "READY" }],
      ["printer status", Print, "GET", `printers/${b.printer}/status`],
      ["test print", Print, "POST", `printers/${b.printer}/test`, {}],
      ["retry print job", Print, "POST", `jobs/${b.job}/retry`, {}],
      ["print KOT", Print, "POST", `kots/${b.kot}`, {}],
      ["print receipt", Print, "POST", `orders/${b.order}/receipt`, {}],
      ["payment acknowledgment", Payments, "GET", `${b.payment}/acknowledgment`],
      ["verify payment", Payments, "POST", `${b.payment}/verify`, {}],
      ["decline payment", Payments, "POST", `${b.payment}/decline`, { reason: "nope" }],
      ["edit menu item", Menu, "PATCH", `items/${b.item}`, { name: "Hijacked" }],
      ["menu availability", Menu, "POST", `items/${b.item}/availability`, { soldOut: true }],
      ["close drawer", Finance, "POST", `drawer/${b.drawer}/close`, { closingCount: 0 }],
      ["drawer movement", Finance, "POST", `drawer/${b.drawer}/movements`, { type: "PAY_OUT", amount: 1, reason: "steal" }],
      ["read export", Exports, "GET", b.export],
      ["download export", Exports, "GET", `${b.export}/download`],
    ];
    const wrong: string[] = [];
    for (const [what, mod, method, path, body] of attempts) {
      const r = await call(mod, method, path, { session: ownerA, body });
      if (r.status !== 404) wrong.push(`${what}: ${r.status} ${JSON.stringify(r.json?.error ?? r.json).slice(0, 160)}`);
    }
    expect(wrong).toEqual([]);
    expect(await snapshotB()).toBe(before);
  });

  it("step-up operations (cancel order, refund payment, edit printer) and the services behind the routes refuse a foreign id as not found in the services", async () => {
    const before = await snapshotB();
    await expect(cancelOrder(ctxA, b.order, "cross-tenant attempt")).rejects.toBeInstanceOf(NotFoundError);
    await expect(refundPayment(ctxA, b.payment, { amount: 1, reason: "cross-tenant attempt" } as Parameters<typeof refundPayment>[2])).rejects.toBeInstanceOf(NotFoundError);
    await expect(closeCashDrawer(ctxA, b.drawer, 0)).rejects.toBeInstanceOf(NotFoundError);
    await expect(updateKOTStatus(ctxA, b.kot, "CANCELLED")).rejects.toBeInstanceOf(NotFoundError);
    // Editing a printer is behind step-up re-auth on the route (the same challenge for any id, so nothing is revealed).
    await expect(updatePrinter(ctxA, b.printer, { name: "Hijacked" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await snapshotB()).toBe(before);
  });

  it("lists and searches never return the other organization's rows", async () => {
    const orders = await call(Orders, "GET", `?outletId=${outletA}`, { session: ownerA });
    expect(JSON.stringify(orders.json)).not.toContain(b.order);
    const foreignOutlet = await call(Orders, "GET", `?outletId=${outletB}`, { session: ownerA });
    expect([403, 404]).toContain(foreignOutlet.status);
    expect(JSON.stringify(foreignOutlet.json)).not.toContain(b.order);
  });
});
