/**
 * Owner Dashboard Slices 1B / 1C over HTTP: who may read and change the operating calendar (planned closures) and the
 * daily sales targets.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import * as Master from "@/app/api/master/[[...path]]/route";
import { call, sessionFor } from "./routeSupport";

const RUN = Date.now().toString(36);
let orgId: string, A: string, B: string, foreignOutlet: string;
const s: Record<string, string> = {};

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `OCT ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `OTA${RUN}`, name: "A", timezone: "Asia/Kolkata" } })).id;
  B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `OTB${RUN}`, name: "B", timezone: "Asia/Kolkata" } })).id;
  const foreignOrg = (await prisma.organization.create({ data: { name: `OCT foreign ${RUN}` } })).id;
  foreignOutlet = (await prisma.outlet.create({ data: { organizationId: foreignOrg, code: `OTX${RUN}`, name: "X", timezone: "Asia/Kolkata" } })).id;
  s.OWNER = await sessionFor(orgId, "OWNER", null);
  s.ADMIN = await sessionFor(orgId, "ADMIN", null);
  s.AREA_MANAGER = await sessionFor(orgId, "AREA_MANAGER", null);
  s.MANAGER = await sessionFor(orgId, "MANAGER", A);
  s.CASHIER = await sessionFor(orgId, "CASHIER", A);
  s.FOREIGN_OWNER = await sessionFor(foreignOrg, "OWNER", null);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("closures over HTTP", () => {
  it("no session → 401", async () => {
    expect((await call(Master, "GET", `closures?outletId=${A}`)).status).toBe(401);
  });

  it("the outlet's Manager adds and lists at their outlet; repeat adds nothing", async () => {
    const add = await call(Master, "POST", "closures", { session: s.MANAGER, body: { outletId: A, from: "2099-03-01", to: "2099-03-02", reason: "Staff outing" } });
    expect(add.status, JSON.stringify(add.json)).toBe(200);
    expect(add.json.data.added).toHaveLength(2);
    const again = await call(Master, "POST", "closures", { session: s.MANAGER, body: { outletId: A, from: "2099-03-01", reason: "Staff outing" } });
    expect(again.json.data).toMatchObject({ added: [], alreadyClosed: ["2099-03-01"] });
    const list = await call(Master, "GET", `closures?outletId=${A}`, { session: s.MANAGER });
    expect(list.json.data.map((r: { date: string }) => r.date)).toEqual(["2099-03-01", "2099-03-02"]);
  });

  it("Owner, Admin and Area manager may; a cashier may neither read nor add; another outlet's Manager may not add there", async () => {
    for (const r of ["OWNER", "ADMIN", "AREA_MANAGER"]) expect((await call(Master, "GET", `closures?outletId=${A}`, { session: s[r] })).status, r).toBe(200);
    expect((await call(Master, "GET", `closures?outletId=${A}`, { session: s.CASHIER })).status).toBe(403);
    expect((await call(Master, "POST", "closures", { session: s.CASHIER, body: { outletId: A, from: "2099-04-01", reason: "No" } })).status).toBe(403);
    expect((await call(Master, "POST", "closures", { session: s.MANAGER, body: { outletId: B, from: "2099-04-01", reason: "Not mine" } })).status).toBe(403);
  });

  it("invalid input → 422; another organization's outlet is refused both ways; remove → 200 then 404", async () => {
    expect((await call(Master, "POST", "closures", { session: s.OWNER, body: { outletId: A, from: "2099-02-30", reason: "Bad date" } })).status).toBe(422);
    expect([403, 404]).toContain((await call(Master, "GET", `closures?outletId=${A}`, { session: s.FOREIGN_OWNER })).status);
    expect([403, 404]).toContain((await call(Master, "POST", "closures", { session: s.OWNER, body: { outletId: foreignOutlet, from: "2099-05-01", reason: "Not ours" } })).status);
    const list = await call(Master, "GET", `closures?outletId=${A}`, { session: s.OWNER });
    const id = list.json.data[0].id;
    expect((await call(Master, "DELETE", `closures/${id}`, { session: s.CASHIER })).status).toBe(403);
    expect((await call(Master, "DELETE", `closures/${id}`, { session: s.OWNER })).status).toBe(200);
    expect((await call(Master, "DELETE", `closures/${id}`, { session: s.OWNER })).status).toBe(404);
  });
});

describe("sales targets over HTTP", () => {
  const week = [null, 10000, 10000, 10000, 10000, 20000, 25000];
  it("no session → 401", async () => {
    expect((await call(Master, "GET", `sales-targets?outletId=${A}`)).status).toBe(401);
  });
  it("Owner sets and reads; Admin reads; invalid → 422", async () => {
    const put = await call(Master, "PATCH", "sales-targets", { session: s.OWNER, body: { outletId: A, weekdays: week } });
    expect(put.status, JSON.stringify(put.json)).toBe(200);
    expect(put.json.data).toMatchObject({ weekdays: week, changed: 6 });
    const get = await call(Master, "GET", `sales-targets?outletId=${A}`, { session: s.ADMIN });
    expect(get.status).toBe(200);
    expect(get.json.data.weekdays).toEqual(week);
    expect((await call(Master, "PATCH", "sales-targets", { session: s.OWNER, body: { outletId: A, weekdays: [0, 1, 1, 1, 1, 1, 1] } })).status).toBe(422);
  });
  it("Area manager, Manager and Cashier → 403 both ways; another organization is refused", async () => {
    for (const r of ["AREA_MANAGER", "MANAGER", "CASHIER"]) {
      expect((await call(Master, "GET", `sales-targets?outletId=${A}`, { session: s[r] })).status, r).toBe(403);
      expect((await call(Master, "PATCH", "sales-targets", { session: s[r], body: { outletId: A, weekdays: week } })).status, r).toBe(403);
    }
    expect([403, 404]).toContain((await call(Master, "GET", `sales-targets?outletId=${A}`, { session: s.FOREIGN_OWNER })).status);
    expect([403, 404]).toContain((await call(Master, "PATCH", "sales-targets", { session: s.OWNER, body: { outletId: foreignOutlet, weekdays: week } })).status);
  });
});
