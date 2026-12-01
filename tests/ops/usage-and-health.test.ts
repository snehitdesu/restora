/** Built-in product analytics and the per-restaurant health score (owner decision 2026-12-01). */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { featureKey, flushUsage, recordUsage, setUsageEnabled } from "@/server/ops/usage";
import { healthScore } from "@/domain/healthScore";
import { platformHealth } from "@/server/ops/platformHealth";
import { makeEnv, paidOrder, type Env } from "../domain/growthSupport";

let env: Env;
beforeAll(async () => {
  env = await makeEnv("Hlth");
  setUsageEnabled(true);
});
afterAll(() => setUsageEnabled(false));

describe("feature usage", () => {
  it("names a feature by area and route, never by id", () => {
    expect(featureKey("GET", "/api/orders/kots/abc123", "kots/:id")).toBe("GET orders/kots");
    expect(featureKey("POST", "/api/orders", "")).toBe("POST orders");
    expect(featureKey("PATCH", "/api/customers/c1", ":id")).toBe("PATCH customers");
  });

  it("gathers counts in memory and adds them to the stored day", async () => {
    const day = new Date("2026-12-01T10:00:00Z");
    for (let i = 0; i < 3; i++) recordUsage(env.orgId, "POST orders", day);
    await flushUsage(prisma);
    recordUsage(env.orgId, "POST orders", day);
    await flushUsage(prisma);
    const row = await prisma.featureUsage.findFirstOrThrow({ where: { organizationId: env.orgId, day: "2026-12-01", feature: "POST orders" } });
    expect(row.count).toBe(4);
  });
});

describe("health score", () => {
  it("a restaurant billing every day is healthy; one gone quiet is at risk, with reasons", () => {
    expect(healthScore({ openDays: 14, signInDays: 14, paidOrders: 300, cancelledOrders: 3, daysSinceLastOrder: 0 })).toMatchObject({ score: 100, label: "Healthy", reasons: [] });
    const quiet = healthScore({ openDays: 2, signInDays: 1, paidOrders: 10, cancelledOrders: 4, daysSinceLastOrder: 9 });
    expect(quiet.label).toBe("At risk");
    expect(quiet.reasons).toEqual(expect.arrayContaining(["No paid order for 9 days", "29 % of orders cancelled"]));
    expect(healthScore({ openDays: 0, signInDays: 0, paidOrders: 0, cancelledOrders: 0, daysSinceLastOrder: null }).reasons[0]).toBe("No paid order yet");
  });

  it("the operator report scores each restaurant from its own orders", async () => {
    await paidOrder(env, env.outletA, undefined, 120);
    const mine = (await platformHealth(prisma)).find((r) => r.organizationId === env.orgId)!;
    expect(mine).toMatchObject({ paidOrders: 1, openDays: 1, daysSinceLastOrder: 0 });
    expect(mine.topFeatures[0]).toEqual({ feature: "POST orders", count: 4 });
  });
});
