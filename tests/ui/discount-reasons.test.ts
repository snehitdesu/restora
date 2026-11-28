import { describe, expect, it } from "vitest";
import { DISCOUNT_REASONS, DISCOUNT_REASON_CODES, discountKind, discountReasonLabel, discountReasonProblem, percentToAmount } from "@/domain/discountReasons";

describe("discount reasons", () => {
  it("has a reason list with staff meals and complimentary as their own kinds", () => {
    expect(DISCOUNT_REASON_CODES).toContain("STAFF_MEAL");
    expect(discountKind("STAFF_MEAL")).toBe("STAFF_MEAL");
    expect(discountKind("COMPLIMENTARY")).toBe("COMPLIMENTARY");
    expect(discountKind("CUSTOMER_COMPLAINT")).toBe("DISCOUNT");
    expect(discountKind(null)).toBe("DISCOUNT");
    expect(new Set(DISCOUNT_REASONS.map((r) => r.code)).size).toBe(DISCOUNT_REASONS.length);
  });

  it("labels a missing reason honestly", () => {
    expect(discountReasonLabel("STAFF_MEAL")).toBe("Staff meal");
    expect(discountReasonLabel("")).toBe("No reason recorded");
  });

  it("needs a reason for any discount, and words for 'other'; taking one off needs nothing", () => {
    expect(discountReasonProblem("", "", 50)).toBe("Say why the discount is given");
    expect(discountReasonProblem(undefined, undefined, 0.01)).toBe("Say why the discount is given");
    expect(discountReasonProblem("OTHER", "  ", 50)).toMatch(/Write the reason/);
    expect(discountReasonProblem("OTHER", "ok", 50)).toMatch(/Write the reason/);
    expect(discountReasonProblem("OTHER", "Birthday", 50)).toBeNull();
    expect(discountReasonProblem("PROMOTION", "", 50)).toBeNull();
    expect(discountReasonProblem("", "", 0)).toBeNull();
  });

  it("turns a percentage of the bill into rupees, to the paisa", () => {
    expect(percentToAmount(1000, 5)).toBe(50);
    expect(percentToAmount(999.99, 10)).toBe(100);
    expect(percentToAmount(333.33, 7.5)).toBe(25);
    expect(percentToAmount(1000, 150)).toBe(1000); // never more than the bill
    expect(percentToAmount(0, 10)).toBe(0);
    expect(percentToAmount(500, 0)).toBe(0);
    expect(percentToAmount(500, -5)).toBe(0);
  });
});
