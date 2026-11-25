/**
 * Operator customer import (services/customerImport.ts): reading the spreadsheet, the stored number, and what is
 * planned. Pure: no database. Rules: no consent is given by import; existing numbers and repeats are skipped; a bad row
 * is reported by line.
 */
import { describe, it, expect } from "vitest";
import { planCustomerImport, readCustomerRows, storedPhone } from "@/server/services/customerImport";

describe("reading the file", () => {
  it("finds the Name and Phone Number columns in any spelling and order; skips blank lines; names lines with problems", () => {
    const csv = "Mobile,Full Name\n9876543210,Asha Rao\n\n,\n 9123456789 ,  Ravi   Kumar \n9000000001,\n";
    const r = readCustomerRows(csv);
    expect(r.rows).toEqual([
      { line: 2, name: "Asha Rao", phone: "9876543210" },
      { line: 5, name: "Ravi Kumar", phone: "9123456789" },
    ]);
    expect(r.problems).toEqual([{ line: 6, reason: "no name" }]);
  });

  it("refuses a file without the two columns, and an empty file", () => {
    expect(() => readCustomerRows("Email\na@b.c\n")).toThrow(/Name" and "Phone Number/);
    expect(() => readCustomerRows("")).toThrow();
  });

  it("a name longer than the counter allows is reported", () => {
    const r = readCustomerRows(`Name,Phone\n${"x".repeat(81)},9876543210\n`);
    expect(r.problems[0]).toMatchObject({ line: 2 });
  });
});

describe("the stored number", () => {
  it("Indian mobiles are stored as the counter stores them (10 digits); others in international form", () => {
    expect(storedPhone("9876543210")).toBe("9876543210");
    expect(storedPhone("+91 98765 43210")).toBe("9876543210");
    expect(storedPhone("919876543210")).toBe("9876543210");
    expect(storedPhone("+14155550123")).toBe("+14155550123");
    expect(storedPhone("12345")).toBeNull();
    expect(storedPhone("1234567890")).toBeNull(); // not a mobile range
  });
});

describe("the plan", () => {
  const rows = [
    { line: 2, name: "Asha", phone: "9876543210" },
    { line: 3, name: "Ravi", phone: "+91 91234 56789" },
    { line: 4, name: "Asha again", phone: "9876543210" },
    { line: 5, name: "Known", phone: "9000011111" },
    { line: 6, name: "Bad", phone: "555" },
  ];

  it("creates new numbers once, skips numbers already in the workspace and repeats, and reports bad numbers by line", () => {
    const plan = planCustomerImport(rows, new Set(["9000011111"]));
    expect(plan.toCreate.map((r) => [r.line, r.stored])).toEqual([[2, "9876543210"], [3, "9123456789"]]);
    expect(plan.skippedExisting).toBe(1);
    expect(plan.skippedRepeated).toBe(1);
    expect(plan.problems).toEqual([{ line: 6, reason: "phone is not a valid mobile number" }]);
  });

  it("the spreadsheet the café sent: every row is a valid mobile; a repeated number is imported once", () => {
    const csv = Array.from({ length: 921 }, (_, i) => `Guest ${i},${9000000000 + (i % 900)}`).join("\n");
    const r = readCustomerRows(`Name,Phone Number\n${csv}`);
    const plan = planCustomerImport(r.rows, new Set());
    expect(r.rows).toHaveLength(921);
    expect(plan.toCreate.length + plan.skippedRepeated).toBe(921);
    expect(plan.problems).toEqual([]);
  });
});
