/**
 * Windows-installed printers in RESTORA Desktop (an Epson on USB with its Windows driver): the server queues the page,
 * the desktop app's print agent claims it, prints it silently and reports back (services/printing.ts,
 * desktop/main/printAgent.ts). What is proved here, without hardware:
 *
 *  - configuration: desktop only, a Windows printer name, no drawer kick, 58 / 80 mm paper, settings persisted;
 *  - one printer for receipts AND kitchen tickets; separate printers routed per kitchen station;
 *  - automatic KOTs; automatic receipts only where switched on (existing receipt printers keep their behaviour);
 *  - Windows accepting a job is SPOOLED, never PRINTED;
 *  - printer unplugged → bounded automatic retries → printer back → spooled once; an unknown outcome is never retried;
 *  - RESTORA restarted with jobs pending: recent ones print, stale ones do not print by themselves;
 *  - none of it, nor repeated submissions, retries or reprints, adds an order, payment, ticket, invoice or stock movement.
 * Whether paper comes out is the physical test (docs/handover/epson-usb-printer-setup.md).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import type { AccessContext } from "@/server/db/scope";
import { createMenuItem } from "@/server/services/menu";
import { placeOrder } from "@/server/services/orders";
import { createPayment, verifyPayment } from "@/server/services/payment";
import { recordOpeningStock } from "@/server/services/inventory";
import {
  autoPrintKots, autoPrintReceipt, claimWindowsJobs, createPrinter, failInterruptedWindowsJobs, finishWindowsJob, kickCashDrawer, listPrinters, printKot, printReceipt,
  retryPrintJob, testPrint, updatePrinter, MAX_PRINT_ATTEMPTS, WINDOWS_NOT_TAKEN, WINDOWS_OUTCOME_UNKNOWN,
} from "@/server/services/printing";
import { afterKotsCreated, afterPaymentSettled } from "@/server/services/integrationHooks";
import { recoverStuckWork } from "@/server/ops/worker";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { num } from "@/domain/money";
import { kotItemList } from "../support/kotItems";

const RUN = Date.now().toString(36);
const EPSON = `EPSON TM-T82III Receipt ${RUN}`;
let orgId: string, outletId: string, sys: AccessContext, manager: AccessContext, cashier: AccessContext;
let dosa: string, chai: string, rice: string;
const desktopBefore = process.env.AHAROS_DESKTOP;

const role = (id: string, r: string): AccessContext => ({ userId: `${id}-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: [r], outletRoles: { [outletId]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const secondsFromNow = (s: number) => new Date(Date.now() + s * 1000);
/** This organization's claimable jobs at `now` (the agent's view). */
const claim = async (now = new Date()) => (await claimWindowsJobs(prisma, now, 50)).filter((j) => j.printerName.endsWith(RUN));

