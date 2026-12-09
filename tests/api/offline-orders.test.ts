/**
 * rc.10 offline billing, slice 2 (docs/rc10-offline-billing-plan.md §3.4): the cloud receives bills a counter made
 * offline. Exactly once, as billed, invoice numbers gap-free in the counter's series, times of the sale, flagged (never
 * silently changed) when they differ from today's menu or arrive after the day closed.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import { prisma } from "@/server/db/client";
import { POST } from "@/app/api/desktop/offline-orders/route";
import { createPrintStation, revokePrintStation, setStationOffline } from "@/server/services/printStations";
import { authenticateCounter, parseCounterInvoice, receiveOfflineOrder, skipCounterInvoiceNumber, type OfflineOrderInput } from "@/server/services/offlineOrders";
import { createMenuItem } from "@/server/services/menu";
import { calculateOrderTotals, totalsItemOf } from "@/server/services/orders";
import { outletBusinessDay } from "@/server/services/businessDay";
import { num } from "@/domain/money";
import { makeEnv, type Env } from "../domain/growthSupport";

const RUN = Date.now().toString(36);
const flag = process.env.PRINT_STATIONS_ENABLED;
let env: Env, token: string, stationId: string, cashierId: string, teaId: string, cakeId: string;
const hourAgo = () => new Date(Date.now() - 60 * 60_000);

afterEach(() => {
  if (flag === undefined) delete process.env.PRINT_STATIONS_ENABLED;
  else process.env.PRINT_STATIONS_ENABLED = flag;
});

async function user(name: string, role: string) {
  const u = await prisma.user.create({ data: { organizationId: env.orgId, email: `${name}-${RUN}@t.local`, name, passwordHash: "x" } });
  await prisma.membership.create({ data: { organizationId: env.orgId, userId: u.id, outletId: env.outletA, role } });
  return u.id;
}

let seq = 0;
/** A paid offline bill for the given lines, priced as the counter would, with the next invoice number unless given. */
function bill(lines: Array<{ id: string; name: string; qty: number; price: number; tax?: number }>, over: Partial<OfflineOrderInput> & { invoiceSeq?: number } = {}): OfflineOrderInput {
  const at = hourAgo().toISOString();
  const items = lines.map((l) => ({ kind: "ITEM" as const, menuItemId: l.id, name: l.name, qty: l.qty, unitPrice: l.price, discount: 0, taxPct: l.tax ?? 5, modifiers: [] }));
  const disc = over.discount?.amount ?? 0;
  const t = calculateOrderTotals(items.map((i) => totalsItemOf(i)), disc);
  const total = num(t.total);
  const n = over.invoiceSeq ?? ++seq;
  const { invoiceSeq: _ignored, ...rest } = over;
  return {
    opId: randomUUID(), orderId: randomUUID(), channel: "TAKEAWAY", status: "PAID", createdAt: at, billedAt: at, paidAt: at,
    actor: { userId: cashierId, name: "Asha" }, items, totals: { subtotal: num(t.subtotal), tax: num(t.tax), total },
    payments: [{ method: "CASH", amount: total, at }], invoiceNumber: `CT1/2627/${String(n).padStart(5, "0")}`, token: `T1-${n}`, kotNumbers: [`T1-000${n}`],
    ...rest,
  };
}
const send = (body: unknown, tok = token) =>
  POST(new Request("https://restora.test/api/desktop/offline-orders", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify(body) }));
const counter = async () => (await authenticateCounter(token))!;

