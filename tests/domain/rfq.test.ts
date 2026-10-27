/**
 * Supplier requests for quotation (Phase 4), against the real services and database:
 *
 *  C  creating: typed in, from an approved purchase request, idempotent; only ACTIVE suppliers are invited
 *  I  issuing and sharing: lines freeze once issued; printing / exporting never marks a request shared; CSV is injection-safe
 *  Q  quotations: units convert or are refused; prices, taxes and quantities validated; partial offers; revisions; replays
 *  V  comparison: landed cost exact (tax, freight and discount shared by value); the lowest is marked, never chosen
 *  A  awards: per line, partial quantities, several suppliers; expired / over-request need an approved exception; races
 *  P  purchase orders: one DRAFT per supplier through the normal PO service; idempotent and atomic; approval rules; GRN
 *  X  cancelling, edits after the award, permissions and tenants
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { type AccessContext, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "@/server/db/scope";
import { D, num } from "@/domain/money";
import {
  createRfq, createRfqFromIndent, updateRfq, inviteRfqSuppliers, removeRfqSupplier, issueRfq, markRfqShared, markRfqDeclined, recordRfqQuote,
  getRfq, compareRfq, awardRfq, convertRfqToPurchaseOrders, cancelRfq, exportRfqCsv, listRfqs, allocateQuoteCharges, previewRfqConversion,
} from "@/server/services/rfq";
import { transitionPurchaseOrder, transitionIndent, createGRN, postGRN } from "@/server/services/procurement";
import { saveProcurementRules } from "@/server/services/procurementRules";
import { setVendorStatus } from "@/server/services/masterData";
import { currentQuantity } from "@/server/services/inventory";

const RUN = Date.now().toString(36);
const DAY = 86_400_000;
let orgId: string, A: string, B: string, kg: string, g: string, sack: string, box: string;
let owner: AccessContext, mgrA: AccessContext, storeA: AccessContext, cashierA: AccessContext, storeB: AccessContext, foreign: AccessContext;
let chicken: string, cheese: string, onion: string;
let n = 0;
const key = (l = "k") => `rfq-${l}-${RUN}-${++n}`;

const member = (role: string, outletId: string): AccessContext => ({ userId: `${role}-${outletId}-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: [role], outletRoles: { [outletId]: [role] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
const vendor = async (name: string, status = "ACTIVE") => (await prisma.vendor.create({ data: { organizationId: orgId, name: `${name} ${RUN} ${++n}`, status, active: status === "ACTIVE" } })).id;
const material = async (name: string, baseUnitId = kg) => (await prisma.material.create({ data: { organizationId: orgId, sku: `${name.toUpperCase()}-${RUN}-${++n}`, name: `${name} ${RUN}`, baseUnitId } })).id;

/** A request for chicken 10 kg, cheese 5 kg and onion 20 kg, issued to the given suppliers. */
async function issued(vendors: string[], extra: Partial<Parameters<typeof createRfq>[1]> = {}) {
  const { rfq } = await createRfq(storeA, { outletId: A, title: "Weekly", lines: [{ materialId: chicken, qty: 10 }, { materialId: cheese, qty: 5 }, { materialId: onion, qty: 20 }], vendorIds: vendors, ...extra }, key("c"));
  await issueRfq(storeA, rfq.id);
  return getRfq(prisma, storeA, rfq.id);
}
const lineOf = (r: Awaited<ReturnType<typeof getRfq>>, materialId: string) => r.lines.find((l) => l.materialId === materialId)!;
/** Record a quotation: prices per kg unless a unit is given. */
async function quote(r: Awaited<ReturnType<typeof getRfq>>, vendorId: string, prices: Array<{ m: string; qty: number; price: number; unitId?: string; taxPct?: number; discountPct?: number }>, extra: Record<string, unknown> = {}) {
  return (await recordRfqQuote(storeA, r.id, { vendorId, lines: prices.map((p) => ({ rfqLineId: lineOf(r, p.m).id, qty: p.qty, unitPrice: p.price, unitId: p.unitId, taxPct: p.taxPct ?? 5, discountPct: p.discountPct ?? 0 })), ...extra } as never, key("q"))).quote;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `RFQ ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `QA${RUN}`, name: "RFQ A", timezone: "Asia/Kolkata" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `QB${RUN}`, name: "RFQ B", timezone: "Asia/Kolkata" } })).id;
  kg = (await prisma.unit.create({ data: { organizationId: orgId, code: `kg${RUN}`, name: "kg", kind: "WEIGHT" } })).id;
  g = (await prisma.unit.create({ data: { organizationId: orgId, code: `g${RUN}`, name: "g", kind: "WEIGHT" } })).id;
  sack = (await prisma.unit.create({ data: { organizationId: orgId, code: `sack${RUN}`, name: "sack", kind: "COUNT" } })).id;
  box = (await prisma.unit.create({ data: { organizationId: orgId, code: `box${RUN}`, name: "box", kind: "COUNT" } })).id;
  await prisma.unitConversion.create({ data: { organizationId: orgId, fromUnitId: g, toUnitId: kg, factor: 0.001 } });
  owner = { userId: `owner-${RUN}`, organizationId: orgId, outletIds: [A, B], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };
  mgrA = member("MANAGER", A); storeA = member("STORE", A); cashierA = member("CASHIER", A); storeB = member("STORE", B);
  foreign = { userId: `foreign-${RUN}`, organizationId: (await prisma.organization.create({ data: { name: `RFQ other ${RUN}` } })).id, outletIds: [], roles: ["OWNER"], outletRoles: {}, orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };
  chicken = await material("Chicken");
  cheese = await material("Cheese");
  onion = await material("Onion");
  await prisma.unitConversion.create({ data: { organizationId: orgId, fromUnitId: sack, toUnitId: kg, factor: 25, materialId: onion } });
  await saveProcurementRules(owner, { autoApproveBelow: null, dualApprovalAtOrAbove: null });
});
afterAll(async () => { await prisma.$disconnect(); });

describe("C. creating a request", () => {
  it("C1 typed in: lines in base units, only ACTIVE suppliers; the same key returns the same request, another body is a 409", async () => {
    const v1 = await vendor("Meat"), pending = await vendor("Newcomer", "PENDING"), black = await vendor("Banned", "BLACKLISTED");
    const k = key("c1");
    const body = { outletId: A, title: "Meat", lines: [{ materialId: chicken, qty: 12.5 }, { materialId: cheese, qty: 2500, unitId: g, specification: "Mozzarella, block" }], vendorIds: [v1] };
    const { rfq, replayed } = await createRfq(storeA, body, k);
    expect(replayed).toBe(false);
    expect(rfq).toMatchObject({ status: "DRAFT", source: "MANUAL", number: expect.stringMatching(/^RFQ-/) });
    expect(rfq.lines.map((l) => [num(l.qty), num(l.baseQty)])).toEqual([[12.5, 12.5], [2500, 2.5]]);
    expect(rfq.suppliers.map((s) => s.status)).toEqual(["INVITED"]);
    const again = await createRfq(storeA, body, k);
    expect(again).toMatchObject({ replayed: true });
    expect(again.rfq.id).toBe(rfq.id);
    await expect(createRfq(storeA, { ...body, title: "Other" }, k)).rejects.toBeInstanceOf(ConflictError);
    expect(await prisma.rfq.count({ where: { organizationId: orgId, idempotencyKey: k } })).toBe(1);
    for (const bad of [pending, black]) await expect(createRfq(storeA, { ...body, vendorIds: [bad] }, key())).rejects.toThrow(/approval|blacklisted/);
    await expect(createRfq(storeA, { ...body, lines: [{ materialId: chicken, qty: 1 }, { materialId: chicken, qty: 2 }] }, key())).rejects.toThrow(/twice/);
    await expect(createRfq(storeA, { ...body, lines: [{ materialId: chicken, qty: -1 }] }, key())).rejects.toThrow();
    await expect(createRfq(storeA, { ...body, lines: [{ materialId: chicken, qty: 1, unitId: box }] }, key())).rejects.toThrow(/cannot be converted/);
    await expect(createRfq(storeA, body, undefined)).rejects.toThrow(/Idempotency-Key/);
  });

  it("C2 from an approved purchase request: lines copied; only one open request per purchase request; drafts are refused", async () => {
    const ind = await prisma.purchaseIndent.create({ data: { organizationId: orgId, outletId: A, number: `IND-Q-${++n}`, status: "DRAFT", lines: { create: [{ organizationId: orgId, materialId: onion, qty: 2, unitId: sack }] } } });
    await expect(createRfqFromIndent(storeA, ind.id, {}, key())).rejects.toThrow(/approved/);
    await transitionIndent(storeA, ind.id, "SUBMITTED");
    await transitionIndent(mgrA, ind.id, "APPROVED");
    const { rfq } = await createRfqFromIndent(storeA, ind.id, { vendorIds: [await vendor("Veg")] }, key());
    expect(rfq).toMatchObject({ source: "INDENT", indentId: ind.id });
    expect(num(rfq.lines[0].baseQty)).toBe(50); // 2 sacks x 25 kg
    await expect(createRfqFromIndent(storeA, ind.id, {}, key())).rejects.toThrow(/already open/);
  });
});

describe("I. issuing and sharing", () => {
  it("I1 issuing needs items and suppliers; after it the lines are frozen; sharing is recorded by a person, export and print never do it", async () => {
    const v = await vendor("=HYPERLINK(\"http://x\")");
    const { rfq } = await createRfq(storeA, { outletId: A, lines: [{ materialId: chicken, qty: 3 }] }, key());
    await expect(issueRfq(storeA, rfq.id)).rejects.toThrow(/Invite at least one/);
    await expect(exportRfqCsv(prisma, storeA, rfq.id)).rejects.toThrow(/Issue the request/);
    await inviteRfqSuppliers(storeA, rfq.id, { vendorIds: [v] });
    await updateRfq(storeA, rfq.id, { lines: [{ materialId: chicken, qty: 4, specification: "=1+1 fresh" }] });
    await issueRfq(storeA, rfq.id);
    await expect(updateRfq(storeA, rfq.id, { lines: [{ materialId: chicken, qty: 40 }] })).rejects.toThrow(/only the deadlines/);
    await expect(removeRfqSupplier(storeA, rfq.id, v)).rejects.toThrow(/draft/);
    const { csv, filename } = await exportRfqCsv(prisma, storeA, rfq.id, v);
    expect(filename).toMatch(/^RFQ-.*\.csv$/);
    expect(csv).toContain(`"'=HYPERLINK(""http://x"") ${RUN}`); // formula injection neutralised
    expect(csv).toContain("'=1+1 fresh");
    expect(csv).toMatch(/,4,/);
    expect((await getRfq(prisma, storeA, rfq.id)).suppliers[0].status).toBe("INVITED"); // exported is not shared
    const shared = await markRfqShared(storeA, rfq.id, v, { via: "WHATSAPP_MANUAL", note: "sent from the owner's phone" });
    expect(shared).toMatchObject({ status: "SHARED", sharedVia: "WHATSAPP_MANUAL" });
    await expect(markRfqShared(storeA, rfq.id, v, { via: "CARRIER_PIGEON" } as never)).rejects.toThrow();
    expect(await prisma.auditLog.count({ where: { entityId: rfq.id, action: "EXPORT" } })).toBe(1);
  });
});

