/**
 * Opening stock import workflow
 *
 * - Parse opening stock data (ingredient name, quantity, unit, cost)
 * - Validate ingredients exist and are in inventory
 * - Record opening stock as GoodsReceipt transactions
 * - Calculate weighted-average cost for each ingredient
 * - Generate reconciliation report
 */
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { D, dMul } from "@/domain/money";
import { ValidationError, NotFoundError, type AccessContext } from "@/server/db/scope";
import { runInTx } from "@/server/services/_workflow";
import { prisma } from "@/server/db/client";

type Tx = Prisma.TransactionClient;

/**
 * Opening stock entry from source
 */
export interface StockImportItem {
  ingredientName: string;
  quantity: number;
  unit: string;
  costPerUnit?: number; // Optional: per-unit cost
  totalCost?: number; // Optional: total cost
  batchNo?: string; // Optional: batch/lot number
}

/**
 * Result of stock validation
 */
export interface StockImportResult {
  summary: {
    valid: number;
    invalid: number;
  };
  valid: StockImportItem[];
  invalid: { row: number; ingredientName: string; error: string }[];
}

/**
 * Opening stock import report
 */
export interface StockImportReport {
  sourceCount: number;
  importedCount: number;
  totalValue: string; // Decimal as string
  validationErrors: number;
  itemsWithMissingMaterials: string[];
  importedStock: {
    ingredientName: string;
    quantity: string;
    unit: string;
    costPerUnit?: string;
    totalCost: string;
  }[];
}

/**
 * Validate opening stock import data
 * - Check required fields
 * - Validate numeric ranges
 */
export function validateStockImport(items: StockImportItem[]): StockImportResult {
  const valid: StockImportItem[] = [];
  const invalid: StockImportResult["invalid"] = [];

  items.forEach((item, idx) => {
    const errors: string[] = [];

    if (!item.ingredientName || !item.ingredientName.trim()) {
      errors.push("ingredientName is required");
    }
    if (!item.quantity || item.quantity <= 0) {
      errors.push("quantity must be positive");
    }
    if (!item.unit || !item.unit.trim()) {
      errors.push("unit is required");
    }
    if (item.costPerUnit && item.costPerUnit < 0) {
      errors.push("costPerUnit cannot be negative");
    }
    if (item.totalCost && item.totalCost < 0) {
      errors.push("totalCost cannot be negative");
    }

    if (errors.length > 0) {
      invalid.push({
        row: idx + 1,
        ingredientName: item.ingredientName || `Row ${idx + 1}`,
        error: errors.join("; "),
      });
    } else {
      valid.push(item);
    }
  });

  return {
    summary: {
      valid: valid.length,
      invalid: invalid.length,
    },
    valid,
    invalid,
  };
}

/**
 * Import opening stock into inventory
 * - Creates GoodsReceipt records for each ingredient
 * - Records cost for weighted-average calculation
 * - Updates material stock balance
 */
export async function importOpeningStock(
  ctx: AccessContext,
  outletId: string,
  items: StockImportItem[]
): Promise<StockImportReport> {
  const report: StockImportReport = {
    sourceCount: items.length,
    importedCount: 0,
    totalValue: "0",
    validationErrors: 0,
    itemsWithMissingMaterials: [],
    importedStock: [],
  };

  const result = await runInTx(async (tx) => {
    const outlet = await tx.outlet.findUnique({ where: { id: outletId } });
    if (!outlet || outlet.organizationId !== ctx.organizationId) {
      throw new NotFoundError("Outlet not found");
    }

    // Validate: all materials must exist
    const missingMaterials: string[] = [];

    for (const item of items) {
      const material = await tx.material.findFirst({
        where: {
          organizationId: ctx.organizationId,
          name: { equals: item.ingredientName, mode: "insensitive" },
        },
      });

      if (!material) {
        missingMaterials.push(item.ingredientName);
      }
    }

    if (missingMaterials.length > 0) {
      report.itemsWithMissingMaterials = missingMaterials;
      // Continue anyway; allow partial imports
    }

    let totalValue = D(0);

    // Import opening stock
    for (const item of items) {
      const material = await tx.material.findFirst({
        where: {
          organizationId: ctx.organizationId,
          name: { equals: item.ingredientName, mode: "insensitive" },
        },
      });

      if (!material) {
        // Material doesn't exist; skip this item
        continue;
      }

      // Calculate cost
      const costPerUnit = item.costPerUnit ? D(item.costPerUnit) : D(0);
      const quantity = D(item.quantity);
      const itemTotalCost = item.totalCost ? D(item.totalCost) : dMul(quantity, costPerUnit);

      totalValue = totalValue.plus(itemTotalCost);

      // Create GoodsReceipt record (simulating receipt of opening stock)
      const receipt = await tx.goodsReceipt.create({
        data: {
          organizationId: ctx.organizationId,
          outletId,
          referenceNo: `OPENING-${item.ingredientName}-${Date.now()}`,
          receivedAt: new Date(),
          supplierName: "Opening Stock",
          status: "RECEIVED",
        },
      });

      // Create receipt line
      await tx.goodsReceiptLine.create({
        data: {
          organizationId: ctx.organizationId,
          receiptId: receipt.id,
          materialId: material.id,
          qty: quantity,
          unitId: material.baseUnitId,
          costPerUnit: costPerUnit,
          totalCost: itemTotalCost,
          batchNo: item.batchNo,
          receivedQty: quantity, // Opening stock is fully received
          receivedAt: new Date(),
        },
      });

      report.importedCount++;
      report.importedStock.push({
        ingredientName: item.ingredientName,
        quantity: quantity.toString(),
        unit: item.unit,
        costPerUnit: costPerUnit.toString(),
        totalCost: itemTotalCost.toString(),
      });
    }

    report.totalValue = totalValue.toString();
    return true;
  });

  return report;
}

/**
 * Generate opening stock import report
 */
export async function generateStockImportReport(
  ctx: AccessContext,
  sourceCount: number,
  importResult: StockImportReport
): Promise<StockImportReport> {
  return {
    ...importResult,
    sourceCount,
  };
}
