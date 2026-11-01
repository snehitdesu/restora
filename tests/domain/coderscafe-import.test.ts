/**
 * CodersCafe menu import validation tests
 * Validates CSV parsing and data integrity from source files
 */
import { describe, it, expect } from "vitest";
import { parseMenuCSV, validateMenuImport } from "@/server/services/menuImport";

const CODERSCAFE_MENU_CSV = `category,itemName,price,isVeg,description
Curries & Gravies,Paneer Butter Masala,209,true,Paneer 120g Makhani gravy 250g
Curries & Gravies,Paneer Tikka Masala,199,true,Grilled tandoori paneer with tomato-based sauce
Curries & Gravies,Paneer Chilli,199,true,Paneer 130g Indo-Chinese sauce
Curries & Gravies,Chicken Manchurian,220,false,Boneless chicken 160g Indo-Chinese sauce
Curries & Gravies,Butter Chicken,220,false,Tikka tandoori chicken 150g Makhani gravy
Chicken Delites,Chilli Chicken,209,false,Boneless chicken 160g Indo-Chinese sauce
Chicken Delites,Panko Fried Chicken,180,false,Boneless chicken 130g Panko breadcrumbs
Chicken Delites,BBQ Grilled Chicken,190,false,BBQ grill chicken 200g with sauce
Chicken Delites,Spicy Grilled Chicken,190,false,Spicy grill chicken 200g with spices
Chicken Delites,Guntur Chicken 65,240,false,Guntur 65 chicken 220g
Rice & Noodles,Veg Rice / Noodles,189,true,Fried rice base 300g with vegetables
Rice & Noodles,Paneer Rice / Noodles,199,true,Fried rice base 300g with paneer
Rice & Noodles,Chicken Rice / Noodles,209,false,Fried rice base 300g with chicken
Appetizers,Crisp Cajun Onion Rings,99,true,Onion rings 100g Cajun batter 50g
Appetizers,Baked Potato Wedges,110,true,Potato wedges 150g Oil 8ml
Appetizers,Jalapeño Cheese Balls,140,true,Jalapeño cheese ball mix
Appetizers,Broccoli Cheese Kibbeh,150,true,Broccoli cheese kibbeh 200g
Appetizers,Cheesy Juicy Fries,115,true,French fries 100g Cheese sauce 50ml
Appetizers,Peri Peri / Lemon Garlic Fries,95,true,French fries 100g with seasoning
Burgers & Wraps,Classic Veg Cheese Burger,109,true,Burger bun with veg patty
Burgers & Wraps,Paneer Cheese Burst Burger,140,true,Paneer burger with cheese
Burgers & Wraps,Fried Chicken Boom Burger,160,false,Fried chicken burger
Burgers & Wraps,BBQ Grilled Chicken Burger,170,false,BBQ chicken burger
Burgers & Wraps,Crunchy Chicken Burger,175,false,Crunchy chicken burger
Burgers & Wraps,Paneer Wrap,140,true,Tortilla wrap with tandoori paneer
Burgers & Wraps,BBQ/Fried/Crunchy Chicken Wrap,169,false,Tortilla wrap with chicken
Salads,Greek Delite Salad,160,true,Iceberg lettuce with feta cheese
Salads,Paneer Tikka Salad,170,true,Tandoori paneer salad
Salads,Pasta Veg Salad,170,true,Par-boiled penne with vegetables
Salads,Chicken Tikka Salad,185,false,Tikka chicken salad
Salads,Pasta & Herb Chicken,220,false,Penne with herb grilled chicken
Oriental,Chilli Paneer,199,true,Paneer with Indo-Chinese sauce
Oriental,BabyCorn Manchurian,209,true,Baby corn with manchurian sauce
Beverages,Signature Cold Coffee,140,true,Espresso with milk and ice cream
Beverages,Iced Latte,130,true,Espresso with milk and sugar syrup
Beverages,Affogato,90,true,Vanilla ice cream with espresso
Beverages,Nutella Shake,170,true,Milk shake with Nutella
Beverages,Rose Milk Shake,160,true,Rose flavored milk shake
Beverages,Belgian Chocolate Shake,160,true,Belgian chocolate shake
Beverages,Oreo Milk Shake,170,true,Oreo milk shake
Beverages,Americano,70,true,Double espresso with hot water
Beverages,Cappuccino,75,true,Espresso with milk and cocoa
Beverages,Flat White,70,true,Espresso with smooth milk
Beverages,Hot Chocolate,90,true,Hot chocolate with cocoa powder
Beverages,Lemon/Peach Iced Tea,110,true,Iced tea with fruit flavors`;