describe("Q. quotations", () => {
  it("Q1 units convert (grams for a kg line, sacks for onions) or are refused; prices, taxes and quantities are validated", async () => {
    const v = await vendor("Dairy");
    const r = await issued([v]);
    await expect(quote(r, v, [{ m: cheese, qty: 5, price: 420, unitId: box }])).rejects.toThrow(/cannot be converted/);
    for (const bad of [{ price: 0 }, { price: -1 }, { qty: -5 }, { taxPct: 101 }, { taxPct: -5 }, { discountPct: 120 }, { price: 1.1234567 }]) {
      await expect(quote(r, v, [{ m: cheese, qty: 5, price: 420, ...bad }])).rejects.toThrow();
    }
    const q = await quote(r, v, [{ m: cheese, qty: 5000, price: 0.42, unitId: g }, { m: onion, qty: 1, price: 750, unitId: sack }]);
    const byLine = (m: string) => q.lines.find((l) => l.rfqLineId === lineOf(r, m).id)!;
    expect([num(byLine(cheese).baseQty), num(byLine(cheese).baseRate)]).toEqual([5, 420]); // 0.42 / g = 420 / kg
    expect([num(byLine(onion).baseQty), num(byLine(onion).baseRate)]).toEqual([25, 30]); // 750 / 25 kg sack
    expect(q.lines).toHaveLength(2); // a partial offer: no chicken
    expect((await getRfq(prisma, storeA, r.id)).status).toBe("QUOTING");
  });

  it("Q2 a second quotation from the same supplier is a revision; a replay is the same quotation; uninvited suppliers and drafts are refused", async () => {
    const v = await vendor("Rev"), stranger = await vendor("Stranger");
    const r = await issued([v]);
    const first = await quote(r, v, [{ m: chicken, qty: 10, price: 200 }]);
    const k = key("rev");
    const body = { vendorId: v, lines: [{ rfqLineId: lineOf(r, chicken).id, qty: 10, unitPrice: 195 }] };
    const second = await recordRfqQuote(storeA, r.id, body, k);
    expect(second.quote).toMatchObject({ id: first.id, revision: 2 });
    expect((await recordRfqQuote(storeA, r.id, body, k))).toMatchObject({ replayed: true });
    expect(await prisma.rfqQuote.count({ where: { rfqId: r.id } })).toBe(1);
    await expect(quote(r, stranger, [{ m: chicken, qty: 1, price: 1 }])).rejects.toThrow(/not invited/);
    await expect(recordRfqQuote(storeA, r.id, { ...body, discount: 999999 }, key())).rejects.toThrow(/discount is larger/);
    await expect(markRfqDeclined(storeA, r.id, v, { reason: "busy" })).rejects.toThrow(/has quoted/);
    const draft = (await createRfq(storeA, { outletId: A, lines: [{ materialId: chicken, qty: 1 }], vendorIds: [v] }, key())).rfq;
    await expect(recordRfqQuote(storeA, draft.id, { vendorId: v, lines: [{ rfqLineId: draft.lines[0].id, qty: 1, unitPrice: 1 }] }, key())).rejects.toThrow(/Issue the request/);
  });
});