beforeAll(async () => {
  env = await makeEnv("Offl");
  const s = await createPrintStation(env.owner, { outletId: env.outletA, name: "Till 1" });
  token = s.token;
  stationId = s.station.id;
  await setStationOffline(env.owner, stationId, { enabled: true, series: "CT1" });
  cashierId = await user("asha", "CASHIER");
  teaId = (await createMenuItem(env.owner, { name: `Tea ${RUN}`, price: 40, taxPct: 5 } as never)).id;
  cakeId = (await createMenuItem(env.owner, { name: `Cake ${RUN}`, price: 120, taxPct: 5 } as never)).id;
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("receiving a paid offline bill", () => {
  it("stores it as billed, with the counter's invoice number and the times of the sale", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    const b = bill([{ id: teaId, name: "Tea", qty: 2, price: 40 }, { id: cakeId, name: "Cake", qty: 1, price: 120 }]);
    const res = await send(b);
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data).toMatchObject({ outcome: "APPLIED", invoiceNumber: "CT1/2627/00001", reviewItems: 0 });
    const o = await prisma.order.findUniqueOrThrow({ where: { id: data.orderId }, include: { items: true, payments: true } });
    expect(o).toMatchObject({ status: "PAID", source: "POS", externalRef: `offline:${b.orderId}`, invoiceNo: "CT1/2627/00001", token: "T1-1", createdById: cashierId });
    expect(o.paidAt?.toISOString()).toBe(new Date(b.paidAt!).toISOString());
    expect(num(o.total)).toBe(b.totals.total);
    expect(o.items.map((i) => i.name).sort()).toEqual(["Cake", "Tea"]);
    expect(o.payments).toHaveLength(1);
    expect(o.payments[0]).toMatchObject({ method: "CASH", status: "SUCCESS" });
    expect(o.stockConsumed).toBe(true); // stock moved once, at the sale time (consumeInventoryForOrder with at = paidAt)
    const inv = await prisma.taxInvoice.findFirstOrThrow({ where: { orderId: o.id } });
    expect(inv).toMatchObject({ number: "CT1/2627/00001", fiscalYear: "2026-27", seq: 1 });
    expect(inv.issuedAt.toISOString()).toBe(new Date(b.paidAt!).toISOString());
    const st = await prisma.printStation.findUniqueOrThrow({ where: { id: stationId } });
    expect(st.offlineLastSyncAt).not.toBeNull();
  });

  it("the same bill sent again, or twice at once, is stored once", async () => {
    const b = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }]);
    const c = await counter();
    const [x, y] = await Promise.all([receiveOfflineOrder(c, b), receiveOfflineOrder(c, b)]);
    expect([x.outcome, y.outcome].sort()).toEqual(["ALREADY", "APPLIED"]);
    expect(x.orderId).toBe(y.orderId);
    const again = await receiveOfflineOrder(c, b);
    expect(again).toMatchObject({ outcome: "ALREADY", orderId: x.orderId, invoiceNumber: b.invoiceNumber });
    expect(await prisma.order.count({ where: { externalRef: `offline:${b.orderId}` } })).toBe(1);
    expect(await prisma.taxInvoice.count({ where: { number: b.invoiceNumber, outletId: env.outletA } })).toBe(1);
    expect(await prisma.payment.count({ where: { orderId: x.orderId } })).toBe(1);
  });

  it("the same counter order under a new operation id is refused", async () => {
    const b = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }]);
    await receiveOfflineOrder(await counter(), b);
    await expect(receiveOfflineOrder(await counter(), { ...b, opId: randomUUID() })).rejects.toThrow(/already received/);
  });
});

describe("invoice numbers stay gap-free", () => {
  it("a skipped number, a repeated number or another series is refused, and nothing is saved", async () => {
    const before = await prisma.order.count({ where: { outletId: env.outletA } });
    const skip = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }], { invoiceSeq: seq + 2 });
    await expect(receiveOfflineOrder(await counter(), skip)).rejects.toThrow(/out of order: the next number of CT1 is CT1\/2627\/0000/);
    await expect(receiveOfflineOrder(await counter(), bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }], { invoiceSeq: 1 }))).rejects.toThrow(/out of order/);
    const other = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }]);
    seq--;
    await expect(receiveOfflineOrder(await counter(), { ...other, invoiceNumber: other.invoiceNumber!.replace("CT1", "CT2") })).rejects.toThrow(/not in this counter's series \(CT1\)/);
    await expect(receiveOfflineOrder(await counter(), { ...other, invoiceNumber: "garbage" })).rejects.toThrow(/form CT1/);
    expect(await prisma.order.count({ where: { outletId: env.outletA } })).toBe(before);
    expect(parseCounterInvoice("CT1/2627/00012")).toEqual({ series: "CT1", fiscalYear: "2026-27", seq: 12 });
    expect(parseCounterInvoice("CT1/2628/00012")).toBeNull();
  });

  it("the refused bill is accepted once it is the next number", async () => {
    const r = await receiveOfflineOrder(await counter(), bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }]));
    expect(r.outcome).toBe("APPLIED");
  });
});

