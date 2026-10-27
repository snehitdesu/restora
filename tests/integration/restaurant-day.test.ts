/**
 * One restaurant day, end to end, through the real services on a disposable database (Phase 5.3): purchase by request
 * for quotation -> stock -> reservation -> order -> kitchen -> split bill in equal shares -> part-payment acknowledgment
 * -> the one invoice -> stock used once -> a partial refund and its credit note -> reports that reconcile -> wastage ->
 * a replenishment alert -> daily closing -> a verified backup -> a restart -> the backup restored elsewhere and checked.
 *
 * Nothing here talks to a network (no gateway, no messaging, no cloud): the local workflow is the whole workflow.
 * The backup / restore steps are SQLite files (RESTORA Desktop) and are skipped on PostgreSQL.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import type { AccessContext } from "@/server/db/scope";
import { num, D } from "@/domain/money";
import { createMenuItem } from "@/server/services/menu";
import { createIndent, transitionIndent, transitionPurchaseOrder, createGRN, postGRN } from "@/server/services/procurement";
import { createRfqFromIndent, issueRfq, exportRfqCsv, markRfqShared, recordRfqQuote, compareRfq, awardRfq, convertRfqToPurchaseOrders } from "@/server/services/rfq";
import { computeReorder } from "@/server/services/reorder";
import { evaluateReplenishmentNow, listReplenishmentAlerts } from "@/server/services/replenishmentAlerts";
import { createReservation, checkInReservation, seatReservation, completeReservation } from "@/server/services/reservations";
import { placeOrder } from "@/server/services/orders";
import { updateKOTStatus } from "@/server/services/kot";
import { createPayment, verifyPayment, getNextShare, refundPayment } from "@/server/services/payment";
import { printPaymentAck } from "@/server/services/printing";
import { getPaymentAck } from "@/server/services/bill";
import { currentQuantity, recordWastage } from "@/server/services/inventory";
import { runReport } from "@/server/services/reports";
import { dailyClosing, saveDailyReconciliation } from "@/server/services/finance";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { saveProcurementRules } from "@/server/services/procurementRules";
import { createVerifiedBackup, sqliteUrl, verifyBackupFile, type ClientFactory } from "../../desktop/runtime/backup";
import { loadMigrations } from "../../desktop/runtime/migrator";

const RUN = Date.now().toString(36);
const pg = process.env.TEST_DATABASE_URL?.startsWith("postgres");
let seq = 0;
const key = (l: string) => `day-${l}-${RUN}-${++seq}`;
let orgId: string, outlet: string, table: string, kg: string, paneer: string, onion: string, tikka: string, v1: string, v2: string;
let owner: AccessContext, manager: AccessContext, store: AccessContext, cashier: AccessContext, kitchen: AccessContext;
const role = (r: string): AccessContext => ({ userId: `${r}-${RUN}`, organizationId: orgId, outletIds: [outlet], roles: [r], outletRoles: { [outlet]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const onHand = async (m: string) => num(await currentQuantity(prisma, owner, outlet, m));
/** What this day leaves in the database, per table, for this restaurant only. */
async function footprint(db: PrismaClient) {
  const where = { organizationId: orgId };
  return {
    orders: await db.order.count({ where }), payments: await db.payment.count({ where }), refunds: await db.refund.count({ where }), invoices: await db.taxInvoice.count({ where }),
    ledger: await db.inventoryLedger.count({ where }), rfqs: await db.rfq.count({ where }), awards: await db.rfqAward.count({ where }), pos: await db.purchaseOrder.count({ where }),
    reservations: await db.reservation.count({ where }), alerts: await db.replenishmentAlert.count({ where }), printJobs: await db.printJob.count({ where }),
    collected: (await db.payment.findMany({ where: { ...where, status: { in: ["SUCCESS", "PARTIAL", "REFUNDED"] } }, select: { amount: true } })).reduce((s, p) => s.plus(D(p.amount)), D(0)).toFixed(2),
  };
}

const state: Record<string, string> = {};
let orderTotal = 0;

