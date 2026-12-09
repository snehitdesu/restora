/** POS tile colour (Owner spec): green veg, red non-veg, blue beverage. */
import { describe, expect, it } from "vitest";
import { itemKind } from "@/features/pos/itemKind";

const item = (over: { isVeg?: boolean; station?: string; category?: string | null }) => ({
  isVeg: over.isVeg ?? true,
  station: over.station ?? "KITCHEN",
  category: over.category === null ? null : { id: "c", name: over.category ?? "Starters", sortOrder: 0 },
});

describe("itemKind", () => {
  it("veg and non-veg come from the item's own veg flag", () => {
    expect(itemKind(item({ isVeg: true }))).toBe("veg");
    expect(itemKind(item({ isVeg: false }))).toBe("nonveg");
  });

  it("the category wins over the station: a dessert prepared at the bar is food, not a drink", () => {
    expect(itemKind(item({ station: "BAR", category: "Desserts" }))).toBe("veg");
    expect(itemKind(item({ station: "BAR", category: "Specials", isVeg: false }))).toBe("nonveg");
  });

  it("an item with no category falls back to its station: BAR means a drink", () => {
    expect(itemKind(item({ station: "BAR", category: null }))).toBe("beverage");
  });

  it("the Coders' Cafe drink categories are beverages even on the KITCHEN station", () => {
    for (const c of ["Beverages - Cold", "Beverages - Hot", "Mocktails"]) expect(itemKind(item({ category: c })), c).toBe("beverage");
  });

  it("common drink category names are beverages, case-insensitively", () => {
    for (const c of ["Hot Drinks", "COFFEE", "Chai", "Milkshakes", "Fresh Juices", "Smoothies", "Lassi"]) expect(itemKind(item({ category: c })), c).toBe("beverage");
  });

  it("food categories that merely contain drink letters are NOT beverages (whole words only)", () => {
    for (const c of ["Teatime Snacks", "Steak", "Pizza", "Wings", "Chicken Delites", "Loaded Cheesy Fries"]) expect(itemKind(item({ category: c, isVeg: false })), c).toBe("nonveg");
  });

  it("an item without a category falls back to veg / non-veg", () => {
    expect(itemKind(item({ category: null, isVeg: false }))).toBe("nonveg");
  });
});
