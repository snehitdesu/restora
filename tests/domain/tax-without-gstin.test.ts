/**
 * F2 — tax charged by an outlet WITHOUT a valid seller GSTIN (deployment gate 14.4; audit 2026-11-02, finding F2).
 *
 * Reproduced with the Coders' Cafe configuration (5 % on every item; GSTIN and legal name not confirmed, so not set):
 * 2 × ₹210 = ₹420 + ₹21 tax = ₹441 collected, yet the tax summary reported ₹0 and the accounting export failed with
 * "Voucher … does not balance" (receivable 441, sales 420, nothing for the 21).
 *
 * The rule — no GSTIN is invented and no GST treatment is assumed: tax charged without a seller GSTIN is frozen on the
 * invoice as UNCLASSIFIED tax (never CGST / SGST / IGST), and every downstream figure carries that same amount:
 *  - bill / receipt / invoice: "Tax 5% ₹21"; taxable + CGST + SGST + IGST + unclassified = total, per rate on the lines;
 *  - tax summary and the TAX_SUMMARY / INVOICES reports: its own column, included in the total tax;
 *  - accounting export: its own ledger (every voucher balances), a warning naming the missing GSTIN, reconciliation rows;
 *  - credit notes: the refunded share of it (before, it was pushed into the credit note's taxable value);
 *  - direct sync into the books: refused until the accountant maps that ledger (an explicit decision);
 *  - the owner is told (taxWithoutGstin, on the dashboard) until a GSTIN is set or the rate is changed.
 * GST-registered outlets are unchanged. The migration fills the new column for documents issued before it from their
 * own frozen figures and changes nothing else.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "@/server/db/client";
import { systemContext } from "@/server/auth/context";
import { type AccessContext, ForbiddenError } from "@/server/db/scope";
import { applyDiscount, calculateOrderTotals, placeOrder } from "@/server/services/orders";
import { createPayment, refundPayment, verifyPayment } from "@/server/services/payment";
import { createMenuItem } from "@/server/services/menu";
import { getOrderInvoices, taxSummary, taxWithoutGstin } from "@/server/services/invoicing";
import { getOrderBill } from "@/server/services/bill";
import { buildVouchers, exportAccounting, UNCLASSIFIED_TAX_LEDGER } from "@/server/services/accounting";
import { saveAccountingMapping, syncAccounting } from "@/server/services/accountingSync";
import { upsertIntegration } from "@/server/services/integrations";
import { getReport } from "@/server/services/reports";
import { settleAfterCommit } from "@/server/services/afterCommit";
import { receiptDoc } from "@/integrations/printer/escpos";
import { isBalanced, type Voucher, type VoucherLine } from "@/integrations/accounting";
import { num } from "@/domain/money";
import { splitSqlStatements } from "../../desktop/runtime/sqlSplit";

const RUN = Date.now().toString(36);
const REGISTERED_GSTIN = "36ABCDE1234F1Z1"; // checksum-valid test GSTIN (Telangana); not a real café's
const MIGRATION = "20261104100000_invoice_unclassified_tax";
const GATEWAY = "http://tally-f2.test:9000";
const from = new Date(Date.now() - 2 * 86400000);
const to = new Date(Date.now() + 86400000);
const env0 = { ...process.env };
let orgId: string, U: string, R: string, L: string;
let sys: AccessContext, owner: AccessContext, kitchen: AccessContext;
let wings: string, water: string, cola: string;
let k = 0;
const key = (p: string) => `f2-${RUN}-${p}-${++k}`;
const dr = (ledger: string, amount: number): VoucherLine => ({ ledger, debit: amount, credit: 0 });
const cr = (ledger: string, amount: number): VoucherLine => ({ ledger, debit: 0, credit: amount });
const n = (v: unknown) => num(v as never);
const GST_LEDGER = /^Output (CGST|SGST|IGST|GST)$/;

async function paidOrder(outletId: string, items: Array<{ menuItemId: string; qty: number }>, discount = 0) {
  const o = await placeOrder(sys, { outletId, channel: "TAKEAWAY", submit: true, items });
  if (discount) await applyDiscount(sys, o.id, discount);
  const fresh = await prisma.order.findUniqueOrThrow({ where: { id: o.id } });
  const p = await createPayment(sys, o.id, { method: "CASH", amount: n(fresh.total), idempotencyKey: key("pay") });
  await verifyPayment(sys, p.id);
  return { orderId: o.id, paymentId: p.id, total: n(fresh.total), tax: n(fresh.tax) };
}
async function batchVouchers(batchId: string): Promise<Voucher[]> {
  return (await prisma.integrationDelivery.findMany({ where: { organizationId: orgId, batchId } })).map((r) => JSON.parse(r.payload) as Voucher);
}
const sumTax = (d: { cgst: unknown; sgst: unknown; igst: unknown; unclassifiedTax: unknown }) => n(d.cgst) + n(d.sgst) + n(d.igst) + n(d.unclassifiedTax);

// Minimal TallyPrime XML gateway: accepts every voucher (accounting-sync.test.ts has the full emulator).
const tally = { received: 0, bodies: [] as string[] };
async function tallyFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const body = String(init.body ?? "");
  if (!url.startsWith(GATEWAY)) return new Response("{}", { status: 404 });
  if (body.includes("List of Companies")) return new Response("<ENVELOPE/>", { status: 200 });
  tally.received++;
  tally.bodies.push(body);
  return new Response("<RESPONSE><CREATED>1</CREATED><ERRORS>0</ERRORS></RESPONSE>", { status: 200 });
}

beforeAll(async () => {
  process.env.TALLY_GATEWAY_URLS = GATEWAY;
  // As at Coders' Cafe today: no legal name and no GSTIN on the organization or the outlet.
  orgId = (await prisma.organization.create({ data: { name: `F2 Cafe ${RUN}` } })).id;
  U = (await prisma.outlet.create({ data: { organizationId: orgId, code: `F2U${RUN}`, name: "F2 Unregistered", invoiceSeries: "F2U" } })).id;
  R = (await prisma.outlet.create({ data: { organizationId: orgId, code: `F2R${RUN}`, name: "F2 Registered", gstin: REGISTERED_GSTIN, invoiceSeries: "F2R" } })).id;
  L = (await prisma.outlet.create({ data: { organizationId: orgId, code: `F2L${RUN}`, name: "F2 Legacy rows", invoiceSeries: "F2L" } })).id;
  sys = systemContext(orgId, [U, R, L]);
  owner = { ...systemContext(orgId, [U, R, L]), userId: `owner-${RUN}`, roles: ["OWNER"], orgRoles: ["OWNER"], isOrgWide: true };
  kitchen = { userId: `kit-${RUN}`, organizationId: orgId, outletIds: [U], roles: ["KITCHEN"], outletRoles: { [U]: ["KITCHEN"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
  wings = (await createMenuItem(sys, { name: `BBQ Chicken Wings ${RUN}`, price: 210, taxPct: 5 })).id;
  water = (await createMenuItem(sys, { name: `Water ${RUN}`, price: 20, taxPct: 0 })).id;
  cola = (await createMenuItem(sys, { name: `Cola ${RUN}`, price: 99.99, taxPct: 18 })).id;
});

afterAll(async () => {
  await settleAfterCommit();
  if (env0.TALLY_GATEWAY_URLS === undefined) delete process.env.TALLY_GATEWAY_URLS;
  else process.env.TALLY_GATEWAY_URLS = env0.TALLY_GATEWAY_URLS;
  vi.unstubAllGlobals();
  await prisma.$disconnect();
});

describe("F2: 5 % charged by an outlet with no GSTIN (the audit case: 2 × ₹210)", () => {
  let sale: Awaited<ReturnType<typeof paidOrder>>;
  let invoiceId: string;

  it("the bill, the printed receipt and the invoice all carry the ₹21; the invoice keeps it as unclassified tax, never as GST", async () => {
    sale = await paidOrder(U, [{ menuItemId: wings, qty: 2 }]);
    expect([sale.total, sale.tax]).toEqual([441, 21]);

    const [inv] = await getOrderInvoices(prisma, sale.orderId);
    invoiceId = inv.id;
    expect(inv).toMatchObject({ kind: "INVOICE", supplyType: "UNREGISTERED", sellerGstin: null, sellerStateCode: null });
    expect([n(inv.taxableValue), n(inv.cgst), n(inv.sgst), n(inv.igst), n(inv.unclassifiedTax), n(inv.totalTax), n(inv.total)]).toEqual([420, 0, 0, 0, 21, 21, 441]);
    expect(inv.lines.map((l) => [n(l.ratePct), n(l.taxableValue), n(l.cgst), n(l.sgst), n(l.igst), n(l.unclassifiedTax)])).toEqual([[5, 420, 0, 0, 0, 21]]);
    // The document adds up: taxable + every tax component = total.
    expect(n(inv.taxableValue) + sumTax(inv)).toBe(n(inv.total));

    // Bill on screen and printed receipt: "Tax 5%" (no CGST / SGST without a GSTIN), the same ₹21.
    const bill = await getOrderBill(prisma, owner, sale.orderId);
    expect(bill.taxes).toEqual([{ ratePct: "5", taxable: "420.00", amount: "21.00" }]);
    const text = receiptDoc(bill, 32, { at: { date: "19/11/2026", time: "08:40 PM" } }).map((l) => l.text ?? "");
    expect(text.some((t) => /^Tax \(5%\)\s+21\.00$/.test(t))).toBe(true);
    expect(text.some((t) => /CGST|SGST|IGST/.test(t))).toBe(false);
  });

  it("the tax summary reports the ₹21 (own column, included in the total), as do the TAX_SUMMARY and INVOICES reports", async () => {
    expect(await taxSummary(prisma, sys, { outletIds: [U], from, to })).toEqual([
      { kind: "INVOICE", ratePct: 5, documents: 1, taxableValue: 420, cgst: 0, sgst: 0, igst: 0, unclassifiedTax: 21, totalTax: 21 },
    ]);
    const rep = await getReport(prisma, owner, "TAX_SUMMARY", { outletId: U });
    expect(rep.rows).toEqual([expect.objectContaining({ kind: "INVOICE", rate: 5, taxable: 420, cgst: 0, sgst: 0, igst: 0, unclassified: 21, totalTax: 21 })]);
    expect(rep.columns.map((c) => c.header)).toContain("Tax without GSTIN (unclassified)");
    const reg = await getReport(prisma, owner, "INVOICES", { outletId: U });
    expect(reg.rows).toEqual([expect.objectContaining({ supplyType: "UNREGISTERED", taxable: 420, cgst: 0, sgst: 0, igst: 0, unclassified: 21, total: 441 })]);
  });

  it("the accounting export balances: the ₹21 goes to its own ledger (no CGST / SGST / IGST), with a warning and matching reconciliation", async () => {
    // Every voucher of the period builds and balances (this threw "Voucher … does not balance" before).
    const { current } = await buildVouchers(prisma, sys, [U], { from, to });
    expect(current.every(isBalanced)).toBe(true);

    const res = await exportAccounting(owner, { format: "generic", outletId: U, from, to });
    if (res.empty) throw new Error("expected vouchers to export");
    const vouchers = await batchVouchers(res.batchId);
    expect(vouchers.every(isBalanced)).toBe(true);
    expect(vouchers.find((v) => v.sourceKey === `inv:${invoiceId}`)!.lines).toEqual([dr("Sales Receivable", 441), cr("Sales", 420), cr(UNCLASSIFIED_TAX_LEDGER, 21)]);
    expect(vouchers.find((v) => v.type === "RECEIPT")!.lines).toEqual([dr("Cash", 441), cr("Sales Receivable", 441)]);
    expect(vouchers.flatMap((v) => v.lines).filter((l) => GST_LEDGER.test(l.ledger))).toEqual([]);
    // Debits = credits over the whole file.
    const all = vouchers.flatMap((v) => v.lines);
    expect(Math.round(all.reduce((a, l) => a + l.debit - l.credit, 0) * 100)).toBe(0);
    expect(res.file).toContain(UNCLASSIFIED_TAX_LEDGER);

    expect(res.warnings).toHaveLength(1);
    expect(res.warnings[0]).toMatch(/^Tax charged without a seller GSTIN: ₹21\.00 on 1 invoice\. It is posted to "Output tax - unclassified \(no GSTIN\)", never to CGST \/ SGST \/ IGST\./);
    expect(res.warnings[0]).toMatch(/owner \/ accountant must set the outlet's GSTIN and legal name/);
    expect(res.reconciliation.every((c) => c.matches)).toBe(true);
    expect(res.reconciliation).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: "Invoiced tax", exported: 21, finance: 21, matches: true }),
      expect.objectContaining({ check: "Tax charged without a seller GSTIN (unclassified)", exported: 21, finance: 21, matches: true }),
    ]));

    // The Tally file carries the same ledger.
    const tallyFile = await exportAccounting(owner, { format: "tally", outletId: U, from, to });
    if (tallyFile.empty) throw new Error("expected a Tally file");
    expect(tallyFile.file).toContain(`<LEDGERNAME>${UNCLASSIFIED_TAX_LEDGER}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>21.00</AMOUNT>`);
  });

  it("a refund's credit note carries the refunded share of the tax (not inside its taxable value); its voucher balances", async () => {
    await refundPayment(sys, sale.paymentId, { amount: 220.5, reason: "Half the wings were cold" });
    const cn = (await getOrderInvoices(prisma, sale.orderId)).find((d) => d.kind === "CREDIT_NOTE")!;
    expect([n(cn.taxableValue), n(cn.cgst), n(cn.sgst), n(cn.igst), n(cn.unclassifiedTax), n(cn.totalTax), n(cn.total)]).toEqual([210, 0, 0, 0, 10.5, 10.5, 220.5]);
    expect(cn.lines.map((l) => [n(l.ratePct), n(l.taxableValue), n(l.unclassifiedTax)])).toEqual([[5, 210, 10.5]]);

    expect(await taxSummary(prisma, sys, { outletIds: [U], from, to })).toEqual([
      { kind: "CREDIT_NOTE", ratePct: 5, documents: 1, taxableValue: 210, cgst: 0, sgst: 0, igst: 0, unclassifiedTax: 10.5, totalTax: 10.5 },
      { kind: "INVOICE", ratePct: 5, documents: 1, taxableValue: 420, cgst: 0, sgst: 0, igst: 0, unclassifiedTax: 21, totalTax: 21 },
    ]);

    const res = await exportAccounting(owner, { format: "generic", outletId: U, from, to });
    if (res.empty) throw new Error("expected the credit note and the refund");
    const vouchers = await batchVouchers(res.batchId);
    expect(vouchers.map((v) => v.type).sort()).toEqual(["CREDIT_NOTE", "REFUND"]);
    expect(vouchers.every(isBalanced)).toBe(true);
    expect(vouchers.find((v) => v.type === "CREDIT_NOTE")!.lines).toEqual([cr("Sales Receivable", 220.5), dr("Sales", 210), dr(UNCLASSIFIED_TAX_LEDGER, 10.5)]);
    expect(vouchers.find((v) => v.type === "REFUND")!.lines).toEqual([dr("Sales Receivable", 220.5), cr("Cash", 220.5)]);
    expect(res.warnings).toEqual([expect.stringMatching(/^Tax charged without a seller GSTIN: ₹10\.50 credited on 1 credit note\./)]);
  });
});

describe("F2 edge cases", () => {
  it("a GST-registered outlet is unchanged: CGST + SGST, no unclassified tax, no warning", async () => {
    const s = await paidOrder(R, [{ menuItemId: wings, qty: 2 }]);
    const [inv] = await getOrderInvoices(prisma, s.orderId);
    expect(inv.supplyType).toBe("INTRA");
    expect([n(inv.cgst), n(inv.sgst), n(inv.igst), n(inv.unclassifiedTax), n(inv.totalTax)]).toEqual([10.5, 10.5, 0, 0, 21]);
    expect(await taxSummary(prisma, sys, { outletIds: [R], from, to })).toEqual([
      { kind: "INVOICE", ratePct: 5, documents: 1, taxableValue: 420, cgst: 10.5, sgst: 10.5, igst: 0, unclassifiedTax: 0, totalTax: 21 },
    ]);
    const res = await exportAccounting(owner, { format: "generic", outletId: R, from, to });
    if (res.empty) throw new Error("expected vouchers");
    const sales = (await batchVouchers(res.batchId)).find((v) => v.sourceKey === `inv:${inv.id}`)!;
    expect(sales.lines).toEqual([dr("Sales Receivable", 441), cr("Sales", 420), cr("Output CGST", 10.5), cr("Output SGST", 10.5)]);
    expect(res.warnings).toEqual([]);
    expect(res.reconciliation.map((c) => c.check)).not.toContain("Tax charged without a seller GSTIN (unclassified)");
    expect(res.reconciliation.every((c) => c.matches)).toBe(true);
  });

  it("a 0 % item without a GSTIN adds no tax and no tax ledger line", async () => {
    const s = await paidOrder(U, [{ menuItemId: water, qty: 1 }]);
    const [inv] = await getOrderInvoices(prisma, s.orderId);
    expect([n(inv.taxableValue), n(inv.unclassifiedTax), n(inv.totalTax), n(inv.total)]).toEqual([20, 0, 0, 20]);
    const res = await exportAccounting(owner, { format: "generic", outletId: U, from, to });
    if (res.empty) throw new Error("expected vouchers");
    expect((await batchVouchers(res.batchId)).find((v) => v.sourceKey === `inv:${inv.id}`)!.lines).toEqual([dr("Sales Receivable", 20), cr("Sales", 20)]);
    expect(res.warnings).toEqual([]); // nothing new carries unclassified tax
  });

  it("mixed rates with an order discount: every rate keeps its own tax, to the paisa, and the voucher balances", async () => {
    const s = await paidOrder(U, [{ menuItemId: wings, qty: 1 }, { menuItemId: cola, qty: 1 }], 10);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: s.orderId }, include: { items: { include: { modifiers: true } } } });
    const expected = calculateOrderTotals(order.items.map((it) => ({ qty: it.qty, unitPrice: it.unitPrice, discount: it.discount, taxPct: it.taxPct, modifiersPerUnit: 0 })), order.discount);
    const [inv] = await getOrderInvoices(prisma, s.orderId);
    expect(inv.lines.map((l) => [n(l.ratePct), n(l.taxableValue), n(l.unclassifiedTax)])).toEqual(expected.byRate.map((r) => [n(r.ratePct), n(r.taxable), n(r.tax)]));
    expect(n(inv.unclassifiedTax)).toBe(s.tax);
    expect(Math.round((n(inv.taxableValue) + sumTax(inv)) * 100)).toBe(Math.round(s.total * 100));
    const res = await exportAccounting(owner, { format: "generic", outletId: U, from, to });
    if (res.empty) throw new Error("expected vouchers");
    const sales = (await batchVouchers(res.batchId)).find((v) => v.sourceKey === `inv:${inv.id}`)!;
    expect(isBalanced(sales)).toBe(true);
    expect(sales.lines.find((l) => l.ledger === UNCLASSIFIED_TAX_LEDGER)!.credit).toBe(s.tax);
    // (A later export holds only the new vouchers; its reconciliation is against the whole period, so it is not compared here.)
  });

  it("direct sync into the books refuses unclassified tax until the accountant maps its ledger; registered outlets sync as before", async () => {
    const c = await upsertIntegration(owner, { kind: "ACCOUNTING", provider: "tally_gateway", config: { gatewayUrl: GATEWAY, company: "F2 Books" }, mode: "SANDBOX" });
    await expect(syncAccounting(owner, { connectionId: c.id, outletId: U, from, to }, prisma, tallyFetch)).rejects.toThrow(/without a seller GSTIN/);
    expect(tally.received).toBe(0);
    expect(await prisma.integrationDelivery.count({ where: { organizationId: orgId, kind: "ACCOUNTING_SYNC" } })).toBe(0);

    const registered = await syncAccounting(owner, { connectionId: c.id, outletId: R, from, to }, prisma, tallyFetch);
    expect(registered.failed).toBe(0);
    expect(registered.delivered).toBeGreaterThan(0);

    // The accountant's explicit decision: where this tax goes in their books.
    await saveAccountingMapping(owner, { ledgers: { [UNCLASSIFIED_TAX_LEDGER]: "Duties and Taxes - Suspense (no GSTIN)" } });
    tally.bodies.length = 0;
    const mapped = await syncAccounting(owner, { connectionId: c.id, outletId: U, from, to }, prisma, tallyFetch);
    expect(mapped.failed).toBe(0);
    expect(mapped.delivered).toBeGreaterThan(0);
    expect(tally.bodies.join("\n")).toContain("Duties and Taxes - Suspense (no GSTIN)");
    expect(tally.bodies.join("\n")).not.toContain(UNCLASSIFIED_TAX_LEDGER);
  });

  it("the owner is told while taxed items sell without a GSTIN (finance roles only)", async () => {
    expect(await taxWithoutGstin(prisma, owner, U)).toEqual({ taxedItems: 2 }); // wings 5 %, cola 18 % (water is 0 %)
    expect(await taxWithoutGstin(prisma, owner, R)).toBeNull();
    await expect(taxWithoutGstin(prisma, kitchen, U)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("F2 migration: documents issued before the fix", () => {
  it("fills the new column from each document's own frozen figures, changes nothing else, and is idempotent", async () => {
    const issuedAt = new Date("2025-06-01T10:00:00Z"); // outside every period above
    const legacy = async (tag: string, kind: string, supplyType: string, head: { taxableValue: number; cgst?: number; sgst?: number; totalTax: number; total: number }, lines: Array<{ ratePct: number; taxableValue: number; cgst?: number; sgst?: number }>) =>
      (await prisma.taxInvoice.create({
        data: {
          organizationId: orgId, outletId: L, orderId: `legacy-${RUN}-${tag}`, kind, number: `F2L/2526/${tag}`, fiscalYear: "2025-26", seq: Number(tag), sourceKey: `legacy:${RUN}:${tag}`,
          issuedAt, sellerName: "F2 Cafe", supplyType, taxableValue: head.taxableValue, cgst: head.cgst ?? 0, sgst: head.sgst ?? 0, igst: 0, totalTax: head.totalTax, total: head.total,
          lines: { create: lines.map((l) => ({ organizationId: orgId, ratePct: l.ratePct, taxableValue: l.taxableValue, cgst: l.cgst ?? 0, sgst: l.sgst ?? 0, igst: 0 })) },
        },
      })).id;
    // As the pre-fix code wrote them: unclassifiedTax absent (0) everywhere.
    const one = await legacy("1", "INVOICE", "UNREGISTERED", { taxableValue: 420, totalTax: 21, total: 441 }, [{ ratePct: 5, taxableValue: 420 }]);
    // Two rates: 10.00 + 18.09 = 28.09; the order's tax was 28.10, so the paisa of residue sits on the larger rate.
    const two = await legacy("2", "INVOICE", "UNREGISTERED", { taxableValue: 300.5, totalTax: 28.1, total: 328.6 }, [{ ratePct: 5, taxableValue: 200 }, { ratePct: 18, taxableValue: 100.5 }]);
    const gst = await legacy("3", "INVOICE", "INTRA", { taxableValue: 100, cgst: 2.5, sgst: 2.5, totalTax: 5, total: 105 }, [{ ratePct: 5, taxableValue: 100, cgst: 2.5, sgst: 2.5 }]);
    // A pre-fix credit note of an unregistered invoice recorded 0 tax (the tax went into its taxable value): kept as issued.
    const note = await legacy("4", "CREDIT_NOTE", "UNREGISTERED", { taxableValue: 220.5, totalTax: 0, total: 220.5 }, [{ ratePct: 5, taxableValue: 220.5 }]);
    const zero = await legacy("5", "INVOICE", "UNREGISTERED", { taxableValue: 20, totalTax: 0, total: 20 }, [{ ratePct: 0, taxableValue: 20 }]);

    const sql = fs.readFileSync(path.join(process.cwd(), "prisma", "migrations", MIGRATION, "migration.sql"), "utf8");
    const backfill = splitSqlStatements(sql).filter((s) => /^UPDATE\b/i.test(s));
    expect(backfill.length).toBeGreaterThanOrEqual(2);
    const snapshot = async () =>
      (await prisma.taxInvoice.findMany({ where: { outletId: L }, include: { lines: { orderBy: { ratePct: "asc" } } }, orderBy: { seq: "asc" } })).map((d) => ({
        id: d.id, head: [n(d.taxableValue), n(d.cgst), n(d.sgst), n(d.igst), n(d.totalTax), n(d.total), n(d.unclassifiedTax)],
        lines: d.lines.map((l) => [n(l.ratePct), n(l.taxableValue), n(l.cgst), n(l.sgst), n(l.igst), n(l.unclassifiedTax)]),
      }));

    for (const s of backfill) await prisma.$executeRawUnsafe(s);
    const after = await snapshot();
    const byId = new Map(after.map((d) => [d.id, d]));
    expect(byId.get(one)).toMatchObject({ head: [420, 0, 0, 0, 21, 441, 21], lines: [[5, 420, 0, 0, 0, 21]] });
    expect(byId.get(two)).toMatchObject({ head: [300.5, 0, 0, 0, 28.1, 328.6, 28.1], lines: [[5, 200, 0, 0, 0, 10], [18, 100.5, 0, 0, 0, 18.1]] });
    expect(byId.get(gst)).toMatchObject({ head: [100, 2.5, 2.5, 0, 5, 105, 0], lines: [[5, 100, 2.5, 2.5, 0, 0]] });
    expect(byId.get(note)).toMatchObject({ head: [220.5, 0, 0, 0, 0, 220.5, 0], lines: [[5, 220.5, 0, 0, 0, 0]] });
    expect(byId.get(zero)).toMatchObject({ head: [20, 0, 0, 0, 0, 20, 0], lines: [[0, 20, 0, 0, 0, 0]] });

    for (const s of backfill) await prisma.$executeRawUnsafe(s); // a second run changes nothing
    expect(await snapshot()).toEqual(after);

    // The backfilled legacy invoice now balances in the accounting export too.
    const { current } = await buildVouchers(prisma, sys, [L], { from: new Date("2025-05-01T00:00:00Z"), to: new Date("2025-07-01T00:00:00Z") });
    expect(current.filter((v) => v.type === "SALES" || v.type === "CREDIT_NOTE")).toHaveLength(5);
    expect(current.every(isBalanced)).toBe(true);
  });
});
