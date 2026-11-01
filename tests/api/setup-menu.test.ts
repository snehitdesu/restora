/**
 * Setup API: Menu import tests
 */
import { describe, it, expect } from "vitest";
import { parseMenuCSV, validateMenuImport } from "@/server/services/menuImport";

const CODERSCAFE_CSV = `category,itemName,price,isVeg,description
Curries & Gravies,Paneer Butter Masala,209,true,Rich paneer curry
Chicken Delites,Guntur Chicken 65,240,false,Spicy chicken
Appetizers,Crisp Cajun Onion Rings,99,true,Fried onion rings
Beverages,Americano,70,true,Double espresso`;

describe("Menu Setup API", () => {
  it("should parse and validate menu CSV", () => {
    const items = parseMenuCSV(CODERSCAFE_CSV);
    expect(items.length).toBe(4);

    const result = validateMenuImport(items);
    expect(result.summary.valid).toBe(4);
    expect(result.summary.invalid).toBe(0);
    expect(result.duplicates).toHaveLength(0);
  });

  it("should detect invalid prices", () => {
    const invalidCsv = `category,itemName,price,isVeg,description
Test,Item,-50,true,Invalid price`;

    const items = parseMenuCSV(invalidCsv);
    const result = validateMenuImport(items);

    expect(result.summary.invalid).toBe(1);
  });

  it("should detect missing category", () => {
    const invalidCsv = `category,itemName,price,isVeg,description
,Item,100,true,No category`;

    const items = parseMenuCSV(invalidCsv);
    const result = validateMenuImport(items);

    expect(result.summary.invalid).toBe(1);
  });

  it("should handle duplicates", () => {
    const dupCsv = `category,itemName,price,isVeg,description
Category,Item,100,true,First
Category,Item,150,true,Second`;

    const items = parseMenuCSV(dupCsv);
    const result = validateMenuImport(items);

    expect(result.duplicates.length).toBeGreaterThan(0);
  });
});
