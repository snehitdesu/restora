/**
 * Printing never changes the restaurant's records (Coders' Cafe printer review, 2026-10-25).
 *
 *  - one physical printer for receipts AND kitchen tickets (two printer entries, same address), or separate printers
 *    per station: each ticket goes where its station is routed, the receipt to the receipt printer;
 *  - a printer that is off during the sale: the order, payment, kitchen ticket, invoice and stock consumption happen
 *    exactly once; the failed prints are retried, repeated, reprinted, and none of it adds an order, a payment, a KOT,
 *    an invoice or a stock movement.
 *
 * The printers are TCP endpoints speaking raw ESC/POS (the only transport the server prints to). Whether a given
 * Epson model renders the bytes is a physical test (docs/handover/epson-usb-printer-setup.md).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import net from "node:net";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { recordOpeningStock } from "@/server/services/inventory";
import { createPrinter, printReceipt, printKot, autoPrintKots, retryPrintJob } from "@/server/services/printing";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { num } from "@/domain/money";

const RUN = Date.now().toString(36);
let orgId: string, outletId: string, sys: AccessContext, manager: AccessContext, cashier: AccessContext;
let dosa: string, chai: string, rice: string;

type FakePrinter = { port: number; received: Buffer[]; server: net.Server | null };
const fake = (): FakePrinter => ({ port: 0, received: [], server: null });
const counter = fake(), kitchen = fake(), bar = fake();
function listen(p: FakePrinter, port = 0) {
  return new Promise<void>((resolve) => {
    p.server = net.createServer((s) => { const chunks: Buffer[] = []; s.on("data", (d) => chunks.push(d)); s.on("end", () => p.received.push(Buffer.concat(chunks))); });
    p.server.listen(port, "127.0.0.1", () => { p.port = (p.server!.address() as net.AddressInfo).port; resolve(); });
  });
}
const close = (p: FakePrinter) => new Promise<void>((r) => (p.server ? p.server.close(() => { p.server = null; r(); }) : r()));
const texts = (p: FakePrinter) => p.received.map((b) => b.toString("latin1"));

const role = (id: string, r: string): AccessContext => ({ userId: `${id}-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: [r], outletRoles: { [outletId]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

beforeAll(async () => {
  await Promise.all([listen(counter), listen(kitchen), listen(bar)]);
  Object.assign(process.env, { PRINTER_ALLOW_LOOPBACK: "true", PRINTER_EXTRA_PORTS: [counter.port, kitchen.port, bar.port].join(",") });
  orgId = (await prisma.organization.create({ data: { name: `Print Org ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PR${RUN}`, name: "Print Cafe" } })).id;
  sys = systemContext(orgId, [outletId]);
  manager = role("mgr", "MANAGER");
  cashier = role("cash", "CASHIER");
  await prisma.kitchenStation.create({ data: { organizationId: orgId, outletId, name: "KITCHEN" } });
  await prisma.kitchenStation.create({ data: { organizationId: orgId, outletId, name: "BAR", kind: "BAR" } });
  dosa = (await createMenuItem(sys, { name: `Dosa ${RUN}`, price: 120, taxPct: 5, station: "KITCHEN" } as never)).id;
  chai = (await createMenuItem(sys, { name: `Chai ${RUN}`, price: 40, taxPct: 5, station: "BAR" } as never)).id;
  const kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  rice = (await prisma.material.create({ data: { organizationId: orgId, sku: `rice-${RUN}`, name: `Rice ${RUN}`, baseUnitId: kg } })).id;
  const r = await prisma.recipe.create({ data: { organizationId: orgId, name: `Dosa R ${RUN}`, outputType: "MENU_ITEM", menuItemId: dosa } });
  const v = await prisma.recipeVersion.create({ data: { organizationId: orgId, recipeId: r.id, version: 1, status: "APPROVED", yieldQty: 1 } });
  await prisma.recipeLine.create({ data: { organizationId: orgId, recipeVersionId: v.id, componentType: "MATERIAL", materialId: rice, qty: 0.1, unitId: kg } });
  await recordOpeningStock(sys, { outletId, lines: [{ materialId: rice, qty: 10, rate: 60 }] });
});

afterAll(async () => {
  await Promise.all([close(counter), close(kitchen), close(bar)]);
  delete process.env.PRINTER_ALLOW_LOOPBACK;
  delete process.env.PRINTER_EXTRA_PORTS;
  await prisma.$disconnect();
});

async function paidOrder() {
  const o = await placeOrder(cashier, { outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dosa, qty: 2 }, { menuItemId: chai, qty: 1, notes: "less sugar" }] });
  const p = await createPayment(cashier, o.id, { method: "CASH", amount: num((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total) });
  await verifyPayment(cashier, p.id);
  await settleAfterCommit();
  return o.id;
}
/** What printing must never change. */
async function records(orderId: string) {
  const [orders, payments, kots, invoices, ledger] = await Promise.all([
    prisma.order.count({ where: { organizationId: orgId } }),
    prisma.payment.count({ where: { orderId } }),
    prisma.kot.count({ where: { orderId } }),
    prisma.taxInvoice.count({ where: { orderId } }),
    prisma.inventoryLedger.findMany({ where: { sourceId: orderId }, select: { qty: true } }),
  ]);
  return { orders, payments, kots, invoices, ledgerRows: ledger.length, consumed: ledger.reduce((a, l) => a + Number(l.qty), 0) };
}