describe("V. comparison", () => {
  it("V1 landed cost per base unit with tax, freight and discount shared by value — exact; the cheapest awardable offer is marked, not chosen", async () => {
    const [cheap, dear, late] = [await vendor("Cheap"), await vendor("Dear"), await vendor("Expired")];
    const r = await issued([cheap, dear, late]);
    // Cheap: chicken 10 kg @ 199.99 + onion 20 kg @ 33.33, 5 % tax, freight 100, discount 50.
    await quote(r, cheap, [{ m: chicken, qty: 10, price: 199.99 }, { m: onion, qty: 20, price: 33.33 }], { freight: 100, discount: 50, leadTimeDays: 2 });
    await quote(r, dear, [{ m: chicken, qty: 10, price: 210, taxPct: 0 }], { leadTimeDays: 1 });
    await quote(r, late, [{ m: chicken, qty: 10, price: 150 }], { validUntil: new Date(Date.now() - DAY), receivedAt: new Date(Date.now() - 3 * DAY) });
    const c = await compareRfq(prisma, storeA, r.id);
    const chickenLine = c.lines.find((l) => l.materialId === chicken)!;
    const o = (name: string) => chickenLine.offers.find((x) => x.vendorName.startsWith(name))!;
    // Cheap chicken: net 1999.90, tax 99.995 -> share of freight 100 x 1999.9/2666.5 = 75.0009..., discount 37.5004...
    const net = D("1999.9"), quoteNet = net.plus(D("666.6"));
    const landed = net.plus(net.times(0.05)).plus(D(100).times(net).div(quoteNet)).minus(D(50).times(net).div(quoteNet));
    expect(o("Cheap").landedCost).toBe(num(landed.toDecimalPlaces(2)));
    expect(o("Cheap").landedPerBaseUnit).toBe(num(landed.div(10).toDecimalPlaces(6)));
    expect(o("Dear").landedCost).toBe(2100);
    expect(o("Expired")).toMatchObject({ expired: true, awardable: false, notAwardableBecause: "Quotation expired" });
    expect(o("Expired").landedPerBaseUnit).toBeLessThan(o("Cheap").landedPerBaseUnit); // cheaper, but not awardable
    // The lowest PRICE is not the lowest LANDED cost: Cheap's 199.99 + 5 % tax + its freight share lands at about 213.74 a kg,
    // Dear's 210 has no tax. Dear is marked; nothing is chosen.
    expect(o("Cheap").unitPrice).toBeLessThan(o("Dear").unitPrice);
    expect(chickenLine.offers.filter((x) => x.lowestLanded).map((x) => x.vendorName)).toEqual([o("Dear").vendorName]);
    expect(chickenLine.offers.every((x) => x.coversRequired)).toBe(true);
    expect(c.lines.find((l) => l.materialId === cheese)!.offers).toHaveLength(0); // nobody quoted cheese
    expect((await getRfq(prisma, storeA, r.id)).awards).toHaveLength(0); // comparing decides nothing
  });
});

