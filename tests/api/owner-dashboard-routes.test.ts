/**
 * GET /api/analytics/owner-headlines over the real handler, sessions and service: who may call it (S-2), the
 * validation answer, tenant isolation, and the response shape for today's business day.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import * as Analytics from "@/app/api/analytics/[[...path]]/route";
import { call, sessionFor } from "./routeSupport";

const RUN = Date.now().toString(36);
let orgId: string, outletA: string, outletB: string, foreignOutlet: string;
const s: Record<string, string> = {};

const get = (session: string | undefined, outletId?: string) =>
  call(Analytics, "GET", outletId === undefined ? "owner-headlines" : `owner-headlines?outletId=${encodeURIComponent(outletId)}`, { session });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `OD API ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ODAPA${RUN}`, name: "Andheri", timezone: "Asia/Kolkata" } })).id;
  outletB = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ODAPB${RUN}`, name: "Bandra", timezone: "Asia/Kolkata" } })).id;
  const foreignOrg = (await prisma.organization.create({ data: { name: `OD API foreign ${RUN}` } })).id;
  foreignOutlet = (await prisma.outlet.create({ data: { organizationId: foreignOrg, code: `ODAPX${RUN}`, name: "Elsewhere", timezone: "Asia/Kolkata" } })).id;
  s.OWNER = await sessionFor(orgId, "OWNER", null);
  s.ADMIN = await sessionFor(orgId, "ADMIN", null);
  s.AREA_MANAGER = await sessionFor(orgId, "AREA_MANAGER", null);
  s.MANAGER = await sessionFor(orgId, "MANAGER", outletA);
  s.ACCOUNTANT = await sessionFor(orgId, "ACCOUNTANT", outletA);
  s.CASHIER = await sessionFor(orgId, "CASHIER", outletA);
  s.FOREIGN_OWNER = await sessionFor(foreignOrg, "OWNER", null);
});

afterAll(async () => { await prisma.$disconnect(); });

describe("owner-headlines route", () => {
  it("no session → 401", async () => {
    expect((await get(undefined, outletA)).status).toBe(401);
  });

  it.each(["OWNER", "ADMIN"])("%s → 200 with today's headlines for the outlet", async (role) => {
    const r = await get(s[role], outletA);
    expect(r.status).toBe(200);
    const d = r.json.data;
    expect(d.outlet).toEqual({ id: outletA, name: "Andheri", timezone: "Asia/Kolkata" });
    expect(d.businessDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Number.isNaN(Date.parse(d.asOf))).toBe(false);
    // A new outlet has no orders: stated as empty, never filled in.
    expect(d.empty).toBe(true);
    expect(d.aov.aov).toBeNull();
    expect(d.h2.state).toBe("NO_SALES");
    expect(d.h1.trailing.state).toBe("INSUFFICIENT_DATA");
  });

  it.each(["AREA_MANAGER", "MANAGER", "ACCOUNTANT", "CASHIER"])("%s → 403 from the route gate (holds reports / finance, not dashboard.owner)", async (role) => {
    const r = await get(s[role], outletA);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.json)).toContain("dashboard.owner");
  });

  it("missing outletId → 422", async () => {
    expect((await get(s.OWNER)).status).toBe(422);
  });

  it("another organization's Owner naming this outlet is refused, and this Owner naming theirs is refused", async () => {
    expect([403, 404]).toContain((await get(s.FOREIGN_OWNER, outletA)).status);
    expect([403, 404]).toContain((await get(s.OWNER, foreignOutlet)).status);
  });

  it("an unknown outlet id → 404", async () => {
    expect((await get(s.OWNER, `nope-${RUN}`)).status).toBe(404);
  });

  it("the Owner may read each of their outlets", async () => {
    const r = await get(s.OWNER, outletB);
    expect(r.status).toBe(200);
    expect(r.json.data.outlet.id).toBe(outletB);
  });
});

describe("owner-profit route (roadmap G-20)", () => {
  const profit = (session: string | undefined, outletId?: string) =>
    call(Analytics, "GET", outletId === undefined ? "owner-profit" : `owner-profit?outletId=${encodeURIComponent(outletId)}`, { session });

  it("no session → 401; missing outletId → 422", async () => {
    expect((await profit(undefined, outletA)).status).toBe(401);
    expect((await profit(s.OWNER)).status).toBe(422);
  });

  it.each(["OWNER", "ADMIN"])("%s → 200: a new outlet states no sales and no count, never zeros as facts", async (role) => {
    const r = await profit(s[role], outletA);
    expect(r.status).toBe(200);
    const d = r.json.data;
    expect(d.outlet).toEqual({ id: outletA, name: "Andheri" });
    expect(d.window.days).toBe(7);
    expect(d.foodCost).toEqual({ state: "NO_SALES" });
    expect(d.countLoss).toEqual({ state: "NO_COUNT" });
    expect(d.wastage).toEqual({ state: "NONE" });
  });

  it.each(["AREA_MANAGER", "MANAGER", "ACCOUNTANT", "CASHIER"])("%s → 403 from the route gate", async (role) => {
    const r = await profit(s[role], outletA);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.json)).toContain("dashboard.owner");
  });

  it("other organizations' outlets are refused both ways; an unknown outlet is 404", async () => {
    expect([403, 404]).toContain((await profit(s.FOREIGN_OWNER, outletA)).status);
    expect([403, 404]).toContain((await profit(s.OWNER, foreignOutlet)).status);
    expect((await profit(s.OWNER, `nope-${RUN}`)).status).toBe(404);
  });
});
