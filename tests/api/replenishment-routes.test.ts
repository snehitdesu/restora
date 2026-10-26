/** Replenishment alert routes over HTTP (Phase 3): who may read, check and snooze; validation. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { makeEnv, type Env } from "../domain/growthSupport";
import * as Procurement from "@/app/api/procurement/[[...path]]/route";
import { call, sessionFor } from "./routeSupport";

let env: Env;
const s: Record<string, string> = {};

beforeAll(async () => {
  env = await makeEnv("Rpl");
  for (const r of ["STORE", "ACCOUNTANT", "KITCHEN", "MANAGER"]) s[r] = await sessionFor(env.orgId, r, env.outletA);
  const unit = await prisma.unit.create({ data: { organizationId: env.orgId, code: `kg-${Date.now()}`, name: "kg", kind: "WEIGHT" } });
  await prisma.material.create({ data: { organizationId: env.orgId, sku: `RPL-${Date.now()}`, name: "Route Rice", baseUnitId: unit.id, reorderLevel: 5, parLevel: 10 } });
});
afterAll(async () => { await prisma.$disconnect(); });

describe("/api/procurement/reorder/alerts", () => {
  it("store checks now and snoozes; the accountant reads only; the kitchen cannot read; bad hours are a 422", async () => {
    expect((await call(Procurement, "POST", "reorder/alerts/evaluate", { session: s.ACCOUNTANT, body: { outletId: env.outletA } })).status).toBe(403);
    const checked = await call(Procurement, "POST", "reorder/alerts/evaluate", { session: s.STORE, body: { outletId: env.outletA } });
    expect(checked.status).toBe(200);
    expect(checked.json.data.told).toBeGreaterThanOrEqual(1);
    const list = await call(Procurement, "GET", `reorder/alerts?outletId=${env.outletA}`, { session: s.ACCOUNTANT });
    expect(list.status).toBe(200);
    const alert = list.json.data.find((a: { name: string }) => a.name === "Route Rice");
    expect(alert).toMatchObject({ status: "OPEN", priority: "CRITICAL" });
    expect((await call(Procurement, "GET", `reorder/alerts?outletId=${env.outletA}`, { session: s.KITCHEN })).status).toBe(403);
    expect((await call(Procurement, "POST", `reorder/alerts/${alert.id}/snooze`, { session: s.STORE, body: { hours: 0 } })).status).toBe(422);
    expect((await call(Procurement, "POST", `reorder/alerts/${alert.id}/snooze`, { session: s.ACCOUNTANT, body: { hours: 4 } })).status).toBe(403);
    const snoozed = await call(Procurement, "POST", `reorder/alerts/${alert.id}/snooze`, { session: s.STORE, body: { hours: 4 } });
    expect(snoozed.json.data.snoozedPriority).toBe("CRITICAL");
    expect((await call(Procurement, "POST", `reorder/alerts/${alert.id}/unsnooze`, { session: s.MANAGER, body: {} })).json.data.snoozedUntil).toBeNull();
    expect((await call(Procurement, "POST", "reorder/alerts/no-such/snooze", { session: s.STORE, body: { hours: 4 } })).status).toBe(404);
  });
});
