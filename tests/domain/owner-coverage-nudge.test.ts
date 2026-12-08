/**
 * Roadmap G-24: the owner dashboard names the dishes behind a partial recipe coverage, largest first, each with why it
 * carries no cost: no recipe, a recipe whose sale recorded no cost, or an open item typed at the counter.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { contextFromMemberships, systemContext } from "@/server/auth/context";
import { createMenuItem } from "@/server/services/menu";
import { ownerDashboardHeadlines, TOP_COVERAGE_GAPS } from "@/server/services/ownerDashboard";

const RUN = Date.now().toString(36);
const NOW = new Date("2026-05-20T09:00:00Z"); // 14:30 IST
const at = new Date("2026-05-20T05:00:00Z"); // 10:30 IST, same business day
let orgId: string, A: string;
const menu: Record<string, string> = {};

/** A paid order today with the given lines (menu dish or open item; lineCost null = no cost recorded). */
async function paid(lines: Array<{ dish?: string; name: string; value: number; cost: number | null }>) {
  const subtotal = lines.reduce((a, l) => a + l.value, 0);
  await prisma.order.create({
    data: {
      organizationId: orgId, outletId: A, status: "PAID", channel: "DINE_IN", source: "POS", subtotal, discount: 0, tax: 0, total: subtotal, createdAt: at,
      items: { create: lines.map((l) => ({ organizationId: orgId, outletId: A, menuItemId: l.dish ? menu[l.dish] : null, name: l.name, unitPrice: l.value, lineTotal: l.value, lineCost: l.cost })) },
    },
  });
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Nudge ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `NU${RUN}`, name: "Nudge", timezone: "Asia/Kolkata" } })).id;
  const sys = systemContext(orgId, [A]);
  for (const n of ["Dosa", "Idli", "Thali", "Vada", "Upma", "Poha", "Pongal"]) menu[n] = (await createMenuItem(sys, { name: `${n} ${RUN}`, price: 100, taxPct: 5 })).id;
  // Idli has an approved recipe: its sale simply recorded no cost (stock not consumed). Upma's recipe is a draft.
  for (const [dish, status] of [["Idli", "APPROVED"], ["Upma", "DRAFT"]] as const) {
    const r = await prisma.recipe.create({ data: { organizationId: orgId, name: `${dish} R ${RUN}`, outputType: "MENU_ITEM", menuItemId: menu[dish] } });
    await prisma.recipeVersion.create({ data: { organizationId: orgId, recipeId: r.id, version: 1, status, yieldQty: 1 } });
  }
  await paid([{ dish: "Thali", name: "Thali", value: 1000, cost: 300 }]); // covered
  await paid([{ dish: "Dosa", name: "Dosa", value: 120, cost: null }, { dish: "Idli", name: "Idli", value: 300, cost: null }]);
  await paid([{ dish: "Dosa", name: "Dosa", value: 120, cost: null }, { name: "Chef's special", value: 250, cost: null }]);
  await paid([{ dish: "Vada", name: "Vada", value: 40, cost: null }, { dish: "Upma", name: "Upma", value: 60, cost: null }, { dish: "Poha", name: "Poha", value: 30, cost: null }, { dish: "Pongal", name: "Pongal", value: 20, cost: null }]);
});
afterAll(async () => { await prisma.$disconnect(); });

const owner = () => contextFromMemberships({ id: "u", organizationId: orgId, isSuperAdmin: false }, [{ role: "OWNER", outletId: null }], [{ id: A, active: true }]);

describe("recipe-coverage gaps on the owner dashboard", () => {
  it("names the largest uncovered dishes with their reason; the rest are counted", async () => {
    const r = await ownerDashboardHeadlines(prisma, owner(), { outletId: A, now: NOW });
    expect(r.h2).toMatchObject({ state: "INCOMPLETE", coveredValue: 1000, soldValue: 1940, uncoveredLines: 8, gapDishes: 7 });
    expect(TOP_COVERAGE_GAPS).toBe(5);
    expect(r.h2.gaps).toEqual([
      { menuItemId: menu.Idli, name: "Idli", lines: 1, value: 300, reason: "NOT_COSTED" },
      { menuItemId: null, name: "Chef's special", lines: 1, value: 250, reason: "OPEN_ITEM" },
      { menuItemId: menu.Dosa, name: "Dosa", lines: 2, value: 240, reason: "NO_RECIPE" },
      // A draft recipe is not a recipe yet.
      { menuItemId: menu.Upma, name: "Upma", lines: 1, value: 60, reason: "NO_RECIPE" },
      { menuItemId: menu.Vada, name: "Vada", lines: 1, value: 40, reason: "NO_RECIPE" },
    ]);
  });
});
