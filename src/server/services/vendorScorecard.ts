/**
 * Vendor scorecard (roadmap G-22): how each vendor served one outlet over a period, from posted goods receipts and the
 * stock ledger (rates per base unit, so pack sizes compare). For every vendor that delivered:
 *
 *  - receipts and received value (the ledger's PURCHASE_RECEIPT amounts) and its share of everything received;
 *  - on time: of its receipts against a purchase order with an expected date, those received on or before that business
 *    day in the outlet's calendar. No expected date on any of them: not measured (null), never "100%";
 *  - damaged: damaged quantity as a share of the quantity on its receipt lines;
 *  - price rises: receipt rows whose rate per base unit is INSIGHT_RULES.priceChangePct % or more above the same
 *    material's previous receipt at this outlet (from any vendor: what was paid last), out of the rows that had one.
 *
 * Needs purchase.view at the outlet (the people who see purchase prices).
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, ValidationError } from "@/server/db/scope";
import { D, money, num } from "@/domain/money";
import { businessDayRange } from "@/domain/time";
import { authorizedOutletIds } from "@/server/services/analytics";
import { outletDayCalendar } from "@/server/services/businessDay";
import { INSIGHT_RULES } from "@/server/services/insights";

/** How far back a receipt looks for the previous price of the same material. */
export const PRICE_LOOKBACK_DAYS = 365;

export type VendorScore = {
  vendorId: string;
  vendor: string;
  receipts: number;
  value: number;
  sharePct: number;
  onTimePct: number | null;
  onTimeOf: number;
  damagedPct: number | null;
  priceRises: number;
  comparedOf: number;
};

const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

export async function vendorScorecard(db: PrismaClient, ctx: AccessContext, f: { outletId: string; from?: Date; to?: Date }): Promise<VendorScore[]> {
  if (f.from && f.to && f.from > f.to) throw new ValidationError("'from' must be before 'to'");
  authorizedOutletIds(ctx, { outletId: f.outletId }, "purchase.view");
  const receivedAt = f.from || f.to ? { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } : undefined;
  const grns = await db.goodsReceipt.findMany({
    where: { organizationId: ctx.organizationId, outletId: f.outletId, status: "POSTED", ...(receivedAt ? { receivedAt } : {}) },
    select: { id: true, vendorId: true, receivedAt: true, po: { select: { expectedDate: true } }, lines: { select: { qty: true, damagedQty: true } } },
  });
  if (!grns.length) return [];
  const [rows, cal, vendors] = await Promise.all([
    db.inventoryLedger.findMany({
      where: { organizationId: ctx.organizationId, outletId: f.outletId, txnType: "PURCHASE_RECEIPT", sourceType: "GRN", sourceId: { in: grns.map((g) => g.id) } },
      select: { id: true, materialId: true, rate: true, amount: true, createdAt: true, sourceId: true },
    }),
    outletDayCalendar(db, f.outletId),
    db.vendor.findMany({ where: { organizationId: ctx.organizationId, id: { in: [...new Set(grns.map((g) => g.vendorId))] } }, select: { id: true, name: true } }),
  ]);

  // The previous receipt price of each material before each row (any vendor, this outlet).
  const previous = new Map<string, ReturnType<typeof D>>();
  if (rows.length) {
    const earliest = new Date(Math.min(...rows.map((r) => r.createdAt.getTime())) - PRICE_LOOKBACK_DAYS * 86_400_000);
    const latest = new Date(Math.max(...rows.map((r) => r.createdAt.getTime())));
    const history = await db.inventoryLedger.findMany({
      where: { organizationId: ctx.organizationId, outletId: f.outletId, txnType: "PURCHASE_RECEIPT", materialId: { in: [...new Set(rows.map((r) => r.materialId))] }, createdAt: { gte: earliest, lte: latest } },
      select: { id: true, materialId: true, rate: true },
      orderBy: [{ materialId: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    });
    let last: { materialId: string; rate: ReturnType<typeof D> } | null = null;
    for (const h of history) {
      if (last && last.materialId === h.materialId) previous.set(h.id, last.rate);
      last = { materialId: h.materialId, rate: D(h.rate) };
    }
  }

  type Acc = { receipts: number; value: ReturnType<typeof D>; onTime: number; onTimeOf: number; qty: ReturnType<typeof D>; damaged: ReturnType<typeof D>; rises: number; compared: number };
  const by = new Map<string, Acc>();
  const acc = (vendorId: string) => by.get(vendorId) ?? by.set(vendorId, { receipts: 0, value: D(0), onTime: 0, onTimeOf: 0, qty: D(0), damaged: D(0), rises: 0, compared: 0 }).get(vendorId)!;
  const vendorOfGrn = new Map(grns.map((g) => [g.id, g.vendorId]));
  for (const g of grns) {
    const a = acc(g.vendorId);
    a.receipts++;
    if (g.po?.expectedDate) {
      a.onTimeOf++;
      if (businessDayRange(g.receivedAt, cal).date <= businessDayRange(g.po.expectedDate, cal).date) a.onTime++;
    }
    for (const l of g.lines) {
      a.qty = a.qty.plus(D(l.qty));
      a.damaged = a.damaged.plus(D(l.damagedQty));
    }
  }
  const rise = D(INSIGHT_RULES.priceChangePct).div(100);
  for (const r of rows) {
    const a = acc(vendorOfGrn.get(r.sourceId!)!);
    a.value = a.value.plus(D(r.amount).abs());
    const prev = previous.get(r.id);
    if (prev && prev.gt(0)) {
      a.compared++;
      if (D(r.rate).minus(prev).div(prev).gte(rise)) a.rises++;
    }
  }
  const names = new Map(vendors.map((v) => [v.id, v.name]));
  const total = [...by.values()].reduce((s, a) => s.plus(a.value), D(0));
  return [...by.entries()]
    .map(([vendorId, a]): VendorScore => ({
      vendorId,
      vendor: names.get(vendorId) ?? "Vendor",
      receipts: a.receipts,
      value: num(money(a.value)),
      sharePct: total.gt(0) ? num(a.value.div(total).times(100).toDecimalPlaces(1)) : 0,
      onTimePct: pct(a.onTime, a.onTimeOf),
      onTimeOf: a.onTimeOf,
      damagedPct: a.qty.gt(0) ? num(a.damaged.div(a.qty).times(100).toDecimalPlaces(1)) : null,
      priceRises: a.rises,
      comparedOf: a.compared,
    }))
    .sort((x, y) => y.value - x.value || x.vendor.localeCompare(y.vendor));
}
