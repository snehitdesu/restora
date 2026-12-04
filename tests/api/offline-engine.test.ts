/**
 * rc.10 offline billing, slices 4-6: the counter side. The cloud's snapshot (what the counter keeps), its import into
 * the counter's engine, the offline permission gate, the end-of-day stop, and the outbox: bills made by the ordinary
 * billing code become frozen operations, sent cancelled-first then paid in invoice order, halting at a refused one,
 * and the cloud accepts them exactly as the counter made them (round trip through receiveOfflineOrder).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { prisma } from "@/server/db/client";
import { desktopSync } from "@/server/sync/desktopDb";
import { createPrintStation, setStationOffline } from "@/server/services/printStations";
import { authenticateCounter, receiveOfflineOrder, type OfflineOrderInput } from "@/server/services/offlineOrders";
import { buildOfflineSnapshot, OFFLINE_NO_PASSWORD } from "@/server/services/offlineSnapshot";
import { assertMayBillOffline, buildOutbox, importSnapshot, nextOutbox, openOfflineSession, outboxPending, recordOutboxResult } from "@/server/services/offlineEngine";
import { createMenuItem } from "@/server/services/menu";
import { cancelOrder, placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { can } from "@/server/auth/rbac";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { makeEnv, type Env } from "../domain/growthSupport";

const RUN = Date.now().toString(36);
const saved = { flag: process.env.AHAROS_OFFLINE_COUNTER, state: process.env.AHAROS_OFFLINE_STATE_FILE };
let env: Env, counterOutlet: string, cloudOutlet: string, teaId: string, staffId: string;

afterEach(() => {
  for (const [k, v] of [["AHAROS_OFFLINE_COUNTER", saved.flag], ["AHAROS_OFFLINE_STATE_FILE", saved.state]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

/** A bill made by the ordinary billing code at the counter's outlet (invoice series CT1), paid by UPI. */
async function counterBill(qty = 1) {
  const o = await placeOrder(env.owner, { outletId: counterOutlet, channel: "TAKEAWAY", submit: false, items: [{ menuItemId: teaId, qty }] } as never);
  const total = Number((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total);
  const p = await createPayment(env.owner, o.id, { method: "UPI", amount: total });
  await verifyPayment(env.owner, p.id);
  await settleAfterCommit();
  await prisma.order.update({ where: { id: o.id }, data: { createdById: staffId } });
  return o.id;
}

beforeAll(async () => {
  env = await makeEnv("Engn");
  counterOutlet = env.outletA;
  cloudOutlet = env.outletB;
  const u = await prisma.user.create({ data: { organizationId: env.orgId, email: `meena-${RUN}@t.local`, name: "Meena", passwordHash: "real-hash-never-copied", recoveryKeyHash: "rk", phone: "9000000001" } });
  await prisma.membership.create({ data: { organizationId: env.orgId, userId: u.id, outletId: counterOutlet, role: "CASHIER" } });
  await prisma.membership.create({ data: { organizationId: env.orgId, userId: u.id, outletId: cloudOutlet, role: "CASHIER" } });
  staffId = u.id;
  teaId = (await createMenuItem(env.owner, { name: `Tea ${RUN}`, price: 40, taxPct: 5 } as never)).id;
  await prisma.outlet.update({ where: { id: counterOutlet }, data: { guestQrToken: `qr-${RUN}` } });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the snapshot a counter keeps (cloud side)", () => {
  it("only this outlet's billing data; never passwords, recovery keys, e-mails, phones or the guest-QR token", async () => {
    const s = await createPrintStation(env.owner, { outletId: counterOutlet, name: "Snap till" });
    const counter = (await authenticateCounter(s.token))!;
    await expect(buildOfflineSnapshot(counter)).rejects.toThrow(/Offline billing is off/);
    await setStationOffline(env.owner, s.station.id, { enabled: true, series: "CT4" });
    const snap = await buildOfflineSnapshot(counter);
    expect(snap.counter).toMatchObject({ series: "CT4", outletId: counterOutlet, organizationId: env.orgId });
    expect(snap.tables.outlet).toHaveLength(1);
    expect(snap.tables.outlet[0].guestQrToken).toBeNull();
    const meena = snap.tables.user.find((r) => r.id === staffId)!;
    expect(meena).toMatchObject({ passwordHash: OFFLINE_NO_PASSWORD, recoveryKeyHash: null, phone: null, email: `${staffId}@offline.counter` });
    const text = JSON.stringify(snap);
    for (const secret of ["real-hash-never-copied", `meena-${RUN}@t.local`, `qr-${RUN}`]) expect(text).not.toContain(secret);
    expect(snap.tables.menuItem.some((r) => r.id === teaId)).toBe(true);
    expect(snap.tables.printer.every((r) => r.outletId === counterOutlet)).toBe(true);
  });
});

describe("importing it into the counter's engine", () => {
  it("the outlet's series becomes the counter's; the invoice counter never goes below the cloud's, nor back down; unknown columns are ignored", async () => {
    const s = await createPrintStation(env.owner, { outletId: counterOutlet, name: "Import till" });
    await setStationOffline(env.owner, s.station.id, { enabled: true, series: "CT1" });
    const snap = await buildOfflineSnapshot((await authenticateCounter(s.token))!);
    snap.invoice.lastNumber = 7;
    snap.tables.menuItem = snap.tables.menuItem.map((r) => ({ ...r, aColumnFromANewerCloud: "ignored" }));
    const r = await importSnapshot(snap);
    expect(r.invoiceLastNumber).toBe(7);
    const outlet = await prisma.outlet.findUniqueOrThrow({ where: { id: counterOutlet } });
    expect(outlet.invoiceSeries).toBe("CT1");
    // A later snapshot with a smaller cloud number (bills not yet sent) never lowers it.
    snap.invoice.lastNumber = 2;
    expect((await importSnapshot(snap)).invoiceLastNumber).toBe(7);
    await prisma.invoiceSequence.update({ where: { outletId_fiscalYear_kind: { outletId: counterOutlet, fiscalYear: snap.invoice.fiscalYear, kind: "INVOICE" } }, data: { lastNumber: 0 } });
  });

  it("an offline session is only for a person on the counter's staff list", async () => {
    const sess = await openOfflineSession(env.orgId, staffId);
    expect(sess.token).toMatch(/.{20,}/);
    const row = await prisma.session.findFirstOrThrow({ where: { id: sess.sessionId } });
    expect(row.authMethod).toBe("OFFLINE");
    await expect(openOfflineSession(env.orgId, "someone-else")).rejects.toThrow(/staff list/);
    await expect(openOfflineSession(env.foreign.organizationId, staffId)).rejects.toThrow(/staff list/); // another restaurant's person is not on this list
  });
});

describe("offline-counter mode", () => {
  it("only taking orders, tickets, bills, payments, discounts and cancelling are allowed; refunds, menu, settings, reports, day close are not", () => {
    process.env.AHAROS_OFFLINE_COUNTER = "1";
    for (const p of ["order.create", "payment.take", "order.discount", "order.cancel", "kot.update"] as const) expect(can(env.owner, p, counterOutlet)).toBe(true);
    for (const p of ["payment.refund", "menu.manage", "menu.price_override", "finance.reconcile", "reports.view", "staff.manage", "inventory.adjust", "org.manage"] as const) expect(can(env.owner, p, counterOutlet)).toBe(false);
    delete process.env.AHAROS_OFFLINE_COUNTER;
    expect(can(env.owner, "payment.refund", counterOutlet)).toBe(true);
  });

  it("new orders stop at the end of the business day the counter went offline in", async () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "offl-")), "state.json");
    process.env.AHAROS_OFFLINE_COUNTER = "1";
    process.env.AHAROS_OFFLINE_STATE_FILE = file;
    fs.writeFileSync(file, JSON.stringify({ offlineSince: new Date(Date.now() - 3_600_000).toISOString(), billUntil: new Date(Date.now() + 3_600_000).toISOString() }));
    expect(() => assertMayBillOffline()).not.toThrow();
    fs.writeFileSync(file, JSON.stringify({ offlineSince: new Date(Date.now() - 3_600_000).toISOString(), billUntil: new Date(Date.now() - 60_000).toISOString() }));
    expect(() => assertMayBillOffline()).toThrow(/stopped for today/);
    await expect(placeOrder(env.owner, { outletId: counterOutlet, channel: "TAKEAWAY", submit: false, items: [{ menuItemId: teaId, qty: 1 }] } as never)).rejects.toThrow(/stopped for today/);
  });
});

