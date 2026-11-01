/**
 * Opening stock import workflow tests
 */
import { describe, it, expect } from "vitest";
import { validateStockImport, type StockImportItem } from "@/server/services/stockImport";

describe("Opening Stock Import & Validation", () => {
  it("should validate valid stock items", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Paneer",
        quantity: 50,
        unit: "kg",
        costPerUnit: 300,
      },
      {
        ingredientName: "Cream",
        quantity: 20,
        unit: "liters",
        costPerUnit: 150,
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(2);
    expect(result.summary.invalid).toBe(0);
    expect(result.valid).toHaveLength(2);
  });

  it("should reject stock items with missing ingredientName", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "",
        quantity: 100,
        unit: "kg",
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.invalid).toBe(1);
    expect(result.invalid[0].error).toContain("ingredientName");
  });

  it("should reject stock items with invalid quantity", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Flour",
        quantity: -50,
        unit: "kg",
      },
      {
        ingredientName: "Sugar",
        quantity: 0,
        unit: "kg",
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.invalid).toBe(2);
    expect(result.invalid[0].error).toContain("positive");
    expect(result.invalid[1].error).toContain("positive");
  });

  it("should reject stock items with missing unit", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Rice",
        quantity: 100,
        unit: "",
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.invalid).toBe(1);
    expect(result.invalid[0].error).toContain("unit");
  });

  it("should reject negative costs", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Ingredient",
        quantity: 100,
        unit: "g",
        costPerUnit: -50,
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.invalid).toBe(1);
    expect(result.invalid[0].error).toContain("negative");
  });

  it("should handle batch numbers", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Milk",
        quantity: 100,
        unit: "liters",
        costPerUnit: 80,
        batchNo: "BATCH-2025-001",
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(1);
    expect(result.valid[0].batchNo).toBe("BATCH-2025-001");
  });

  it("should handle total cost", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Chicken",
        quantity: 50,
        unit: "kg",
        costPerUnit: 200,
        totalCost: 10000,
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(1);
    expect(result.valid[0].totalCost).toBe(10000);
  });

  it("should validate multiple items and track summary", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Rice",
        quantity: 100,
        unit: "kg",
        costPerUnit: 50,
      },
      {
        ingredientName: "Flour",
        quantity: 50,
        unit: "kg",
        costPerUnit: 30,
      },
      {
        ingredientName: "Sugar",
        quantity: 25,
        unit: "kg",
        costPerUnit: 60,
      },
      {
        ingredientName: "Invalid Item",
        quantity: -10,
        unit: "kg",
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(3);
    expect(result.summary.invalid).toBe(1);
  });

  it("should handle empty stock list", () => {
    const items: StockImportItem[] = [];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(0);
    expect(result.summary.invalid).toBe(0);
    expect(result.valid).toHaveLength(0);
    expect(result.invalid).toHaveLength(0);
  });
});
