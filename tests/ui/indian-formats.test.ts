/** UX fix list 2026-11-25, batch 5: Indian money, price and phone formats. */
import { describe, it, expect } from "vitest";
import { formatKpiMoney, formatMoney, formatPhone, formatPrice } from "@/lib/format";

describe("Indian formats", () => {
  it("big tile figures in lakh and crore; smaller ones exact", () => {
    expect(formatKpiMoney(99_999.5)).toBe(formatMoney(99_999.5));
    expect(formatKpiMoney(1_23_456)).toBe("₹1.23 L");
    expect(formatKpiMoney(12_50_000)).toBe("₹12.5 L");
    expect(formatKpiMoney(2_50_00_000)).toBe("₹2.5 Cr");
    expect(formatKpiMoney(-1_50_000)).toBe("-₹1.5 L");
    expect(formatKpiMoney("abc")).toBe(formatMoney(0));
  });

  it("menu prices without paise unless there are some", () => {
    expect(formatPrice(120)).toBe("₹120");
    expect(formatPrice("1250")).toBe("₹1,250");
    expect(formatPrice(120.5)).toBe("₹120.50");
  });

  it("Indian mobiles as people write them", () => {
    expect(formatPhone("9876543210")).toBe("+91 98765 43210");
    expect(formatPhone("+91 98765-43210")).toBe("+91 98765 43210");
    expect(formatPhone("919876543210")).toBe("+91 98765 43210");
    expect(formatPhone("+14155550123")).toBe("+14155550123");
    expect(formatPhone(null)).toBe("");
  });
});