describe("A. awards", () => {
  it("A1 per line to different suppliers, one line shared between two (partial quantities); recorded with the approver", async () => {
    const [va, vb, vc] = [await vendor("A"), await vendor("B"), await vendor("C")];
    const r = await issued([va, vb, vc]);
    const qa = await quote(r, va, [{ m: chicken, qty: 10, price: 200 }, { m: onion, qty: 12, price: 30 }]);
    const qb = await quote(r, vb, [{ m: cheese, qty: 5, price: 400 }]);
    const qc = await quote(r, vc, [{ m: onion, qty: 1, price: 700, unitId: sack, discountPct: 10 }]);
    const ql = (q: typeof qa, m: string) => q.lines.find((l) => l.rfqLineId === lineOf(r, m).id)!.id;
    await expect(awardRfq(storeA, r.id, { awards: [{ quoteLineId: ql(qa, chicken) }] })).rejects.toBeInstanceOf(ForbiddenError);
    await awardRfq(mgrA, r.id, { awards: [{ quoteLineId: ql(qa, chicken) }, { quoteLineId: ql(qb, cheese) }, { quoteLineId: ql(qa, onion), qty: 12 }, { quoteLineId: ql(qc, onion), qty: 0.32, reason: "rest of the onions" }] });
    const after = await getRfq(prisma, storeA, r.id);
    expect(after.status).toBe("AWARDED");
    const aw = (vid: string, m: string) => after.awards.find((a) => a.vendorId === vid && a.rfqLineId === lineOf(r, m).id)!;
    expect(num(aw(va, chicken).baseQty)).toBe(10);
    expect(num(aw(vb, cheese).baseQty)).toBe(5);
    expect(num(aw(va, onion).baseQty)).toBe(12);
    expect(num(aw(vc, onion).baseQty)).toBe(8); // 0.32 sack = 8 kg: 12 + 8 = the 20 kg requested
    expect(num(aw(vc, onion).rate)).toBe(630); // 700 less 10 %
    expect(aw(vc, onion)).toMatchObject({ approvedById: mgrA.userId, reason: "rest of the onions" });
  });

  it("A2 more than requested or more than offered is refused; an expired quotation needs an approved exception with a reason", async () => {
    const [v, old] = [await vendor("Over"), await vendor("Old")];
    const r = await issued([v, old]);
    const q = await quote(r, v, [{ m: chicken, qty: 15, price: 200 }]);
    const o = await quote(r, old, [{ m: cheese, qty: 5, price: 400 }], { validUntil: new Date(Date.now() - DAY), receivedAt: new Date(Date.now() - 5 * DAY) });
    await expect(awardRfq(mgrA, r.id, { awards: [{ quoteLineId: q.lines[0].id, qty: 16 }] })).rejects.toThrow(/offered 15/);
    await expect(awardRfq(mgrA, r.id, { awards: [{ quoteLineId: q.lines[0].id, qty: 12 }] })).rejects.toThrow(/More than the requested/);
    await expect(awardRfq(mgrA, r.id, { awards: [{ quoteLineId: o.lines[0].id }] })).rejects.toThrow(/expired/);
    await expect(awardRfq(mgrA, r.id, { awards: [{ quoteLineId: o.lines[0].id }], allowExpired: true })).rejects.toThrow(/reason/);
    expect((await getRfq(prisma, storeA, r.id)).awards).toHaveLength(0); // nothing half-written
    await awardRfq(mgrA, r.id, { awards: [{ quoteLineId: q.lines[0].id, qty: 12 }, { quoteLineId: o.lines[0].id }], allowExpired: true, allowOverRequest: true, reason: "Supplier confirmed by phone; full crate" });
    const aw = (await getRfq(prisma, storeA, r.id)).awards;
    expect(aw.find((a) => a.vendorId === v)).toMatchObject({ overRequested: true, expiredOverride: false });
    expect(aw.find((a) => a.vendorId === old)).toMatchObject({ expiredOverride: true });
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityId: r.id, action: "APPROVE" } });
    expect(JSON.parse(audit.after!)).toMatchObject({ expiredOverride: true, overRequested: true, reason: "Supplier confirmed by phone; full crate" });
  });

  it("A3 two managers awarding at once: one decision stands, the other is refused; a supplier deactivated after quoting cannot win", async () => {
    const [v1, v2, gone] = [await vendor("Race1"), await vendor("Race2"), await vendor("Gone")];
    const r = await issued([v1, v2, gone]);
    const q1 = await quote(r, v1, [{ m: chicken, qty: 10, price: 200 }]);
    const q2 = await quote(r, v2, [{ m: chicken, qty: 10, price: 190 }]);
    const qg = await quote(r, gone, [{ m: cheese, qty: 5, price: 300 }]);
    await setVendorStatus(owner, gone, { status: "INACTIVE", reason: "closed shop" } as never);
    await expect(awardRfq(mgrA, r.id, { awards: [{ quoteLineId: qg.lines[0].id }] })).rejects.toThrow(/inactive/);
    expect((await compareRfq(prisma, storeA, r.id)).lines.find((l) => l.materialId === cheese)!.offers[0]).toMatchObject({ awardable: false });
    const results = await Promise.allSettled([awardRfq(mgrA, r.id, { awards: [{ quoteLineId: q1.lines[0].id }] }), awardRfq(owner, r.id, { awards: [{ quoteLineId: q2.lines[0].id }] })]);
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    expect((results.find((x) => x.status === "rejected") as PromiseRejectedResult).reason).toBeInstanceOf(ValidationError);
    const aw = (await getRfq(prisma, storeA, r.id)).awards;
    expect(aw).toHaveLength(1);
    // Frozen after the award: no quotes, no edits, no new suppliers.
    await expect(quote(r, v1, [{ m: chicken, qty: 10, price: 1 }])).rejects.toThrow(/closed/);
    await expect(updateRfq(storeA, r.id, { notes: "late" })).rejects.toThrow(/cannot be changed/);
    await expect(inviteRfqSuppliers(storeA, r.id, { vendorIds: [await vendor("Late")] })).rejects.toThrow(/cannot be added/);
  });
});