beforeAll(async () => {
  // 1-5. The owner sets up the restaurant, a table, stock items, a recipe, prices and taxes.
  orgId = (await prisma.organization.create({ data: { name: `Day Cafe ${RUN}`, legalName: "Day Cafe Pvt Ltd", timezone: "Asia/Kolkata" } })).id;
  outlet = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DAY${RUN}`, name: "Day Cafe", timezone: "Asia/Kolkata", invoiceSeries: "DAY" } })).id;
  owner = { userId: `owner-${RUN}`, organizationId: orgId, outletIds: [outlet], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };
  manager = role("MANAGER"); store = role("STORE"); cashier = role("CASHIER"); kitchen = role("KITCHEN");
  table = (await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId: outlet, code: "T1", capacity: 4 } })).id;
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  paneer = (await prisma.material.create({ data: { organizationId: orgId, sku: `PAN-${RUN}`, name: `Paneer ${RUN}`, baseUnitId: kg, reorderLevel: 2, parLevel: 6 } })).id;
  onion = (await prisma.material.create({ data: { organizationId: orgId, sku: `ONI-${RUN}`, name: `Onion ${RUN}`, baseUnitId: kg, reorderLevel: 2, parLevel: 10 } })).id;
  tikka = (await createMenuItem(owner, { name: `Paneer Tikka ${RUN}`, price: 250, taxPct: 5 })).id;
  const r = await prisma.recipe.create({ data: { organizationId: orgId, name: `Tikka ${RUN}`, outputType: "MENU_ITEM", menuItemId: tikka } });
  const v = await prisma.recipeVersion.create({ data: { organizationId: orgId, recipeId: r.id, version: 1, status: "APPROVED", yieldQty: 1 } });
  await prisma.recipeLine.create({ data: { organizationId: orgId, recipeVersionId: v.id, componentType: "MATERIAL", materialId: paneer, qty: 0.2 } });
  await prisma.recipeLine.create({ data: { organizationId: orgId, recipeVersionId: v.id, componentType: "MATERIAL", materialId: onion, qty: 0.1 } });
  // 6. Two approved suppliers.
  v1 = (await prisma.vendor.create({ data: { organizationId: orgId, name: `Dairy ${RUN}`, status: "ACTIVE", active: true } })).id;
  v2 = (await prisma.vendor.create({ data: { organizationId: orgId, name: `Veg ${RUN}`, status: "ACTIVE", active: true } })).id;
  await prisma.printer.create({ data: { organizationId: orgId, outletId: outlet, name: "Counter", role: "RECEIPT", transport: "SIMULATED", width: 32 } });
  await saveProcurementRules(owner, { autoApproveBelow: null, dualApprovalAtOrAbove: null });
}, 120000);
afterAll(async () => { await prisma.$disconnect(); });

describe("one restaurant day", () => {
  it("7-14 purchase request -> RFQ to two suppliers -> per-item award -> two POs approved -> goods received -> stock up", async () => {
    const ind = await createIndent(store, { outletId: outlet, lines: [{ materialId: paneer, qty: 5 }, { materialId: onion, qty: 10 }] });
    await transitionIndent(store, ind.id, "SUBMITTED");
    await transitionIndent(manager, ind.id, "APPROVED");
    const { rfq } = await createRfqFromIndent(store, ind.id, { vendorIds: [v1, v2], requirements: "Fresh, chilled" }, key("rfq"));
    await issueRfq(store, rfq.id);
    expect((await exportRfqCsv(prisma, store, rfq.id, v1)).csv).toContain(`Paneer ${RUN}`);
    for (const v of [v1, v2]) await markRfqShared(store, rfq.id, v, { via: "PRINTED_HANDED" });
    const line = (m: string) => rfq.lines.find((l) => l.materialId === m)!.id;
    const q1 = (await recordRfqQuote(store, rfq.id, { vendorId: v1, lines: [{ rfqLineId: line(paneer), qty: 5, unitPrice: 300, taxPct: 5 }, { rfqLineId: line(onion), qty: 10, unitPrice: 45, taxPct: 0 }] }, key("q1"))).quote;
    const q2 = (await recordRfqQuote(store, rfq.id, { vendorId: v2, lines: [{ rfqLineId: line(paneer), qty: 5, unitPrice: 320, taxPct: 5 }, { rfqLineId: line(onion), qty: 10, unitPrice: 30, taxPct: 0 }] }, key("q2"))).quote;
    const cmp = await compareRfq(prisma, store, rfq.id);
    expect(cmp.lines.find((l) => l.materialId === paneer)!.offers.find((o) => o.lowestLanded)!.vendorId).toBe(v1);
    expect(cmp.lines.find((l) => l.materialId === onion)!.offers.find((o) => o.lowestLanded)!.vendorId).toBe(v2);
    await awardRfq(manager, rfq.id, { awards: [{ quoteLineId: q1.lines.find((l) => l.rfqLineId === line(paneer))!.id }, { quoteLineId: q2.lines.find((l) => l.rfqLineId === line(onion))!.id }] });
    const { purchaseOrders } = await convertRfqToPurchaseOrders(store, rfq.id);
    expect(purchaseOrders).toHaveLength(2);
    for (const po of purchaseOrders) {
      await transitionPurchaseOrder(store, po.id, "SUBMITTED");
      await transitionPurchaseOrder(manager, po.id, "APPROVED");
      await transitionPurchaseOrder(store, po.id, "ORDERED");
      const grn = await createGRN(store, { outletId: outlet, vendorId: po.vendorId, poId: po.id, lines: po.lines.map((l) => ({ materialId: l.materialId, qty: num(l.qty), rate: num(l.rate) })) }, undefined, key("grn"));
      await postGRN(store, grn.id);
    }
    expect(await onHand(paneer)).toBe(5);
    expect(await onHand(onion)).toBe(10);
    // 14. Replenishment recalculated: nothing to buy now.
    expect((await computeReorder(prisma, manager, { outletId: outlet })).rows.map((r) => r.materialId)).not.toContain(paneer);
  });

  it("15-19 a booking is checked in and seated; the cashier orders; the kitchen cooks it", async () => {
    const booking = await createReservation(cashier, { outletId: outlet, tableId: table, partySize: 3, reservedAt: new Date(Date.now() + 5 * 60000), guestName: "Day Guest", notes: "No onion in one" });
    await checkInReservation(cashier, booking.id);
    await seatReservation(cashier, booking.id);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: booking.id } })).status).toBe("SEATED");
    state.booking = booking.id;
    const order = await placeOrder(cashier, { outletId: outlet, channel: "DINE_IN", tableId: table, submit: true, items: [{ menuItemId: tikka, qty: 4 }] } as never);
    state.order = order.id;
    orderTotal = num((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).total);
    expect(orderTotal).toBe(1050); // 4 x 250 + 5 %
    expect((await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).notes).toMatch(/Booking note: No onion in one/);
    const kots = await prisma.kot.findMany({ where: { orderId: order.id } });
    expect(kots).toHaveLength(1);
    for (const to of ["ACCEPTED", "PREPARING", "READY"] as const) await updateKOTStatus(kitchen, kots[0].id, to);
    await updateKOTStatus(owner, kots[0].id, "SERVED");
    expect((await prisma.kot.findUniqueOrThrow({ where: { id: kots[0].id } })).status).toBe("SERVED");
  });

  it("20-24 the bill is shared by 2: share 1 by card with its acknowledgment, share 2 in cash with change; one invoice; stock used once", async () => {
    const next1 = await getNextShare(cashier, state.order, { count: 2 });
    const p1 = await createPayment(cashier, state.order, { method: "CARD", amount: Number(next1.amount), share: { index: 1, count: 2 }, idempotencyKey: key("s1") });
    await verifyPayment(cashier, p1.id);
    state.p1 = p1.id;
    const ack = await getPaymentAck(prisma, cashier, p1.id);
    expect(ack.payment.status).toBe("SUCCESS");
    expect((await printPaymentAck(cashier, p1.id)).duplicate).toBeFalsy();
    expect(await prisma.printJob.findMany({ where: { organizationId: orgId, sourceType: "Payment", sourceId: p1.id }, select: { kind: true } })).toEqual([{ kind: "RECEIPT" }]);
    expect(await prisma.taxInvoice.count({ where: { orderId: state.order } })).toBe(0); // no invoice before full settlement
    expect(await onHand(paneer)).toBe(5); // nothing consumed yet
    const next2 = await getNextShare(cashier, state.order, { count: 2 });
    const p2 = await createPayment(cashier, state.order, { method: "CASH", amount: Number(next2.amount), share: { index: 2, count: 2 }, tendered: 600, idempotencyKey: key("s2") } as never);
    const v2r = await verifyPayment(cashier, p2.id);
    expect(v2r.orderSettled).toBe(true);
    await settleAfterCommit();
    expect(Number(next1.amount) + Number(next2.amount)).toBe(orderTotal);
    expect(await prisma.taxInvoice.count({ where: { orderId: state.order, kind: "INVOICE" } })).toBe(1);
    expect(await onHand(paneer)).toBeCloseTo(4.2, 6); // 4 x 200 g, once
    expect(await onHand(onion)).toBeCloseTo(9.6, 6);
    const cash = await prisma.payment.findUniqueOrThrow({ where: { id: p2.id } });
    expect(num(cash.tendered!)).toBe(600); // ₹600 handed over for a ₹525 share: ₹75 change
    expect(num(cash.amount)).toBe(Number(next2.amount));
  });

  it("25-26 a partial refund makes one credit note; reports reconcile with the payments", async () => {
    await refundPayment(manager, state.p1, { amount: 100, reason: "one dish sent back", idempotencyKey: key("rf") });
    expect(await prisma.taxInvoice.count({ where: { orderId: state.order, kind: "CREDIT_NOTE" } })).toBe(1);
    expect(await onHand(paneer)).toBeCloseTo(4.2, 6); // a money refund puts nothing back in stock
    const svp = await runReport(prisma, owner, "SALES_VS_PAYMENTS", { outletId: outlet });
    expect(svp.rows[0]).toMatchObject({ orders: 1, sales: orderTotal, collected: orderTotal, refunded: 100, netCollected: orderTotal - 100 });
  });

  it("27-28 wastage brings paneer below its reorder point; the replenishment check tells the buyers once", async () => {
    await recordWastage(store, { outletId: outlet, materialId: paneer, quantity: 2.7, note: "spoiled batch" } as never);
    expect(await onHand(paneer)).toBeCloseTo(1.5, 6);
    const r = await evaluateReplenishmentNow(manager, outlet);
    expect(r.told).toBe(1);
    expect((await listReplenishmentAlerts(prisma, manager, outlet)).find((a) => a.materialId === paneer)).toMatchObject({ status: "OPEN" });
    expect((await evaluateReplenishmentNow(manager, outlet)).told).toBe(0); // not again
    expect(await prisma.notification.count({ where: { organizationId: orgId, type: "REPLENISHMENT" } })).toBe(1);
  });

  it("29 the party leaves and the day is closed against what was counted", async () => {
    await completeReservation(cashier, state.booking);
    expect((await prisma.reservation.findUniqueOrThrow({ where: { id: state.booking } })).status).toBe("COMPLETED");
    let day = await dailyClosing(prisma, owner, outlet, new Date());
    expect(day.unsettledOrders).toBe(0);
    await saveDailyReconciliation(owner, { outletId: outlet, businessDate: new Date(), actuals: day.collections.map((c) => ({ method: c.method as never, actual: c.expected })), finalize: true });
    day = await dailyClosing(prisma, owner, outlet, new Date());
    expect(day).toMatchObject({ readyToClose: true, blockers: [] });
    expect(day.collections.reduce((s, c) => s + c.expected, 0)).toBeCloseTo(orderTotal - 100, 2);
  });

  it.skipIf(pg)("30-34 a verified backup; a restart; the backup restored in another folder holds the same day", async () => {
    const before = await footprint(prisma);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "restora-day-"));
    const clients: PrismaClient[] = [];
    const open: ClientFactory = (file) => { const c = new PrismaClient({ datasources: { db: { url: `${sqliteUrl(file)}?connection_limit=1` } }, log: ["error"] }); clients.push(c); return c; };
    try {
      const manifest = await createVerifiedBackup({ db: prisma, open, backupDir: path.join(tmp, "backups"), reason: "manual", appVersion: "1.0.0-rc.5-test" });
      const file = path.isAbsolute(manifest.file) ? manifest.file : path.join(tmp, "backups", path.basename(manifest.file));
      expect(await verifyBackupFile(open, file)).toMatchObject({ ok: true });
      expect(manifest.migrations).toEqual(loadMigrations(path.join(process.cwd(), "prisma", "migrations")).map((m) => m.name));
      // 31-32. Restart: the app stops; the file is all that remains.
      await prisma.$disconnect();
      await prisma.$connect();
      expect(await footprint(prisma)).toEqual(before);
      // 33-34. Restore into a separate data folder (never over the running database) and check it.
      const restored = path.join(tmp, "restore", "aharos.db");
      fs.mkdirSync(path.dirname(restored), { recursive: true });
      fs.copyFileSync(file, restored);
      const db = open(restored) as unknown as PrismaClient;
      expect((await db.$queryRawUnsafe<Array<{ integrity_check: string }>>("PRAGMA integrity_check"))[0].integrity_check).toBe("ok");
      expect(await db.$queryRawUnsafe<unknown[]>("PRAGMA foreign_key_check")).toEqual([]);
      expect(await footprint(db)).toEqual(before);
    } finally {
      await Promise.all(clients.map((c) => c.$disconnect().catch(() => undefined)));
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