describe("the outbox and the round trip to the cloud", () => {
  let cloudCounter: Awaited<ReturnType<typeof authenticateCounter>>;
  beforeAll(async () => {
    // The cloud's view of this counter: a station with series CT1 at another outlet of the same restaurant (one test
    // database plays both sides; the counter's bills were made at counterOutlet with the same series).
    await prisma.outlet.update({ where: { id: counterOutlet }, data: { invoiceSeries: "CT1" } });
    const s = await createPrintStation(env.owner, { outletId: cloudOutlet, name: "Till 1" });
    await setStationOffline(env.owner, s.station.id, { enabled: true, series: "CT1" });
    cloudCounter = await authenticateCounter(s.token);
  });

  it("paid bills become frozen operations in invoice order; cancelled ones go first; each is accepted by the cloud as made", async () => {
    const a = await counterBill(1);
    const b = await counterBill(2);
    const c = await placeOrder(env.owner, { outletId: counterOutlet, channel: "TAKEAWAY", submit: false, items: [{ menuItemId: teaId, qty: 1 }] } as never);
    await prisma.order.update({ where: { id: c.id }, data: { createdById: staffId } });
    await cancelOrder(env.owner, c.id, "guest changed their mind");
    expect(await buildOutbox(env.orgId)).toBeGreaterThanOrEqual(3);
    expect(await buildOutbox(env.orgId)).toBe(0); // frozen once
    const { items, halted } = await nextOutbox(env.orgId);
    expect(halted).toBeNull();
    const mine = items.filter((i) => [a, b, c.id].includes(i.payload.orderId));
    expect(mine.map((i) => i.payload.status)).toEqual(["CANCELLED", "PAID", "PAID"]);
    const [cancelled, first, second] = mine;
    expect(first.payload.invoiceNumber).toMatch(/^CT1\/\d{4}\/00001$/);
    expect(second.payload.invoiceNumber).toMatch(/^CT1\/\d{4}\/00002$/);
    expect(cancelled.payload.cancelReason).toBe("guest changed their mind");

    for (const it of mine) {
      const r = await receiveOfflineOrder(cloudCounter!, it.payload);
      expect(r.outcome).toBe("APPLIED");
      await recordOutboxResult(env.orgId, it.opId, { outcome: r.outcome, cloudOrderId: r.orderId });
    }
    const cloudOrder = await prisma.order.findFirstOrThrow({ where: { outletId: cloudOutlet, externalRef: `offline:${b}` } });
    const local = await prisma.order.findUniqueOrThrow({ where: { id: b } });
    expect(Number(cloudOrder.total)).toBe(Number(local.total));
    expect(cloudOrder.invoiceNo).toBe(local.invoiceNo);
    // Sent again after a lost answer: the cloud says ALREADY.
    expect((await receiveOfflineOrder(cloudCounter!, second.payload)).outcome).toBe("ALREADY");
    expect((await nextOutbox(env.orgId)).items.filter((i) => [a, b, c.id].includes(i.payload.orderId))).toEqual([]);
  });

  it("a refused paid bill halts the paid queue (later bills wait); pending counts what is still on the counter", async () => {
    const x = await counterBill(1);
    const y = await counterBill(1);
    await buildOutbox(env.orgId);
    let q = await nextOutbox(env.orgId);
    const ox = q.items.find((i) => i.payload.orderId === x)!;
    await recordOutboxResult(env.orgId, ox.opId, { outcome: "CONFLICT", error: "out of order" });
    q = await nextOutbox(env.orgId);
    expect(q.halted).toMatchObject({ opId: ox.opId, error: "out of order" });
    expect(q.items.some((i) => i.payload.orderId === y)).toBe(false);
    expect(await outboxPending(env.orgId)).toBeGreaterThanOrEqual(2);
    // A network failure is a retry, not a refusal: it does not halt anything.
    const oy = (await desktopSync(prisma).syncOperation.findFirst({ where: { localOrderId: y } }))!.id;
    await recordOutboxResult(env.orgId, oy, { outcome: "RETRY", error: "offline" });
    expect((await desktopSync(prisma).syncOperation.findUniqueOrThrow({ where: { id: oy } })).status).toBe("PENDING");
  });

  it("the payload is exactly what the cloud's schema accepts (no extra or missing fields)", async () => {
    const id = await counterBill(3);
    await buildOutbox(env.orgId);
    const op = (await desktopSync(prisma).syncOperation.findFirst({ where: { localOrderId: id } }))!;
    const p = JSON.parse(op.payload) as OfflineOrderInput;
    const { offlineOrderSchema } = await import("@/server/services/offlineOrders");
    const parsedP = offlineOrderSchema.safeParse(p);
    if (!parsedP.success) console.log("ISSUES", JSON.stringify(parsedP.error.issues));
    expect(parsedP.success).toBe(true);
    expect(p.actor.userId).toBe(staffId);
    expect(p.payments).toEqual([expect.objectContaining({ method: "UPI" })]);
  });
});
