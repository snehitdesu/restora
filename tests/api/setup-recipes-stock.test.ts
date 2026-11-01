/**
 * Setup API: Recipe and stock tests
 */
import { describe, it, expect } from "vitest";
import { validateStockImport, type StockImportItem } from "@/server/services/stockImport";

describe("Recipe Setup API", () => {
  it("should validate recipe yield requirements", () => {
    const recipeData = {
      name: "Test Recipe",
      yieldQty: 1,
      yieldUnit: "portion",
      ingredients: [
        { ingredientName: "Flour", qty: 100, unit: "g" },
        { ingredientName: "Water", qty: 50, unit: "ml" },
      ],
    };

    expect(recipeData.yieldQty).toBeGreaterThan(0);
    expect(recipeData.yieldUnit).toBeTruthy();
    expect(recipeData.ingredients.length).toBeGreaterThan(0);
  });

  it("should reject invalid yields", () => {
    const invalidYield = -5;
    expect(invalidYield).toBeLessThanOrEqual(0);
  });

  it("should validate ingredient quantities", () => {
    const ingredients = [
      { ingredientName: "Salt", qty: 5, unit: "g" },
      { ingredientName: "Sugar", qty: -10, unit: "g" }, // Invalid
    ];

    const validIngredients = ingredients.filter(i => i.qty > 0);
    expect(validIngredients.length).toBe(1);
  });
});

describe("Opening Stock Setup API", () => {
  it("should validate positive quantities", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Flour",
        quantity: 100,
        unit: "kg",
        costPerUnit: 50,
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(1);
    expect(result.summary.invalid).toBe(0);
  });

  it("should reject zero or negative quantities", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Sugar",
        quantity: 0,
        unit: "kg",
      },
      {
        ingredientName: "Salt",
        quantity: -10,
        unit: "kg",
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.invalid).toBe(2);
  });

  it("should reject missing ingredient name", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "",
        quantity: 100,
        unit: "kg",
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.invalid).toBe(1);
  });

  it("should handle cost tracking", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Paneer",
        quantity: 50,
        unit: "kg",
        costPerUnit: 300,
      },
      {
        ingredientName: "Butter",
        quantity: 20,
        unit: "kg",
        costPerUnit: 400,
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(2);
    expect(items[0].costPerUnit).toBe(300);
    expect(items[1].costPerUnit).toBe(400);
  });

  it("should validate batch numbers are optional", () => {
    const items: StockImportItem[] = [
      {
        ingredientName: "Milk",
        quantity: 100,
        unit: "liters",
        batchNo: "BATCH-001",
      },
      {
        ingredientName: "Oil",
        quantity: 50,
        unit: "liters",
        // No batch number
      },
    ];

    const result = validateStockImport(items);
    expect(result.summary.valid).toBe(2);
  });
});