describe("one printer for receipts and kitchen tickets", () => {
  it("the same Epson can be both the receipt and the KOT printer: two entries, one address", async () => {
    await createPrinter(manager, { outletId, name: `Counter receipts ${RUN}`, role: "RECEIPT", transport: "NETWORK_ESCPOS", host: "127.0.0.1", port: counter.port, width: 42 });
    const kotEntry = await createPrinter(manager, { outletId, name: `Counter KOT ${RUN}`, role: "KOT", transport: "NETWORK_ESCPOS", host: "127.0.0.1", port: counter.port, width: 42 });
    const orderId = await paidOrder();
    // Auto KOT print after the order: the station-less KOT entry prints every station's ticket on the counter printer.
    const kotJobs = await prisma.printJob.findMany({ where: { printerId: kotEntry.id, kind: "KOT" } });
    expect(kotJobs).toHaveLength(2); // one ticket per station (KITCHEN, BAR)
    expect(kotJobs.every((j) => j.status === "PRINTED")).toBe(true);
    expect((await printReceipt(cashier, orderId)).status).toBe("PRINTED");
    const all = texts(counter);
    expect(all.filter((t) => t.includes("KOT ")).length).toBe(2);
    expect(all.some((t) => t.includes("TOTAL"))).toBe(true);
    // Done with the shared setup: switch it off so the next tests route per station.
    await prisma.printer.updateMany({ where: { organizationId: orgId }, data: { active: false } });
  });
});

