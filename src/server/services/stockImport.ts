/**
 * Opening stock import (setup / onboarding).
 *
 * Takes rows keyed by ingredient NAME and unit CODE (what an owner types or
 * pastes during setup), resolves them to the organization's materials and
 * units, and posts them through the existing ledger service
 * `recordOpeningStock` (inventory.ts). That service writes one
 * OPENING_BALANCE InventoryLedger row per material with the unique
 * `sourceRef` `opening:<outlet>:<material>`, so:
 *
 *  - Opening stock is NOT a procurement event: no GoodsReceipt, purchase
 *    order, purchase bill or vendor payment is created, so no vendor liability
 *    can arise (a GoodsReceipt requires a real vendorId and is the first step
 *    of the procurement / three-way-match chain).
 *  - All-or-nothing: every row is validated (format, material, unit and unit
 *    conversion) before any write, and the resolution plus every ledger write
 *    run in ONE `runInTx` transaction; any failure rolls the whole import back.
 *  - Retry safety comes from the database unique constraint on
 *    InventoryLedger.sourceRef: an identical retry is a no-op ("replayed"), a
 *    retry with a different quantity / rate / batch number is REFUSED (use a
 *    stock adjustment or a stock count), and a material that already has
 *    movements at the outlet is refused.
 */
import { z } from "zod";
import { D, money } from "@/domain/money";
import { prisma } from "@/server/db/client";
import { ValidationError, assertOutletAccess, type AccessContext } from "@/server/db/scope";
import { assertOutletInOrg } from "@/server/db/outletGuard";
import { assertCan } from "@/server/auth/rbac";
import { runInTx, type Client } from "@/server/services/_workflow";
import { recordOpeningStock, resolveUnit } from "@/server/services/inventory";

/** Opening stock entry as submitted by the setup screen. */
export interface StockImportItem {
  ingredientName: string;
  quantity: number;
  unit: string; // unit code, e.g. "kg"
  costPerUnit?: number; // per `unit`
  totalCost?: number; // for the whole quantity
  batchNo?: string;
}

export interface StockImportRowError {
  row: number; // 1-based position in the submitted list
  ingredientName: string;
  error: string;
}

export interface StockImportResult {
  summary: { valid: number; invalid: number };
  valid: StockImportItem[];
  invalid: StockImportRowError[];
}

export interface OpeningStockImportResult {
  /** Rows newly posted to the ledger by this call. */
  importedCount: number;
  /** Rows that were already posted with identical values (a retry). */
  replayedCount: number;
  /** Sum of qty × rate over all rows (base units), 2 decimals. */
  totalValue: string;
  lines: Array<{ ingredientName: string; materialId: string; qty: string; rate: string; replayed: boolean }>;
}

/** Report shape consumed by importReconciliation.ts (unchanged contract). */
export interface StockImportReport {
  sourceCount: number;
  importedCount: number;
  totalValue: string;
  validationErrors: number;
  itemsWithMissingMaterials: string[];
  importedStock: { ingredientName: string; quantity: string; unit: string; costPerUnit?: string; totalCost: string }[];
}

export const MAX_OPENING_STOCK_ROWS = 500; // same bound as recordOpeningStock
const MAX_QTY = 1_000_000_000;
const MAX_RATE = 100_000_000;

const normName = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const absent = (v: unknown) => v === undefined || v === null;

/**
 * Format validation only (no database access): required fields, numeric
 * ranges, cost consistency and duplicate ingredient rows. Policy: an
 * ingredient may appear only once per import (case-insensitive), because
 * opening stock is at most one ledger row per material.
 */
export function validateStockImport(items: unknown[]): StockImportResult {
  const valid: StockImportItem[] = [];
  const invalid: StockImportRowError[] = [];
  const seen = new Set<string>();

  items.forEach((raw, idx) => {
    const item = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const errors: string[] = [];
    const name = typeof item.ingredientName === "string" ? item.ingredientName.trim() : "";
    const unit = typeof item.unit === "string" ? item.unit.trim() : "";
    const { quantity, costPerUnit, totalCost, batchNo } = item;

    if (!name) errors.push("ingredientName is required");
    else if (name.length > 200) errors.push("ingredientName is too long");
    if (!isNum(quantity) || quantity <= 0) errors.push("quantity must be positive");
    else if (quantity > MAX_QTY) errors.push("quantity is too large");
    if (!unit) errors.push("unit is required");
    else if (unit.length > 50) errors.push("unit is too long");
    if (!absent(costPerUnit) && (!isNum(costPerUnit) || costPerUnit < 0 || costPerUnit > MAX_RATE)) errors.push("costPerUnit must be a non-negative number");
    if (!absent(totalCost) && (!isNum(totalCost) || totalCost < 0)) errors.push("totalCost must be a non-negative number");
    if (isNum(quantity) && quantity > 0 && isNum(costPerUnit) && isNum(totalCost) && D(costPerUnit).times(quantity).minus(totalCost).abs().gt(0.01)) {
      errors.push("costPerUnit × quantity does not match totalCost");
    }
    if (!absent(batchNo) && (typeof batchNo !== "string" || !batchNo.trim() || batchNo.trim().length > 100)) errors.push("batchNo must be a non-empty text of at most 100 characters");
    if (name) {
      if (seen.has(normName(name))) errors.push("duplicate ingredient: each ingredient may appear only once per import");
      seen.add(normName(name));
    }

    if (errors.length > 0) {
      invalid.push({ row: idx + 1, ingredientName: name || `Row ${idx + 1}`, error: errors.join("; ") });
    } else {
      valid.push({
        ingredientName: name,
        quantity: quantity as number,
        unit,
        ...(isNum(costPerUnit) ? { costPerUnit } : {}),
        ...(isNum(totalCost) ? { totalCost } : {}),
        ...(typeof batchNo === "string" ? { batchNo: batchNo.trim() } : {}),
      });
    }
  });

  return { summary: { valid: valid.length, invalid: invalid.length }, valid, invalid };
}

