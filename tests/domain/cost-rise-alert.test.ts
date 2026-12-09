/** Must-do (data): a supplier price well above the last one tells the people who buy. */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { appendLedger, COST_RISE_ALERT_PCT } from "@/server/services/inventory";
import { makeEnv, type Env } from "./growthSupport";

let env: Env, material: string;
const receive = (rate: number, txnType = "PURCHASE_RECEIPT") =>
  prisma.$transaction((tx) => appendLedger(tx as never, env.owner, { outletId: env.outletA, materialId: material, txnType, magnitude: 10, direction: "IN", rate } as never));
const notes = () => prisma.notification.findMany({ where: { organizationId: env.orgId, type: "COST_RISE" } });

beforeAll(async () => {
  env = await makeEnv("Cst");
  const unit = await prisma.unit.create({ data: { organizationId: env.orgId, code: "kg", name: "Kilogram", kind: "WEIGHT" } });
  material = (await prisma.material.create({ data: { organizationId: env.orgId, sku: `OIL-${Date.now()}`, name: "Sunflower oil", baseUnitId: unit.id } })).id;
});

describe("food-cost drift", () => {
  it(`a purchase more than ${COST_RISE_ALERT_PCT}% above the last price raises one note; smaller rises and non-purchases do not`, async () => {
    await receive(100);
    expect(await notes()).toHaveLength(0);
    await receive(110);
    expect(await notes()).toHaveLength(0);
    await receive(140, "OTHER_ADJUSTMENT");
    expect(await notes()).toHaveLength(0);
    await receive(170);
    const n = await notes();
    expect(n).toHaveLength(1);
    expect(n[0].title).toMatch(/^Price up \d+%: "Sunflower oil"$/);
  });
});