describe("separate printers per station", () => {
  it("kitchen items print in the kitchen, drinks at the bar, the receipt at the counter", async () => {
    await createPrinter(manager, { outletId, name: `Receipt ${RUN}`, role: "RECEIPT", transport: "NETWORK_ESCPOS", host: "127.0.0.1", port: counter.port, width: 32 });
    await createPrinter(manager, { outletId, name: `Kitchen ${RUN}`, role: "KOT", station: "KITCHEN", transport: "NETWORK_ESCPOS", host: "127.0.0.1", port: kitchen.port, width: 32 });
    await createPrinter(manager, { outletId, name: `Bar ${RUN}`, role: "KOT", station: "BAR", transport: "NETWORK_ESCPOS", host: "127.0.0.1", port: bar.port, width: 32 });
    const [k0, b0] = [kitchen.received.length, bar.received.length];
    const orderId = await paidOrder();
    const kitchenTickets = texts(kitchen).slice(k0);
    const barTickets = texts(bar).slice(b0);
    expect(kitchenTickets).toHaveLength(1);
    // 58 mm (32 columns): item lines are normal size, bold, "2x Dosa <RUN>" (Owner sample 2026-11-22).
    expect(kitchenTickets[0]).toMatch(/2x Dosa \S+/); // the order has 2 Dosa
    expect(kitchenTickets[0]).toContain(RUN);
    expect(kitchenTickets[0]).not.toContain("Chai");
    expect(barTickets).toHaveLength(1);
    expect(barTickets[0]).toContain(">> LESS SUGAR");
    expect(barTickets[0]).not.toContain("Dosa");
    // 58 mm (32 columns): no printed line is wider than the paper.
    // The printer's own commands are removed first (ESC @ / ESC E n / ESC G n / ESC a n / ESC d n / GS ! n / GS B n /
    // GS V B n / ESC p m t1 t2): what is left is exactly what prints, and it must fit the 32 columns with no slack.
    const printed = (raw: string) => raw.replace(/\x1b@|\x1b[EGad][\s\S]|\x1d[!B][\s\S]|\x1dVB[\s\S]|\x1bp[\s\S]{3}/g, "").replace(/[\x00-\x09\x0b-\x1f]/g, "");
    for (const t of [...kitchenTickets, ...barTickets]) for (const line of printed(t).split("\n")) expect(line.length, `"${line}"`).toBeLessThanOrEqual(32);
    expect((await printReceipt(cashier, orderId)).status).toBe("PRINTED");
  });
});

describe("a printer that is off never duplicates an order, payment, ticket, invoice or stock movement", () => {
  it("fails, is retried, repeated and reprinted: the records stay exactly as the sale left them", async () => {
    await close(kitchen);
    await close(counter);
    const orderId = await paidOrder();
    const sale = await records(orderId);
    expect(sale).toMatchObject({ payments: 1, kots: 2, invoices: 1, ledgerRows: 1 });
    expect(sale.consumed).toBeCloseTo(-0.2, 9); // 2 dosas x 0.1 kg, once
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe("PAID");

    const kitchenKot = await prisma.kot.findFirstOrThrow({ where: { orderId, station: { name: "KITCHEN" } } });
    const failedKot = await prisma.printJob.findFirstOrThrow({ where: { sourceId: kitchenKot.id, kind: "KOT" } });
    expect(failedKot.status).toBe("FAILED");
    const receipt = await printReceipt(cashier, orderId);
    expect(receipt.status).toBe("FAILED");

    // The cashier taps again, the order screen re-sends, auto-print runs again: no new job, nothing re-sent.
    expect(await printReceipt(cashier, orderId)).toMatchObject({ id: receipt.id, duplicate: true });
    expect(await autoPrintKots(cashier, orderId)).toBe(0);
    expect((await printKot(cashier, kitchenKot.id))[0]).toMatchObject({ id: failedKot.id, duplicate: true });

    await listen(kitchen, kitchen.port);
    await listen(counter, counter.port);
    expect(await retryPrintJob(cashier, failedKot.id)).toMatchObject({ status: "PRINTED", attempts: 2 });
    expect(await retryPrintJob(cashier, receipt.id)).toMatchObject({ status: "PRINTED", attempts: 2 });
    await expect(retryPrintJob(cashier, receipt.id)).rejects.toThrow(/Only failed jobs/); // printed once, not again
    expect((await printKot(manager, kitchenKot.id, { reprint: true, reason: "Ticket fell in the sink" }))[0]).toMatchObject({ status: "PRINTED", duplicate: false });
    expect(await printReceipt(cashier, orderId, { reprint: true, reason: "Guest copy" })).toMatchObject({ status: "PRINTED", duplicate: false });

    expect(await records(orderId)).toEqual(sale);
  });
});