beforeAll(async () => {
  process.env.AHAROS_DESKTOP = "1";
  orgId = (await prisma.organization.create({ data: { name: `Win Print Org ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `WP${RUN}`, name: "Coders Test Cafe" } })).id;
  sys = systemContext(orgId, [outletId]);
  manager = role("mgr", "MANAGER");
  cashier = role("cash", "CASHIER");
  await prisma.kitchenStation.create({ data: { organizationId: orgId, outletId, name: "KITCHEN" } });
  await prisma.kitchenStation.create({ data: { organizationId: orgId, outletId, name: "BAR", kind: "BAR" } });
  dosa = (await createMenuItem(sys, { name: `Masala Dosa ${RUN}`, price: 120, taxPct: 5, station: "KITCHEN" } as never)).id;
  chai = (await createMenuItem(sys, { name: `Chai ${RUN}`, price: 40, taxPct: 5, station: "BAR" } as never)).id;
  const kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  rice = (await prisma.material.create({ data: { organizationId: orgId, sku: `rice-${RUN}`, name: `Rice ${RUN}`, baseUnitId: kg } })).id;
  const r = await prisma.recipe.create({ data: { organizationId: orgId, name: `Dosa R ${RUN}`, outputType: "MENU_ITEM", menuItemId: dosa } });
  const v = await prisma.recipeVersion.create({ data: { organizationId: orgId, recipeId: r.id, version: 1, status: "APPROVED", yieldQty: 1 } });
  await prisma.recipeLine.create({ data: { organizationId: orgId, recipeVersionId: v.id, componentType: "MATERIAL", materialId: rice, qty: 0.1, unitId: kg } });
  await recordOpeningStock(sys, { outletId, lines: [{ materialId: rice, qty: 10, rate: 60 }] });
});

afterEach(async () => {
  // Each test starts with an empty queue for this organization.
  await prisma.printJob.updateMany({ where: { organizationId: orgId, status: { in: ["QUEUED", "PRINTING", "FAILED"] } }, data: { status: "SIMULATED", nextAttemptAt: null } });
  await prisma.printer.updateMany({ where: { organizationId: orgId }, data: { active: false } });
});

afterAll(async () => {
  if (desktopBefore === undefined) delete process.env.AHAROS_DESKTOP;
  else process.env.AHAROS_DESKTOP = desktopBefore;
  await prisma.$disconnect();
});

async function paidOrder() {
  const o = await placeOrder(cashier, { outletId, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dosa, qty: 2 }, { menuItemId: chai, qty: 1, notes: "less sugar" }] });
  const p = await createPayment(cashier, o.id, { method: "CASH", amount: num((await prisma.order.findUniqueOrThrow({ where: { id: o.id } })).total) });
  await verifyPayment(cashier, p.id);
  await settleAfterCommit();
  return o.id;
}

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

// Printer names are unique per outlet (`@@unique([outletId, name])`), and every test here shares one outlet. A counter,
// not a random suffix: the earlier 4-character `Math.random` suffix (36^4 values) could repeat within a run
// (F-6.1: "Counter Epson mwjh2kdj gozg" already exists), failing a test that has nothing to do with naming.
let printerSeq = 0;
const windowsPrinter = (over: Record<string, unknown> = {}) =>
  createPrinter(manager, { outletId, name: `Counter Epson ${RUN} ${++printerSeq}`, role: "BOTH", transport: "WINDOWS", windowsPrinterName: EPSON, width: 48, paperWidthMm: 80, ...over } as never);

describe("configuring a Windows printer", () => {
  it("is RESTORA Desktop only, needs the Windows name, cannot kick a drawer, and keeps its settings", async () => {
    delete process.env.AHAROS_DESKTOP;
    await expect(windowsPrinter()).rejects.toThrow(/only be used by RESTORA Desktop/);
    process.env.AHAROS_DESKTOP = "1";
    await expect(windowsPrinter({ windowsPrinterName: null })).rejects.toThrow(/as Windows lists it/);
    await expect(windowsPrinter({ windowsPrinterName: "bad\u0007name" })).rejects.toThrow();
    await expect(windowsPrinter({ cashDrawer: true })).rejects.toThrow(/cannot open a cash drawer/);

    const p = await windowsPrinter({ paperWidthMm: 58, width: 32, station: "KITCHEN", autoReceipt: true });
    // Persisted (the desktop app reads them back after a restart from the database).
    const stored = (await listPrinters(prisma, manager, outletId)).find((x) => x.id === p.id)!;
    expect(stored).toMatchObject({ role: "BOTH", transport: "WINDOWS", windowsPrinterName: EPSON, paperWidthMm: 58, width: 32, station: "KITCHEN", autoPrint: true, autoReceipt: true, cashDrawer: false, host: null, mode: "LIVE" });
    // Switching on the drawer later is refused too; switching to network clears the Windows name.
    await expect(updatePrinter(manager, p.id, { cashDrawer: true })).rejects.toThrow(/cannot open a cash drawer/);
    const net = await updatePrinter(manager, p.id, { transport: "SIMULATED" });
    expect(net.windowsPrinterName).toBeNull();
    // Characters per line imply the paper when none is given.
    expect((await windowsPrinter({ paperWidthMm: undefined, width: 32 })).paperWidthMm).toBe(58);
    expect((await windowsPrinter({ paperWidthMm: undefined, width: 42 })).paperWidthMm).toBe(80);
    // Owner, 2026-11-19: a new bill printer prints the bill by itself when it is paid; the owner can turn that off.
    const plain = await createPrinter(manager, { outletId, name: `Default ${RUN}`, role: "RECEIPT", transport: "SIMULATED" });
    expect(plain.autoReceipt).toBe(true);
    expect((await updatePrinter(manager, plain.id, { autoReceipt: false })).autoReceipt).toBe(false);
  });

  it("a Windows printer has no server-side status probe and no drawer: the kick reports that no drawer is connected", async () => {
    await windowsPrinter();
    expect(await kickCashDrawer(cashier, { outletId, reason: "Cash sale" })).toMatchObject({ kicked: false });
  });
});

describe("one Windows printer for receipts and kitchen tickets", () => {
  it("queues every station's KOT and the paid receipt; the agent spools each once; nothing is ever PRINTED", async () => {
    const p = await windowsPrinter({ autoReceipt: true });
    const orderId = await paidOrder();
    const sale = await records(orderId);
    expect(sale).toMatchObject({ payments: 1, kots: 2, invoices: 1, ledgerRows: 1 });

    const queued = await prisma.printJob.findMany({ where: { printerId: p.id }, orderBy: { createdAt: "asc" } });
    expect(queued.map((j) => j.kind).sort()).toEqual(["KOT", "KOT", "RECEIPT"]);
    expect(queued.every((j) => j.status === "QUEUED" && j.html && j.nextAttemptAt)).toBe(true);
    const kotPages = queued.filter((j) => j.kind === "KOT").map((j) => j.html!);
    // Item names wrap under themselves on the kitchen ticket ("1(X) Masala Dosa ... 1(X)" / "     <RUN>"): read the items.
    const kotJobs = queued.filter((j) => j.kind === "KOT");
    expect(kotJobs.some((j) => kotItemList(j.content).some((x) => x.endsWith(`Masala Dosa ${RUN}`)) && !j.html!.includes("Chai"))).toBe(true);
    expect(kotPages.some((h) => h.includes("Masala Dosa") && !h.includes("Chai"))).toBe(true);
    expect(kotPages.some((h) => h.includes("less sugar") && !h.includes("Dosa"))).toBe(true);
    expect(queued.find((j) => j.kind === "RECEIPT")!.html).toContain("TOTAL");
    // The page is inert: no script, nothing external, a CSP forbidding both.
    for (const h of queued.map((j) => j.html!)) {
      expect(h).not.toMatch(/<script|src=|href=|url\(/i);
      expect(h).toContain("default-src 'none'");
      expect(h).toContain('data-paper="80"');
    }

    const jobs = await claim();
    expect(jobs).toHaveLength(3);
    expect(jobs.every((j) => j.printerName === EPSON)).toBe(true);
    expect(await claim()).toHaveLength(0); // handed out once
    for (const j of jobs) expect(await finishWindowsJob(prisma, j.id, { ok: true })).toEqual({ recorded: true, status: "SPOOLED" });
    expect(await finishWindowsJob(prisma, jobs[0].id, { ok: true })).toEqual({ recorded: false }); // a repeated report changes nothing

    const done = await prisma.printJob.findMany({ where: { printerId: p.id } });
    expect(done.every((j) => j.status === "SPOOLED" && j.attempts === 1 && j.printedAt === null)).toBe(true);
    const audits = await prisma.auditLog.findMany({ where: { organizationId: orgId, entityType: "PrintJob", entityId: { in: done.map((j) => j.id) } } });
    expect(audits).toHaveLength(3);
    expect(audits.every((a) => a.after?.includes('"status":"SPOOLED"'))).toBe(true);

    // The cashier taps again, the order screen re-sends, the payment hook runs again: no new job.
    await afterKotsCreated(cashier, orderId);
    await afterPaymentSettled(cashier, { orderId, outletId, method: "UPI" });
    expect(await autoPrintKots(cashier, orderId)).toBe(0);
    expect(await autoPrintReceipt(cashier, orderId)).toBe(0);
    expect(await prisma.printJob.count({ where: { printerId: p.id } })).toBe(3);
    // A manual reprint is a separate, reasoned, audited job; it is queued for the agent like the rest.
    const kot = await prisma.kot.findFirstOrThrow({ where: { orderId, station: { name: "KITCHEN" } } });
    expect((await printKot(manager, kot.id, { reprint: true, reason: "Ticket smudged" }))[0]).toMatchObject({ status: "QUEUED", duplicate: false, reason: "Ticket smudged" });
    expect(await records(orderId)).toEqual(sale);
  });
});

describe("separate printers per kitchen station", () => {
  it("routes kitchen tickets and bar tickets to their own Windows printers; 58 and 80 mm pages; receipts only when switched on", async () => {
    const kitchen = await windowsPrinter({ role: "KOT", station: "KITCHEN", windowsPrinterName: `Kitchen TM-T20 ${RUN}`, paperWidthMm: 58, width: 32 });
    const bar = await windowsPrinter({ role: "KOT", station: "BAR", windowsPrinterName: `Bar TM-T82 ${RUN}`, paperWidthMm: 80, width: 48 });
    const counter = await windowsPrinter({ role: "RECEIPT", autoReceipt: false });
    const orderId = await paidOrder();
    const k = await prisma.printJob.findMany({ where: { printerId: kitchen.id } });
    const b = await prisma.printJob.findMany({ where: { printerId: bar.id } });
    expect(k).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(k[0].html).toContain("Masala Dosa");
    expect(k[0].html).not.toContain("Chai");
    expect(k[0].html).toContain('data-paper="58" data-chars="32"');
    expect(b[0].html).toContain("Chai");
    // Kitchen tickets on an 80 mm roll use at most 42 columns (TM-T88V Font A), in a centred block narrower than the
    // printable width (html.ts KITCHEN_INSET_MM): a printer set to 48 still gets a 42-column kitchen page.
    expect(b[0].html).toContain('data-paper="80" data-chars="42" data-block-mm="68"');
    expect(k[0].html).toContain('data-block-mm="44"');
    for (const line of k[0].content.split("\n")) expect(line.length).toBeLessThanOrEqual(32);
    expect(await prisma.printJob.count({ where: { printerId: counter.id } })).toBe(0); // automatic receipt is opt-in
    expect(await printReceipt(cashier, orderId)).toMatchObject({ status: "QUEUED" }); // the cashier's button still works
    const names = (await claim()).map((j) => j.printerName).sort();
    expect(names).toEqual([`Bar TM-T82 ${RUN}`, EPSON, `Kitchen TM-T20 ${RUN}`].sort());
  });
});

describe("printer unplugged during a KOT, then plugged back in", () => {
  it("retries by itself (bounded, spaced out) only when nothing reached Windows, then spools once", async () => {
    const p = await windowsPrinter({ role: "KOT" });
    const orderId = await paidOrder();
    const sale = await records(orderId);
    const [first] = await claim();
    // The agent does not find the printer in Windows' list: nothing was sent.
    await finishWindowsJob(prisma, first.id, { ok: false, error: `Windows does not list the printer "${EPSON}"`, retryable: true });
    let row = await prisma.printJob.findUniqueOrThrow({ where: { id: first.id } });
    expect(row).toMatchObject({ status: "FAILED", attempts: 1 });
    expect(row.nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(10_000);
    expect((await prisma.printer.findUniqueOrThrow({ where: { id: p.id } })).lastStatus).toBe("OFFLINE");
    expect((await claim()).map((j) => j.id)).not.toContain(first.id); // not yet due
    const again = (await claim(secondsFromNow(16))).find((j) => j.id === first.id);
    expect(again).toBeDefined();
    // Plugged back in: Windows takes it.
    await finishWindowsJob(prisma, first.id, { ok: true });
    row = await prisma.printJob.findUniqueOrThrow({ where: { id: first.id } });
    expect(row).toMatchObject({ status: "SPOOLED", attempts: 2, lastError: null, nextAttemptAt: null });
    expect(await records(orderId)).toEqual(sale);
  });

  it("gives up after the attempt limit; a person can still print it again from the queue", async () => {
    await windowsPrinter({ role: "KOT" });
    await paidOrder();
    const [job] = await claim();
    let at = 0;
    for (let attempt = 1; attempt <= MAX_PRINT_ATTEMPTS; attempt++) {
      if (attempt > 1) {
        at += 200;
        expect((await claim(secondsFromNow(at))).map((j) => j.id)).toContain(job.id);
      }
      await finishWindowsJob(prisma, job.id, { ok: false, error: "Print job failed", retryable: true }, secondsFromNow(at));
    }
    const row = await prisma.printJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({ status: "FAILED", attempts: MAX_PRINT_ATTEMPTS, nextAttemptAt: null });
    expect((await claim(secondsFromNow(at + 500))).map((j) => j.id)).not.toContain(job.id);
    await expect(retryPrintJob(cashier, job.id)).rejects.toThrow(/Gave up/);
  });

  it("an outcome Windows never confirmed is not retried by itself; the manual retry re-queues it once", async () => {
    await windowsPrinter({ role: "KOT" });
    await paidOrder();
    const [job] = await claim();
    await finishWindowsJob(prisma, job.id, { ok: false, error: "Windows did not answer within 60 s", retryable: false });
    expect((await claim(secondsFromNow(200))).map((j) => j.id)).not.toContain(job.id);
    expect(await retryPrintJob(cashier, job.id)).toMatchObject({ status: "QUEUED" });
    await expect(retryPrintJob(cashier, job.id)).rejects.toThrow(/Only failed jobs/); // a double tap does not queue twice
    expect((await claim()).map((j) => j.id)).toEqual([job.id]);
  });
});

describe("RESTORA restarted with print jobs pending", () => {
  it("prints what is still recent, fails what is stale, and never reprints a job that was mid-print", async () => {
    await windowsPrinter({ role: "KOT" });
    await paidOrder(); // 2 KOTs
    const pending = await prisma.printJob.findMany({ where: { organizationId: orgId, status: "QUEUED" }, orderBy: { createdAt: "asc" } });
    expect(pending).toHaveLength(2);

    // The app quit while the first was being sent to Windows.
    const [taken] = await claimWindowsJobs(prisma, new Date(), 1);
    expect(taken.id).toBe(pending[0].id);
    // Next start (within the window): the agent first reports the orphan, then takes the rest.
    expect(await failInterruptedWindowsJobs()).toBeGreaterThanOrEqual(1);
    const orphan = await prisma.printJob.findUniqueOrThrow({ where: { id: taken.id } });
    expect(orphan).toMatchObject({ status: "FAILED", lastError: WINDOWS_OUTCOME_UNKNOWN, nextAttemptAt: null, attempts: 1 });
    expect((await claim(secondsFromNow(120))).map((j) => j.id)).toEqual([pending[1].id]);
  });

  it("a ticket queued while RESTORA was closed for long is not printed at the next start", async () => {
    await windowsPrinter({ role: "KOT" });
    const orderId = await paidOrder();
    const later = secondsFromNow(6 * 60);
    expect(await claim(later)).toHaveLength(0);
    await recoverStuckWork(prisma, later);
    const kots = (await prisma.kot.findMany({ where: { orderId }, select: { id: true } })).map((k) => k.id);
    const rows = await prisma.printJob.findMany({ where: { sourceId: { in: kots } } });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === "FAILED" && r.lastError === WINDOWS_NOT_TAKEN)).toBe(true);
  });

  it("the maintenance sweep leaves a recently re-queued old job alone (it is printed, not failed)", async () => {
    await windowsPrinter({ role: "KOT" });
    await paidOrder();
    const [job] = await claim();
    await finishWindowsJob(prisma, job.id, { ok: false, error: "x", retryable: false });
    // Ten minutes old, retried by hand just now.
    await prisma.printJob.update({ where: { id: job.id }, data: { createdAt: secondsFromNow(-600) } });
    await retryPrintJob(cashier, job.id);
    await recoverStuckWork(prisma, new Date());
    expect((await prisma.printJob.findUniqueOrThrow({ where: { id: job.id } })).status).toBe("QUEUED");
    expect((await claim()).map((j) => j.id)).toContain(job.id);
  });
});

describe("test print and simulated outcome", () => {
  it("the Printers screen's Test print goes through the same queue; a simulated outcome is recorded as SIMULATED", async () => {
    const p = await windowsPrinter();
    const t = await testPrint(manager, p.id);
    expect(t.status).toBe("QUEUED");
    const [job] = await claim();
    expect(job).toMatchObject({ id: t.id, kind: "TEST", printerName: EPSON });
    expect(await finishWindowsJob(prisma, job.id, { ok: true, simulated: true })).toEqual({ recorded: true, status: "SIMULATED" });
  });
});