describe("P. purchase orders", () => {
  it("P1 one DRAFT purchase order per supplier with the awarded lines (quote unit, discounted rate, tax); repeats and races return the same orders", async () => {
    const [va, vc] = [await vendor("PO A"), await vendor("PO C")];
    const r = await issued([va, vc]);
    const qa = await quote(r, va, [{ m: chicken, qty: 10, price: 200 }, { m: cheese, qty: 5, price: 400, taxPct: 12 }], { freight: 150, reference: "QA-77", paymentTerms: "Net 15" });
    const qc = await quote(r, vc, [{ m: onion, qty: 1, price: 700, unitId: sack, discountPct: 10 }], { leadTimeDays: 3 });
    await awardRfq(mgrA, r.id, { awards: [...qa.lines.map((l) => ({ quoteLineId: l.id })), { quoteLineId: qc.lines[0].id, qty: 0.8 }] });
    const runs = await Promise.allSettled([convertRfqToPurchaseOrders(storeA, r.id), convertRfqToPurchaseOrders(storeA, r.id)]);
    for (const x of runs) expect(x.status).toBe("fulfilled");
    const pos = await prisma.purchaseOrder.findMany({ where: { rfqId: r.id }, include: { lines: true } });
    expect(pos).toHaveLength(2);
    const poA = pos.find((p) => p.vendorId === va)!, poC = pos.find((p) => p.vendorId === vc)!;
    expect(poA).toMatchObject({ status: "DRAFT", source: "RFQ", idempotencyKey: `rfq:${r.id}:${va}` });
    expect(num(poA.subtotal)).toBe(4000);
    expect(num(poA.tax)).toBe(340); // 2000 x 5 % + 2000 x 12 %
    expect(poA.notes).toMatch(/quotation QA-77.*freight ₹150\.00.*Payment: Net 15/);
    expect(poC.lines[0]).toMatchObject({ unitId: sack });
    expect([num(poC.lines[0].qty), num(poC.lines[0].rate)]).toEqual([0.8, 630]);
    expect((await getRfq(prisma, storeA, r.id)).status).toBe("CLOSED");
    const again = await convertRfqToPurchaseOrders(storeA, r.id);
    expect(again.replayed).toBe(true);
    expect(again.purchaseOrders.map((p) => p.id).sort()).toEqual(pos.map((p) => p.id).sort());
    expect((await getRfq(prisma, storeA, r.id)).awards.every((a) => a.poId)).toBe(true);
  });

  it("P2 the orders follow the normal approval rules, receiving and stock: dual approval above the limit, GRN posts stock once", async () => {
    await saveProcurementRules(owner, { autoApproveBelow: null, dualApprovalAtOrAbove: 1000 });
    const v = await vendor("Approve");
    const r = await issued([v]);
    const q = await quote(r, v, [{ m: chicken, qty: 10, price: 200, taxPct: 0 }]);
    await awardRfq(mgrA, r.id, { awards: [{ quoteLineId: q.lines[0].id }] });
    const [po] = (await convertRfqToPurchaseOrders(storeA, r.id)).purchaseOrders;
    await transitionPurchaseOrder(storeA, po.id, "SUBMITTED");
    await transitionPurchaseOrder(mgrA, po.id, "APPROVED");
    expect((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).status).toBe("SUBMITTED"); // first of two approvals
    await transitionPurchaseOrder(owner, po.id, "APPROVED");
    await transitionPurchaseOrder(storeA, po.id, "ORDERED");
    const before = num(await currentQuantity(prisma, owner, A, chicken));
    const grn = await createGRN(storeA, { outletId: A, vendorId: v, poId: po.id, lines: [{ materialId: chicken, qty: 10, rate: 200 }] }, undefined, key());
    await postGRN(storeA, grn.id);
    expect(num(await currentQuantity(prisma, owner, A, chicken))).toBe(before + 10);
    await Promise.allSettled([postGRN(storeA, grn.id)]); // posting again (a retry) never adds the stock twice
    expect(num(await currentQuantity(prisma, owner, A, chicken))).toBe(before + 10);
    await saveProcurementRules(owner, { autoApproveBelow: null, dualApprovalAtOrAbove: null });
  });

  it("P3 all or nothing: a supplier dropped after the award stops the whole conversion; a purchase request ordered meanwhile stops it too", async () => {
    const [ok, dropped] = [await vendor("Stays"), await vendor("Drops")];
    const r = await issued([ok, dropped]);
    const q1 = await quote(r, ok, [{ m: chicken, qty: 10, price: 200 }]);
    const q2 = await quote(r, dropped, [{ m: cheese, qty: 5, price: 400 }]);
    await awardRfq(mgrA, r.id, { awards: [{ quoteLineId: q1.lines[0].id }, { quoteLineId: q2.lines[0].id }] });
    await setVendorStatus(owner, dropped, { status: "BLACKLISTED", reason: "bad batch" } as never);
    await expect(convertRfqToPurchaseOrders(storeA, r.id)).rejects.toThrow(/blacklisted/);
    expect(await prisma.purchaseOrder.count({ where: { rfqId: r.id } })).toBe(0);
    expect((await getRfq(prisma, storeA, r.id)).status).toBe("AWARDED");

    const ind = await prisma.purchaseIndent.create({ data: { organizationId: orgId, outletId: A, number: `IND-Q-${++n}`, status: "APPROVED", lines: { create: [{ organizationId: orgId, materialId: chicken, qty: 4 }] } } });
    const vi = await vendor("Indent");
    const { rfq } = await createRfqFromIndent(storeA, ind.id, { vendorIds: [vi] }, key());
    await issueRfq(storeA, rfq.id);
    const qi = await recordRfqQuote(storeA, rfq.id, { vendorId: vi, lines: [{ rfqLineId: rfq.lines[0].id, qty: 4, unitPrice: 210 }] }, key());
    await awardRfq(mgrA, rfq.id, { awards: [{ quoteLineId: qi.quote.lines[0].id }] });
    await prisma.purchaseIndent.update({ where: { id: ind.id }, data: { status: "CLOSED" } }); // ordered by hand meanwhile
    await expect(convertRfqToPurchaseOrders(storeA, rfq.id)).rejects.toThrow(/not ordered elsewhere/);
    await prisma.purchaseIndent.update({ where: { id: ind.id }, data: { status: "APPROVED" } });
    await convertRfqToPurchaseOrders(storeA, rfq.id);
    expect((await prisma.purchaseIndent.findUniqueOrThrow({ where: { id: ind.id } })).status).toBe("CLOSED");
  });
});