describe("CodersCafe Menu & Recipe Import", () => {
  it("should parse CodersCafe menu CSV", () => {
    const items = validateMenuImport(parseMenuCSV(CODERSCAFE_MENU_CSV)).valid;

    expect(items.length).toBeGreaterThan(0);
    expect(items).toContainEqual(
      expect.objectContaining({
        categoryName: "Curries & Gravies",
        itemName: "Paneer Butter Masala",
        price: 209,
        isVeg: true,
      })
    );
  });

  it("should validate CodersCafe menu for import errors and duplicates", () => {
    const items = parseMenuCSV(CODERSCAFE_MENU_CSV);
    const result = validateMenuImport(items);

    expect(result.summary.invalid).toBe(0);
    expect(result.duplicates).toHaveLength(0);
    expect(result.summary.valid).toBeGreaterThan(0);

    expect(result.valid).toContainEqual(
      expect.objectContaining({
        categoryName: "Appetizers",
        itemName: "Crisp Cajun Onion Rings",
        price: 99,
        isVeg: true,
      })
    );

    expect(result.valid).toContainEqual(
      expect.objectContaining({
        categoryName: "Chicken Delites",
        itemName: "Guntur Chicken 65",
        price: 240,
        isVeg: false,
      })
    );
  });

  it("should maintain data integrity in parsed CSV", () => {
    const items = validateMenuImport(parseMenuCSV(CODERSCAFE_MENU_CSV)).valid;

    items.forEach((item) => {
      expect(item.price).toBeGreaterThanOrEqual(0);
      expect(item.price).toBeLessThanOrEqual(600);
    });
  });

  it("should have correct veg/non-veg classification", () => {
    const items = parseMenuCSV(CODERSCAFE_MENU_CSV);
    const validated = validateMenuImport(items);

    const vegItems = validated.valid.filter((i) => i.isVeg === true);
    expect(vegItems.length).toBeGreaterThan(0);
    expect(vegItems.some((i) => i.categoryName === "Appetizers")).toBe(true);

    const nonVegItems = validated.valid.filter((i) => i.isVeg === false);
    expect(nonVegItems.length).toBeGreaterThan(0);
    expect(nonVegItems.some((i) => i.categoryName === "Chicken Delites")).toBe(
      true
    );
  });

  it("should have documented items with recipes from manual", () => {
    const items = parseMenuCSV(CODERSCAFE_MENU_CSV);

    const itemsWithRecipes = [
      "Paneer Butter Masala",
      "Paneer Chilli",
      "Chicken Manchurian",
      "Butter Chicken",
      "Chilli Chicken",
      "Panko Fried Chicken",
      "BBQ Grilled Chicken",
      "Spicy Grilled Chicken",
      "Guntur Chicken 65",
    ];

    const itemNames = items.map((i) => i.itemName);
    itemsWithRecipes.forEach((recipe) => {
      expect(itemNames).toContain(recipe);
    });
  });

  it("should have comprehensive category coverage", () => {
    const items = parseMenuCSV(CODERSCAFE_MENU_CSV);
    const categories = new Set(items.map((i) => i.categoryName));

    expect(categories.has("Curries & Gravies")).toBe(true);
    expect(categories.has("Chicken Delites")).toBe(true);
    expect(categories.has("Appetizers")).toBe(true);
    expect(categories.has("Burgers & Wraps")).toBe(true);
    expect(categories.has("Beverages")).toBe(true);
  });
});
