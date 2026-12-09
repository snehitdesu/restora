/** Pure rules of the one-time restaurant copy (scripts/ops/copy-restaurant-lib.ts). */
import { describe, it, expect } from "vitest";
import {
  EXCLUDED_TABLES, canonicalDecimal, decimalPlaces, normalizeForChecksum, roundToScale, orderSelfReferencing, planInsertOrder, redactUrl, tableChecksum, toPgParam, topoOrder, TRANSIENT_TARGET_TABLES,
} from "../../scripts/ops/copy-restaurant-lib";

describe("value conversion SQLite -> PostgreSQL", () => {
  it("dates stored as milliseconds become ISO UTC", () => {
    expect(toPgParam(1795338665730, "timestamp")).toBe("2026-11-22T09:11:05.730Z");
    expect(toPgParam(1795338665730n, "timestamp")).toBe("2026-11-22T09:11:05.730Z");
    expect(toPgParam("1795338665730", "timestamp")).toBe("2026-11-22T09:11:05.730Z");
    expect(toPgParam("2026-11-22T09:11:05.730Z", "timestamp")).toBe("2026-11-22T09:11:05.730Z");
    expect(() => toPgParam("yesterday", "timestamp")).toThrow(/Not a date/);
  });

  it("booleans stored as 0 / 1", () => {
    expect(toPgParam(1, "bool")).toBe("true");
    expect(toPgParam(0, "bool")).toBe("false");
    expect(() => toPgParam(2, "bool")).toThrow(/Not a boolean/);
  });

  it("money and quantities keep their value exactly (no float noise)", () => {
    expect(toPgParam(1197, "numeric")).toBe("1197");
    expect(toPgParam(0.36, "numeric")).toBe("0.36");
    expect(toPgParam("12.30", "numeric")).toBe("12.3");
    expect(canonicalDecimal("-0.0")).toBe("0");
    expect(canonicalDecimal("5.000")).toBe("5");
    expect(canonicalDecimal("1e-7")).toBe("0.0000001");
    expect(() => canonicalDecimal("12,30")).toThrow();
  });

  it("money with more decimals than the target allows is detected and can be rounded exactly as PostgreSQL rounds", () => {
    expect(decimalPlaces("5743.125")).toBe(3);
    expect(decimalPlaces("5743.10")).toBe(1);
    expect(roundToScale("5743.125", 2)).toBe("5743.13");
    expect(roundToScale("5743.124", 2)).toBe("5743.12");
    expect(roundToScale("-0.005", 2)).toBe("-0.01");
    expect(roundToScale("0.004", 2)).toBe("0");
    expect(roundToScale("999999999999.995", 2)).toBe("1000000000000");
    expect(roundToScale("12.3", 2)).toBe("12.3");
    expect(roundToScale("1.23456", 4)).toBe("1.2346");
  });

  it("integers stay integers; nulls stay null; text is unchanged", () => {
    expect(toPgParam(42, "int4")).toBe("42");
    expect(() => toPgParam(4.2, "int4")).toThrow(/Not an integer/);
    expect(toPgParam(null, "text")).toBeNull();
    expect(toPgParam("Café ₹", "text")).toBe("Café ₹");
  });
});

describe("checksums compare the backup with what PostgreSQL returns", () => {
  it("Prisma's PostgreSQL values normalize to the same form as the converted backup values", () => {
    const decimal = { toFixed: () => "", toString: () => "12.30" };
    expect(normalizeForChecksum(new Date("2026-11-22T09:11:05.730Z"), "timestamp")).toBe(normalizeForChecksum(toPgParam(1795338665730, "timestamp"), "timestamp"));
    expect(normalizeForChecksum(decimal, "numeric")).toBe(normalizeForChecksum(toPgParam(12.3, "numeric"), "numeric"));
    expect(normalizeForChecksum(true, "bool")).toBe(normalizeForChecksum(toPgParam(1, "bool"), "bool"));
    expect(normalizeForChecksum(7n, "int8")).toBe(normalizeForChecksum(toPgParam(7, "int8"), "int8"));
  });

  it("is independent of row order, and changes when any value changes", () => {
    const a = tableChecksum(["id", "n"], [["1", "x"], ["2", "y"]]);
    expect(tableChecksum(["id", "n"], [["2", "y"], ["1", "x"]])).toBe(a);
    expect(tableChecksum(["id", "n"], [["1", "x"], ["2", "z"]])).not.toBe(a);
    expect(tableChecksum(["id", "n"], [["1", "x"]])).not.toBe(a);
  });
});

