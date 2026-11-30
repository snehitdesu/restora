/** Must-do (data): menu data that quietly makes food cost or GST wrong. */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { menuDataQuality } from "@/server/services/menuDataQuality";
import { ForbiddenError } from "@/server/db/scope";
import { makeEnv, type Env } from "./growthSupport";

let env: Env;
beforeAll(async () => {
  env = await makeEnv("Mdq");
});

describe("menu data quality", () => {
  it("a restaurant without recipes is only told about odd GST rates", async () => {
    await prisma.menuItem.create({ data: { organizationId: env.orgId, name: "Tea", price: 20, taxPct: 5 } });
    await prisma.menuItem.create({ data: { organizationId: env.orgId, name: "Odd Cake", price: 90, taxPct: 7 } });
    expect(await menuDataQuality(prisma, env.manager, env.outletA)).toEqual({ problems: 1, checks: [{ key: "odd_gst", count: 1, names: ["Odd Cake"] }] });
  });

  it("once recipes are used: dishes without an approved recipe, and ingredients with no cost here", async () => {
    const dosa = await prisma.menuItem.create({ data: { organizationId: env.orgId, name: "Dosa", price: 80, taxPct: 5 } });
    const unit = await prisma.unit.create({ data: { organizationId: env.orgId, code: "g", name: "Gram", kind: "WEIGHT" } });
    const rice = await prisma.material.create({ data: { organizationId: env.orgId, sku: `RICE-${Date.now()}`, name: "Rice", baseUnitId: unit.id } });
    const recipe = await prisma.recipe.create({ data: { organizationId: env.orgId, name: "Dosa", menuItemId: dosa.id } });
    const version = await prisma.recipeVersion.create({ data: { organizationId: env.orgId, recipeId: recipe.id, status: "APPROVED" } });
    await prisma.recipeLine.create({ data: { organizationId: env.orgId, recipeVersionId: version.id, componentType: "MATERIAL", materialId: rice.id, qty: 100 } });
    const q = await menuDataQuality(prisma, env.manager, env.outletA);
    expect(q.checks.find((c) => c.key === "no_recipe")).toMatchObject({ names: ["Odd Cake", "Tea"] });
    expect(q.checks.find((c) => c.key === "no_cost")).toMatchObject({ names: ["Rice"] });
  });

  it("only people who manage the outlet see it", async () => {
    await expect(menuDataQuality(prisma, env.cashier, env.outletA)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