describe("bills that do not add up are refused, never corrected", () => {
  it("totals that do not follow from the lines", async () => {
    const b = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }]);
    seq--;
    process.env.PRINT_STATIONS_ENABLED = "1";
    const res = await send({ ...b, totals: { ...b.totals, total: b.totals.total + 1 } });
    expect(res.status).toBe(422);
    expect((await res.json()).error.message).toMatch(/does not add up/);
  });

  it("payments that do not equal the bill; a paid bill without invoice number; a cancelled bill with money", async () => {
    const b = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }]);
    seq--;
    const c = await counter();
    await expect(receiveOfflineOrder(c, { ...b, payments: [{ method: "CASH", amount: 1, at: b.paidAt! }] })).rejects.toThrow(/do not equal/);
    await expect(receiveOfflineOrder(c, { ...b, invoiceNumber: undefined })).rejects.toThrow(/invoice number/);
    await expect(receiveOfflineOrder(c, { ...b, status: "CANCELLED", cancelReason: "guest left" })).rejects.toThrow(/no payments/);
  });

  it("a bill from the future (wrong counter clock) is refused", async () => {
    const b = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }], { createdAt: new Date(Date.now() + 3_600_000).toISOString() });
    seq--;
    await expect(receiveOfflineOrder(await counter(), b)).rejects.toThrow(/future/);
  });
});

describe("kept as billed, flagged for the Owner", () => {
  it("a price changed while the counter was offline: stored at the billed price, one review item", async () => {
    await prisma.menuItem.update({ where: { id: cakeId }, data: { price: 150 } });
    const r = await receiveOfflineOrder(await counter(), bill([{ id: cakeId, name: "Cake", qty: 1, price: 120 }]));
    expect(r.reviewItems).toBe(1);
    const line = await prisma.orderItem.findFirstOrThrow({ where: { orderId: r.orderId } });
    expect(num(line.unitPrice)).toBe(120);
    const a = await prisma.anomaly.findFirstOrThrow({ where: { organizationId: env.orgId, type: "OFFLINE_BILL_REVIEW", entityId: r.orderId } });
    expect(a.severity).toBe("MEDIUM");
    expect(a.message).toMatch(/billed at ₹120, menu price now ₹150/);
  });

  it("a bill whose business day is already closed is accepted and flagged HIGH", async () => {
    const day = await outletBusinessDay(prisma, env.owner, env.outletA, hourAgo());
    const close = await prisma.dayClose.create({ data: { organizationId: env.orgId, outletId: env.outletA, businessDate: day.key, snapshot: "{}", revision: 99 } });
    try {
      const r = await receiveOfflineOrder(await counter(), bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }]));
      expect(r.outcome).toBe("APPLIED");
      const a = await prisma.anomaly.findFirstOrThrow({ where: { organizationId: env.orgId, type: "OFFLINE_BILL_REVIEW", entityId: r.orderId } });
      expect(a.severity).toBe("HIGH");
      expect(a.message).toMatch(/already closed/);
    } finally {
      await prisma.dayClose.delete({ where: { id: close.id } });
    }
  });

  it("a person who lost POS access since: the bill (and the money) is kept, and flagged", async () => {
    const leaver = await user("ravi", "CASHIER");
    await prisma.membership.updateMany({ where: { userId: leaver }, data: { active: false } });
    const r = await receiveOfflineOrder(await counter(), bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }], { actor: { userId: leaver, name: "Ravi" } }));
    expect(r.reviewItems).toBe(1);
    const a = await prisma.anomaly.findFirstOrThrow({ where: { type: "OFFLINE_BILL_REVIEW", entityId: r.orderId } });
    expect(a.message).toMatch(/Ravi no longer has POS access/);
  });

  it("a person from another restaurant is refused", async () => {
    const b = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }], { actor: { userId: "nobody-here", name: "X" } });
    seq--;
    await expect(receiveOfflineOrder(await counter(), b)).rejects.toThrow(/not part of this restaurant/);
  });

  it("an offline discount is recorded with its reason and person, for the discount report", async () => {
    const r = await receiveOfflineOrder(await counter(), bill([{ id: teaId, name: "Tea", qty: 2, price: 40 }], { discount: { amount: 10, reason: "REGULAR_GUEST" } as never }));
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "Order", entityId: r.orderId, action: "UPDATE" } });
    expect(JSON.parse(audit.after!)).toMatchObject({ discount: 10, reason: "REGULAR_GUEST", offline: true });
    expect(audit.actorId).toBe(cashierId);
  });
});