const importInput = z.object({
  outletId: z.string().min(1),
  items: z.array(z.unknown()).min(1, "Add at least one stock item").max(MAX_OPENING_STOCK_ROWS),
  note: z.string().trim().max(500).optional(),
});

/** Per-unit rate in the submitted unit: costPerUnit, else totalCost ÷ quantity, else 0. */
function rateOf(item: StockImportItem): number {
  if (item.costPerUnit !== undefined) return item.costPerUnit;
  if (item.totalCost !== undefined) return D(item.totalCost).div(item.quantity).toDecimalPlaces(6).toNumber();
  return 0;
}

/**
 * Import opening stock, all-or-nothing. Requires `inventory.adjust` at the
 * outlet (the same permission as recordOpeningStock). Throws ValidationError
 * (422) with `details.errors` listing every offending row; nothing is written
 * in that case.
 */
export async function importOpeningStock(ctx: AccessContext, input: unknown, db: Client = prisma): Promise<OpeningStockImportResult> {
  const data = importInput.parse(input);
  // Authorize before reading anything (material names must not be probeable).
  assertOutletAccess(ctx, data.outletId);
  assertCan(ctx, "inventory.adjust", data.outletId);

  const format = validateStockImport(data.items);
  if (format.invalid.length > 0) {
    throw new ValidationError(`Opening stock import rejected: ${format.invalid.length} invalid row(s); nothing was imported`, { errors: format.invalid });
  }
  const items = format.valid;

  return runInTx(db, async (tx) => {
    await assertOutletInOrg(tx, ctx, data.outletId);

    // Resolve names and unit codes within the caller's organization only.
    // (Matched in memory: case-insensitive `mode` is PostgreSQL-only.)
    const [materials, units] = await Promise.all([
      tx.material.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, name: true, active: true } }),
      tx.unit.findMany({ where: { organizationId: ctx.organizationId }, select: { id: true, code: true, active: true } }),
    ]);
    const byName = new Map<string, typeof materials>();
    for (const m of materials) byName.set(normName(m.name), [...(byName.get(normName(m.name)) ?? []), m]);

    const errors: StockImportRowError[] = [];
    const lines: Array<{ materialId: string; qty: number; rate: number; unitId: string; batchNo?: string }> = [];
    for (const [idx, item] of items.entries()) {
      const fail = (error: string) => errors.push({ row: idx + 1, ingredientName: item.ingredientName, error });
      const matches = byName.get(normName(item.ingredientName)) ?? [];
      if (matches.length === 0) { fail("material not found in inventory"); continue; }
      if (matches.length > 1) { fail("ambiguous: more than one material has this name"); continue; }
      const material = matches[0];
      if (!material.active) { fail("material is inactive"); continue; }

      const exact = units.filter((u) => u.code === item.unit);
      const unitMatches = exact.length ? exact : units.filter((u) => u.code.toLowerCase() === item.unit.toLowerCase());
      if (unitMatches.length !== 1) { fail(unitMatches.length ? `ambiguous unit "${item.unit}"` : `unit "${item.unit}" not found`); continue; }
      const unit = unitMatches[0];
      if (!unit.active) { fail(`unit "${item.unit}" is inactive`); continue; }
      try {
        await resolveUnit(tx, ctx, material.id, unit.id);
      } catch (e) {
        if (!(e instanceof ValidationError)) throw e;
        fail(`unit "${item.unit}" cannot be converted to this material's base unit`);
        continue;
      }
      lines.push({ materialId: material.id, qty: item.quantity, rate: rateOf(item), unitId: unit.id, ...(item.batchNo ? { batchNo: item.batchNo } : {}) });
    }

    // REJECT THE ENTIRE IMPORT if any row cannot be resolved; nothing has been written yet.
    if (errors.length > 0) {
      throw new ValidationError(`Opening stock import rejected: ${errors.length} row(s) could not be matched; nothing was imported`, { errors });
    }

    // Joins this transaction (a nested runInTx reuses the caller's tx): any
    // failure below (already-moved material, conflicting retry) rolls back every row.
    const posted = await recordOpeningStock(ctx, { outletId: data.outletId, note: data.note ?? "Opening stock (setup import)", lines }, tx);

    let total = D(0);
    const out = posted.lines.map((p, i) => {
      total = total.plus(D(p.qty).times(p.rate));
      return { ingredientName: items[i].ingredientName, ...p };
    });
    return {
      importedCount: out.filter((l) => !l.replayed).length,
      replayedCount: out.filter((l) => l.replayed).length,
      totalValue: money(total).toFixed(2),
      lines: out,
    };
  });
}
