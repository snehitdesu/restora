/**
 * UI phase 1 sections (lib/nav.ts): the rail lists only sections the user has a page in; every page belongs to exactly
 * one section (settings pages to Settings); a section's tabs are its own pages; the dashboard is Home, in no section.
 */
import { describe, it, expect } from "vitest";
import { NAV_ITEMS, SECTIONS, railSections, sectionItems, sectionOf, visibleNav } from "@/lib/nav";

const all = visibleNav(new Set(NAV_ITEMS.flatMap((i) => [i.permission, ...(i.anyOf ?? [])].filter(Boolean) as string[])));

describe("sections", () => {
  it("every section of the old side menu has a rail entry, each with its own address", () => {
    const used = new Set(all.map((i) => i.section).filter(Boolean));
    for (const s of used) expect(SECTIONS.some((x) => x.section === s), String(s)).toBe(true);
    expect(new Set(SECTIONS.map((s) => s.slug)).size).toBe(SECTIONS.length);
  });

  it("pages map to their section; settings pages to Settings; the dashboard and section pages are placed right", () => {
    expect(sectionOf("/dashboard", all)).toBeNull();
    expect(sectionOf("/procurement/purchase-orders/abc", all)).toBe("Buying");
    expect(sectionOf("/inventory/wastage", all)).toBe("Stock");
    expect(sectionOf("/settings/printers", all)).toBe("Setup");
    expect(sectionOf("/hub/money", all)).toBe("Money");
    expect(sectionItems("Money", all).map((i) => i.href)).toContain("/finance/money-desk");
    expect(sectionItems("Setup", all).some((i) => i.hub)).toBe(false);
  });

  it("a cashier's rail shows only the sections with a page they can open", () => {
    const cashier = visibleNav(new Set(["order.create", "order.view", "payment.take", "kot.view", "customer.view"]));
    const labels = railSections(cashier).map((s) => s.label);
    expect(labels).toContain("Service");
    expect(labels).not.toContain("Buying");
    // Money holds only the cash drawer for a cashier.
    expect(sectionItems("Money", cashier).map((i) => i.href)).toEqual(["/finance/drawer"]);
  });
});
