/**
 * Tests for restaurant setup state and menu import
 */
import { describe, it, expect } from "vitest";
import {
  validateMenuImport,
  parseMenuCSV,
  type MenuImportItem,
} from "@/server/services/menuImport";

describe("Menu Import & CSV Parsing", () => {
  it("should validate valid menu CSV", () => {
    const items = [
      {
        categoryName: "Appetizers",
        itemName: "Fried Onion Rings",
        price: 99,
        isVeg: true,
      },
    ];
    const result = validateMenuImport(items);
    expect(result.summary.valid).toBe(1);
    expect(result.summary.invalid).toBe(0);
    expect(result.valid).toHaveLength(1);
  });

  it("should reject invalid prices", () => {
    const items = [
      {
        categoryName: "Appetizers",
        itemName: "Onion Rings",
        price: -10,
      },
    ];
    const result = validateMenuImport(items);
    expect(result.summary.invalid).toBe(1);
    expect(result.invalid[0].error).toContain("positive");
  });

  it("should detect duplicate items", () => {
    const items = [
      { categoryName: "App", itemName: "Rings", price: 99 },
      { categoryName: "App", itemName: "Rings", price: 100 },
    ];
    const result = validateMenuImport(items);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0].count).toBe(2);
  });

  it("should parse CSV with comma delimiter", () => {
    const csv = `category,item,price,isVeg
Appetizers,Onion Rings,99,true
Appetizers,Fries,85,true`;
    const items = parseMenuCSV(csv);
    expect(items).toHaveLength(2);
    expect(items[0].itemName).toBe("Onion Rings");
    expect(items[0].price).toBe(99);
  });

  it("should parse CSV with tab delimiter", () => {
    const csv = `category\titem\tprice\tisVeg
Appetizers\tOnion Rings\t99\ttrue`;
    const items = parseMenuCSV(csv);
    expect(items).toHaveLength(1);
    expect(items[0].itemName).toBe("Onion Rings");
  });


  it("should respect GST configuration", () => {
    const items = [
      {
        categoryName: "App",
        itemName: "Rings",
        price: 99,
        gstPercent: 18,
      },
    ];
    const result = validateMenuImport(items);
    expect(result.valid[0].gstPercent).toBe(18);
  });
});

describe("CodersCafe Menu Compatibility", () => {
  it("should validate CodersCafe menu format", () => {
    const codersCafeItems: MenuImportItem[] = [
      {
        categoryName: "Appetizers",
        itemName: "Crisp Cajun Onion Rings",
        price: 99,
        isVeg: true,
      },
      {
        categoryName: "Chicken Delites",
        itemName: "Guntur Chiken 65",
        price: 240,
        isVeg: false,
      },
      {
        categoryName: "Nachos",
        itemName: "Loaded Veg Nachos",
        price: 150,
        isVeg: true,
      },
    ];

    const result = validateMenuImport(codersCafeItems);
    expect(result.summary.valid).toBe(3);
    expect(result.summary.invalid).toBe(0);
    expect(result.duplicates).toHaveLength(0);
  });
});
