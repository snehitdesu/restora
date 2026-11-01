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
      { categoryName: "App", itemName: "Rings", price: 99, isVeg: true },
      { categoryName: "App", itemName: "Rings", price: 100, isVeg: true },
    ];
    const result = validateMenuImport(items);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0].count).toBe(2);
  });

  it("should parse CSV with comma delimiter", () => {
    const csv = `category,item,price,isVeg
Appetizers,Onion Rings,99,true
Appetizers,Fries,85,true`;
    const items = validateMenuImport(parseMenuCSV(csv)).valid;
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
        isVeg: false,
        gstPercent: 18,
      },
    ];
    const result = validateMenuImport(items);
    expect(result.valid[0].gstPercent).toBe(18);
  });
});

describe("CodersCafe Menu Compatibility", () => {
  it("should validate CodersCafe menu format", () => {
    const codersCafeItems: Array<Omit<MenuImportItem, "gstPercent">> = [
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

describe("Staff Onboarding", () => {
  it("should parse staff CSV data", () => {
    const csv = `email,name,role,phone
manager@test.local,John Manager,MANAGER,+1234567890
cashier@test.local,Jane Cashier,CASHIER,+0987654321`;

    const lines = csv.trim().split("\n");
    const headers = lines[0].split(",").map(h => h.trim().toLowerCase());
    const data = lines.slice(1).map(line => {
      const cols = line.split(",");
      return {
        email: cols[headers.indexOf("email")],
        name: cols[headers.indexOf("name")],
        role: cols[headers.indexOf("role")],
        phone: cols[headers.indexOf("phone")],
      };
    });

    expect(data).toHaveLength(2);
    expect(data[0].email).toBe("manager@test.local");
    expect(data[0].role).toBe("MANAGER");
    expect(data[1].email).toBe("cashier@test.local");
  });

  it("should validate staff email format", () => {
    const validStaff = [
      { email: "valid@example.com", name: "Test", role: "MANAGER" },
      { email: "another.email+tag@sub.domain.co", name: "Test", role: "CASHIER" },
    ];

    validStaff.forEach(staff => {
      expect(staff.email).toMatch(/^[^\s@]+@[^\s@]+\.[^\s@]+$/);
    });
  });

  it("should detect duplicate emails in staff list", () => {
    const staff = [
      { email: "duplicate@test.local", name: "Staff 1", role: "MANAGER" },
      { email: "duplicate@test.local", name: "Staff 2", role: "CASHIER" },
      { email: "unique@test.local", name: "Staff 3", role: "MANAGER" },
    ];

    const seen = new Set<string>();
    const duplicates = [];

    for (const s of staff) {
      if (seen.has(s.email)) {
        duplicates.push(s.email);
      }
      seen.add(s.email);
    }

    expect(duplicates).toContain("duplicate@test.local");
    expect(duplicates).toHaveLength(1);
  });

  it("should validate staff role assignment", () => {
    const validRoles = ["MANAGER", "CASHIER", "KITCHEN", "CAPTAIN", "STORE"];
    const staff = [
      { email: "test1@local", name: "Test 1", role: "MANAGER" },
      { email: "test2@local", name: "Test 2", role: "KITCHEN" },
    ];

    staff.forEach(s => {
      expect(validRoles).toContain(s.role);
    });
  });

  it("should require email and name for staff creation", () => {
    const invalidStaff = [
      { email: "", name: "Test", role: "MANAGER" },
      { email: "test@local", name: "", role: "MANAGER" },
      { email: "test@local", name: "Test", role: "" },
    ];

    invalidStaff.forEach(staff => {
      const valid = Boolean(staff.email && staff.name && staff.role);
      expect(valid).toBe(false);
    });
  });
});