describe("X. cancelling, permissions and tenants", () => {
  it("X1 cancelling needs a reason; after the award only an approver may, and never while its purchase orders are alive", async () => {
    const v = await vendor("Cancel");
    const r = await issued([v]);
    await expect(cancelRfq(storeA, r.id, {})).rejects.toThrow();
    const c = await cancelRfq(storeA, r.id, { reason: "Menu changed" });
    expect(c).toMatchObject({ status: "CANCELLED", cancelReason: "Menu changed" });
    await expect(cancelRfq(storeA, r.id, { reason: "again" })).rejects.toBeInstanceOf(ValidationError);
    const r2 = await issued([v]);
    const q = await quote(r2, v, [{ m: chicken, qty: 10, price: 200 }]);
    await awardRfq(mgrA, r2.id, { awards: [{ quoteLineId: q.lines[0].id }] });
    await expect(cancelRfq(storeA, r2.id, { reason: "changed mind" })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await cancelRfq(mgrA, r2.id, { reason: "Changed supplier strategy" })).toMatchObject({ status: "CANCELLED" });
    const r3 = await issued([v]);
    const q3 = await quote(r3, v, [{ m: chicken, qty: 10, price: 200 }]);
    await awardRfq(mgrA, r3.id, { awards: [{ quoteLineId: q3.lines[0].id }] });
    await convertRfqToPurchaseOrders(storeA, r3.id);
    await expect(cancelRfq(mgrA, r3.id, { reason: "too late" })).rejects.toBeInstanceOf(ValidationError); // CLOSED: its PO stands
    expect(await prisma.purchaseOrder.count({ where: { rfqId: r3.id, status: "DRAFT" } })).toBe(1);
  });

  it("X2 the cashier cannot see or touch requests; another outlet's store cannot; another organization gets not-found", async () => {
    const v = await vendor("Perm");
    const r = await issued([v]);
    await expect(listRfqs(prisma, cashierA, { outletId: A })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getRfq(prisma, cashierA, r.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(createRfq(cashierA, { outletId: A, lines: [{ materialId: chicken, qty: 1 }] }, key())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getRfq(prisma, storeB, r.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(recordRfqQuote(storeB, r.id, { vendorId: v, lines: [{ rfqLineId: r.lines[0].id, qty: 1, unitPrice: 1 }] }, key())).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getRfq(prisma, foreign, r.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(compareRfq(prisma, foreign, r.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(exportRfqCsv(prisma, foreign, r.id)).rejects.toBeInstanceOf(NotFoundError);
    const listed = await listRfqs(prisma, storeA, { outletId: A });
    expect(listed.items.some((x) => x.id === r.id)).toBe(true);
    expect((await listRfqs(prisma, storeB, { outletId: B })).items.some((x) => x.id === r.id)).toBe(false);
  });

  it("X3 restart: a request, its quotes and awards read back the same after the connection is reopened", async () => {
    const v = await vendor("Persist");
    const r = await issued([v]);
    const q = await quote(r, v, [{ m: chicken, qty: 10, price: 199.995 }]);
    await awardRfq(mgrA, r.id, { awards: [{ quoteLineId: q.lines[0].id }] });
    const before = await getRfq(prisma, storeA, r.id);
    await prisma.$disconnect();
    await prisma.$connect();
    const after = await getRfq(prisma, storeA, r.id);
    expect(after).toEqual(before);
    expect(num(after.awards[0].rate)).toBe(199.995);
  });
});

describe("Q. quotation charges on the purchase orders (hardening 1.4)", () => {
  async function partlyAwarded(reference: string) {
    const v = await vendor("Charges");
    const r = await issued([v]);
    // Goods 2000 (chicken) + 2000 (cheese) = 4000 quoted, 5 % tax; freight 300 and a 100 discount for the whole quotation.
    const q = await quote(r, v, [{ m: chicken, qty: 10, price: 200 }, { m: cheese, qty: 5, price: 400 }], { freight: 300, discount: 100, reference });
    const chickenLine = q.lines.find((l) => l.rfqLineId === lineOf(r, chicken).id)!;
    await awardRfq(mgrA, r.id, { awards: [{ quoteLineId: chickenLine.id }] }); // only half of the quotation's goods
    return { r, v };
  }

  it("Q1 the pure rule: full award as quoted; part award prorated or as quoted only when chosen, otherwise unresolved", () => {
    const quoteCharges = { freight: D(300), discount: D(100) };
    expect(allocateQuoteCharges(quoteCharges, D(4000), D(4000))).toMatchObject({ partial: false, basis: "AS_QUOTED", freight: 300, discount: 100, needsDecision: false });
    expect(allocateQuoteCharges(quoteCharges, D(4000), D(4000), "PRORATED")).toMatchObject({ basis: "AS_QUOTED" }); // a full award is never prorated
    expect(allocateQuoteCharges(quoteCharges, D(4000), D(2000))).toMatchObject({ partial: true, basis: "UNRESOLVED", freight: null, discount: null, needsDecision: true });
    expect(allocateQuoteCharges(quoteCharges, D(3000), D(1000), "PRORATED")).toMatchObject({ basis: "PRORATED", freight: 100, discount: 33.33 });
    expect(allocateQuoteCharges(quoteCharges, D(4000), D(2000), "AS_QUOTED")).toMatchObject({ basis: "AS_QUOTED", freight: 300, discount: 100 });
    expect(allocateQuoteCharges({ freight: D(0), discount: D(0) }, D(4000), D(2000))).toMatchObject({ basis: "NONE", needsDecision: false });
  });

  it("Q2 a part award with no decision is raised UNRESOLVED (no invented figure); the preview says a decision is needed", async () => {
    const { r, v } = await partlyAwarded("QF-1");
    const preview = await previewRfqConversion(prisma, storeA, r.id);
    expect(preview.suppliers).toEqual([expect.objectContaining({ vendorId: v, quotedGoods: 4000, awardedGoods: 2000, partial: true, basis: "UNRESOLVED", needsDecision: true, freight: null })]);
    const [po] = (await convertRfqToPurchaseOrders(storeA, r.id)).purchaseOrders;
    expect(num(po.total)).toBe(2100); // goods + tax only: the charges are not stock lines
    expect(po.notes).toMatch(/UNRESOLVED CHARGES: quotation QF-1 has freight ₹300\.00 and a discount of ₹100\.00 for the whole quotation, but only ₹2000\.00 of its ₹4000\.00 was awarded/);
    expect(po.notes).not.toMatch(/Expected payable/);
  });

  it("Q3 the buyer's decision: prorated by goods value, stated with the expected payable and audited", async () => {
    const { r, v } = await partlyAwarded("QF-2");
    await expect(convertRfqToPurchaseOrders(storeA, r.id, { charges: { "not-awarded": "PRORATED" } })).rejects.toThrow(ValidationError);
    await expect(convertRfqToPurchaseOrders(storeA, r.id, { charges: { [v]: "HALF" } } as never)).rejects.toThrow();
    const [po] = (await convertRfqToPurchaseOrders(storeA, r.id, { charges: { [v]: "PRORATED" } })).purchaseOrders;
    expect(po.notes).toMatch(/prorated to the ₹2000\.00 of ₹4000\.00 awarded: freight ₹150\.00 of ₹300\.00, discount ₹50\.00 of ₹100\.00\. Expected payable ₹2200\.00 \(PO total ₹2100\.00 \+ freight ₹150\.00 − discount ₹50\.00\)/);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "PurchaseOrder", entityId: po.id, action: "CREATE" } });
    expect(JSON.parse(audit.after as string)).toMatchObject({ charges: { basis: "PRORATED", partial: true, freight: 150, discount: 50, quotedGoods: 4000, awardedGoods: 2000 } });
  });
});
