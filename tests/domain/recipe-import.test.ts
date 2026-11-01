/**
 * Recipe import workflow tests
 */
import { describe, it, expect } from "vitest";
import { validateRecipeImport, type RecipeImportItem } from "@/server/services/recipeImport";

describe("Recipe Import & Validation", () => {
  it("should validate valid recipe items", () => {
    const items: RecipeImportItem[] = [
      {
        itemName: "Paneer Butter Masala",
        yieldQty: 1,
        yieldUnit: "portion",
        description: "Rich creamy paneer curry",
        ingredients: [
          { ingredientName: "Paneer", qty: 120, unit: "g" },
          { ingredientName: "Cream", qty: 50, unit: "ml" },
          { ingredientName: "Butter", qty: 10, unit: "g" },
        ],
      },
    ];

    const result = validateRecipeImport(items);
    expect(result.summary.valid).toBe(1);
    expect(result.summary.invalid).toBe(0);
    expect(result.valid).toHaveLength(1);
  });

  it("should reject recipes with missing itemName", () => {
    const items: RecipeImportItem[] = [
      {
        itemName: "",
        yieldQty: 1,
        yieldUnit: "portion",
        ingredients: [{ ingredientName: "Paneer", qty: 100, unit: "g" }],
      },
    ];

    const result = validateRecipeImport(items);
    expect(result.summary.invalid).toBe(1);
    expect(result.invalid[0].error).toContain("itemName");
  });

  it("should reject recipes with invalid yieldQty", () => {
    const items: RecipeImportItem[] = [
      {
        itemName: "Test Recipe",
        yieldQty: -5,
        yieldUnit: "portion",
        ingredients: [{ ingredientName: "Ingredient", qty: 10, unit: "g" }],
      },
    ];

    const result = validateRecipeImport(items);
    expect(result.summary.invalid).toBe(1);
    expect(result.invalid[0].error).toContain("positive");
  });

  it("should reject recipes with no ingredients", () => {
    const items: RecipeImportItem[] = [
      {
        itemName: "Empty Recipe",
        yieldQty: 1,
        yieldUnit: "portion",
        ingredients: [],
      },
    ];

    const result = validateRecipeImport(items);
    expect(result.summary.invalid).toBe(1);
    expect(result.invalid[0].error).toContain("ingredient");
  });

  it("should validate ingredient quantities and units", () => {
    const items: RecipeImportItem[] = [
      {
        itemName: "Test",
        yieldQty: 1,
        yieldUnit: "portion",
        ingredients: [
          { ingredientName: "Ingredient A", qty: 0, unit: "g" }, // Invalid: qty <= 0
          { ingredientName: "Ingredient B", qty: 100, unit: "" }, // Invalid: empty unit
        ],
      },
    ];

    const result = validateRecipeImport(items);
    expect(result.summary.invalid).toBe(1);
    expect(result.invalid[0].error).toContain("ingredient");
  });

  it("should detect duplicate recipe names", () => {
    const items: RecipeImportItem[] = [
      {
        itemName: "Butter Chicken",
        yieldQty: 1,
        yieldUnit: "portion",
        ingredients: [
          { ingredientName: "Chicken", qty: 150, unit: "g" },
          { ingredientName: "Butter", qty: 20, unit: "g" },
        ],
      },
      {
        itemName: "Butter Chicken",
        yieldQty: 1,
        yieldUnit: "portion",
        ingredients: [
          { ingredientName: "Chicken", qty: 160, unit: "g" },
          { ingredientName: "Butter", qty: 25, unit: "g" },
        ],
      },
    ];

    const result = validateRecipeImport(items);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0].count).toBe(2);
  });

  it("should handle wastage percentages", () => {
    const items: RecipeImportItem[] = [
      {
        itemName: "Salad",
        yieldQty: 2,
        yieldUnit: "portions",
        ingredients: [
          { ingredientName: "Lettuce", qty: 200, unit: "g", wastagePct: 15 }, // 15% waste
          { ingredientName: "Dressing", qty: 50, unit: "ml" },
        ],
      },
    ];

    const result = validateRecipeImport(items);
    expect(result.summary.valid).toBe(1);
    expect(result.valid[0].ingredients[0].wastagePct).toBe(15);
  });

  it("should handle cost estimates", () => {
    const items: RecipeImportItem[] = [
      {
        itemName: "Expensive Dish",
        yieldQty: 1,
        yieldUnit: "portion",
        foodCost: 150.5,
        ingredients: [{ ingredientName: "Premium Ingredient", qty: 100, unit: "g" }],
      },
    ];

    const result = validateRecipeImport(items);
    expect(result.summary.valid).toBe(1);
    expect(result.valid[0].foodCost).toBe(150.5);
  });

  it("should validate multiple valid recipes and track summary", () => {
    const items: RecipeImportItem[] = [
      {
        itemName: "Paneer Butter Masala",
        yieldQty: 1,
        yieldUnit: "portion",
        ingredients: [
          { ingredientName: "Paneer", qty: 120, unit: "g" },
          { ingredientName: "Cream", qty: 50, unit: "ml" },
        ],
      },
      {
        itemName: "Chilli Chicken",
        yieldQty: 1,
        yieldUnit: "portion",
        ingredients: [
          { ingredientName: "Boneless Chicken", qty: 160, unit: "g" },
          { ingredientName: "Chilli Sauce", qty: 100, unit: "ml" },
        ],
      },
      {
        itemName: "Veg Fried Rice",
        yieldQty: 2,
        yieldUnit: "portions",
        ingredients: [
          { ingredientName: "Cooked Rice", qty: 300, unit: "g" },
          { ingredientName: "Mixed Vegetables", qty: 100, unit: "g" },
        ],
      },
    ];

    const result = validateRecipeImport(items);
    expect(result.summary.valid).toBe(3);
    expect(result.summary.invalid).toBe(0);
    expect(result.summary.duplicates).toBe(0);
  });
});