describe("cancelled offline bills", () => {
  it("are kept for the audit trail, with no invoice number, payment or stock", async () => {
    const b = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }], { status: "CANCELLED", paidAt: undefined, payments: [], invoiceNumber: undefined, cancelReason: "guest left before serving" });
    seq--;
    const r = await receiveOfflineOrder(await counter(), b);
    expect(r).toMatchObject({ outcome: "APPLIED", invoiceNumber: null });
    const o = await prisma.order.findUniqueOrThrow({ where: { id: r.orderId } });
    expect(o).toMatchObject({ status: "CANCELLED", invoiceNo: null, stockConsumed: false });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "Order", entityId: r.orderId, action: "CREATE" } });
    expect(JSON.parse(audit.after!)).toMatchObject({ offline: true, cancelReason: "guest left before serving" });
  });
});

describe("who may send", () => {
  it("no token: 401; an unknown token: 401; servers without stations: 404", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    expect((await send({}, "")).status).toBe(401);
    expect((await send({}, "a".repeat(64))).status).toBe(401);
    delete process.env.PRINT_STATIONS_ENABLED;
    expect((await send({})).status).toBe(404);
  });

  it("a revoked counter: bills made before the revocation are taken, later ones refused", async () => {
    const s = await createPrintStation(env.owner, { outletId: env.outletA, name: "Till R" });
    await setStationOffline(env.owner, s.station.id, { enabled: true, series: "CT9" });
    const madeBefore = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }], { invoiceNumber: "CT9/2627/00001" });
    seq--;
    await revokePrintStation(env.owner, s.station.id);
    const c = (await authenticateCounter(s.token))!;
    expect(c.revokedAt).not.toBeNull();
    const taken = await receiveOfflineOrder(c, madeBefore);
    expect(taken.outcome).toBe("APPLIED");
    const flagged = await prisma.anomaly.findFirstOrThrow({ where: { type: "OFFLINE_BILL_REVIEW", entityId: taken.orderId } });
    expect(flagged.severity).toBe("HIGH"); // its time comes from the counter: always reviewed
    const madeAfter = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }], { invoiceNumber: "CT9/2627/00002", createdAt: new Date().toISOString(), paidAt: new Date().toISOString() });
    seq--;
    await expect(receiveOfflineOrder(c, madeAfter)).rejects.toThrow(/revoked/);
  });

  it("another restaurant's counter cannot write into this one", async () => {
    const s = await createPrintStation(env.foreign, { outletId: env.foreign.outletIds[0], name: "Foreign till" });
    await setStationOffline(env.foreign, s.station.id, { enabled: true, series: "CT1" });
    const c = (await authenticateCounter(s.token))!;
    const b = bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }], { invoiceNumber: "CT1/2627/00001" });
    seq--;
    await expect(receiveOfflineOrder(c, b)).rejects.toThrow(/not part of this restaurant/);
  });
});

describe("a refused bill does not stop the series for ever (Owner)", () => {
  it("the Owner records the stuck number as cancelled with a reason; the next bill then goes through", async () => {
    const next = seq + 1;
    const stuck = `CT1/2627/${String(next).padStart(5, "0")}`;
    await expect(skipCounterInvoiceNumber(env.cashier, stationId, { number: stuck, reason: "bill did not add up on the counter" })).rejects.toThrow();
    await expect(skipCounterInvoiceNumber(env.owner, stationId, { number: `CT1/2627/${String(next + 1).padStart(5, "0")}`, reason: "bill did not add up on the counter" })).rejects.toThrow(/Only the next number/);
    await expect(skipCounterInvoiceNumber(env.owner, stationId, { number: stuck, reason: "short" })).rejects.toThrow();
    await expect(skipCounterInvoiceNumber(env.owner, stationId, { number: stuck, reason: "bill did not add up on the counter" })).resolves.toEqual({ number: stuck, cancelled: true });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "CounterInvoiceNumber", entityId: stuck } });
    expect(JSON.parse(audit.after!)).toMatchObject({ reason: "bill did not add up on the counter", counter: "Till 1" });
    seq++; // that number is used up
    const r = await receiveOfflineOrder(await counter(), bill([{ id: teaId, name: "Tea", qty: 1, price: 40 }]));
    expect(r.invoiceNumber).toBe(`CT1/2627/${String(next + 1).padStart(5, "0")}`);
  });
});