describe("insert order", () => {
  it("referenced tables come first; self-references are not a cycle", () => {
    const order = topoOrder(["Order", "Outlet", "Organization", "MenuCategory"], [
      { table: "Outlet", refTable: "Organization", columns: ["organizationId"] },
      { table: "Order", refTable: "Outlet", columns: ["outletId"] },
      { table: "MenuCategory", refTable: "MenuCategory", columns: ["parentId"] },
    ]);
    expect(order.indexOf("Organization")).toBeLessThan(order.indexOf("Outlet"));
    expect(order.indexOf("Outlet")).toBeLessThan(order.indexOf("Order"));
  });

  it("a cycle between tables is reported, not guessed", () => {
    expect(() => topoOrder(["A", "B"], [{ table: "A", refTable: "B", columns: ["b"] }, { table: "B", refTable: "A", columns: ["a"] }])).toThrow(/cycle/);
  });

  it("a cycle through an optional reference is broken by setting that reference afterwards (receipt templates)", () => {
    const toVersion = { table: "ReceiptTemplate", refTable: "ReceiptTemplateVersion", columns: ["activeVersionId"] };
    const toTemplate = { table: "ReceiptTemplateVersion", refTable: "ReceiptTemplate", columns: ["templateId"] };
    const optional = (fk: { columns: string[] }) => fk.columns.includes("activeVersionId");
    const plan = planInsertOrder(["Organization", "ReceiptTemplate", "ReceiptTemplateVersion"], [toVersion, toTemplate], optional);
    expect(plan.deferred).toEqual([toVersion]);
    expect(plan.order.indexOf("ReceiptTemplate")).toBeLessThan(plan.order.indexOf("ReceiptTemplateVersion"));
  });

  it("a cycle made only of required references still stops the copy", () => {
    expect(() => planInsertOrder(["A", "B"], [{ table: "A", refTable: "B", columns: ["b"] }, { table: "B", refTable: "A", columns: ["a"] }], () => false)).toThrow(/cycle/);
  });

  it("rows of a self-referencing table are ordered parents first", () => {
    const rows = [{ id: "c", parent: "b" }, { id: "a", parent: null }, { id: "b", parent: "a" }];
    expect(orderSelfReferencing(rows, (r) => r.id, (r) => [r.parent]).map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(() => orderSelfReferencing([{ id: "x", parent: "y" }, { id: "y", parent: "x" }], (r) => r.id, (r) => [r.parent])).toThrow(/cycle/);
  });
});

describe("safety", () => {
  it("device-bound and temporary tables are never copied", () => {
    for (const t of ["Session", "PasswordToken", "Terminal", "DevicePairing", "RateLimitWindow", "PrintStation"]) expect(EXCLUDED_TABLES[t]).toBeTruthy();
  });

  it("addresses are shown without credentials", () => {
    expect(redactUrl("postgresql://owner:Secr3t!@db.example.com:5432/restora?sslmode=require")).toBe("db.example.com:5432/restora");
    expect(redactUrl("postgresql://owner:Secr3t!@db.example.com:5432/restora")).not.toContain("Secr3t");
  });
});

describe("target emptiness", () => {
  it("only the sign-in rate-limit counters may already hold rows, and they are never copied", () => {
    expect([...TRANSIENT_TARGET_TABLES]).toEqual(["RateLimitWindow"]);
    for (const t of TRANSIENT_TARGET_TABLES) expect(EXCLUDED_TABLES[t]).toBeTruthy();
  });
});
