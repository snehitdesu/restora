/**
 * Roadmap G-26: the floor plan rules and saving a floor's arrangement.
 *
 *  - rules: a placed table stays on the 24 × 16 grid, is 1-6 cells each way and never overlaps another; the first free
 *    spot is found row by row; moves and resizes are kept inside the grid;
 *  - saving: the people who manage the outlet save one floor; overlaps count the floor's other placed tables too; a
 *    table of another floor, outlet or restaurant is refused; taking a table off the plan clears its cell; one audit row.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError, ValidationError } from "@/server/db/scope";
import { FLOOR_PLAN_COLS, FLOOR_PLAN_ROWS, clampRect, firstFreeSpot, planProblems } from "@/domain/floorPlan";
import { saveFloorPlan } from "@/server/services/masterData";

const RUN = Date.now().toString(36);
const r = (label: string, x: number, y: number, w = 2, h = 2) => ({ id: label, label, x, y, w, h });

describe("floor plan rules", () => {
  it("bounds, sizes and overlaps are named in words", () => {
    expect([FLOOR_PLAN_COLS, FLOOR_PLAN_ROWS]).toEqual([24, 16]);
    expect(planProblems([r("T1", 0, 0), r("T2", 2, 0), r("T3", 22, 14)])).toEqual([]);
    expect(planProblems([r("T1", 0, 0), r("T2", 1, 1)])).toEqual(["T1 and T2 overlap"]);
    expect(planProblems([r("T1", 23, 0)])).toEqual(["T1 is outside the floor"]);
    expect(planProblems([r("T1", -1, 0)])).toEqual(["T1 is outside the floor"]);
    expect(planProblems([r("T1", 0, 0, 7, 2)])).toEqual(["T1: a table is 1 to 6 cells wide and deep"]);
    expect(planProblems([r("T1", 0.5, 0)])).toEqual(["T1: position and size are whole cells"]);
  });

  it("finds the first free spot row by row, and keeps moves inside the grid", () => {
    expect(firstFreeSpot([], 2, 2)).toEqual({ x: 0, y: 0 });
    expect(firstFreeSpot([r("T1", 0, 0)], 2, 2)).toEqual({ x: 2, y: 0 });
    const full = Array.from({ length: 12 * 8 }, (_, i) => r(`T${i}`, (i % 12) * 2, Math.floor(i / 12) * 2));
    expect(firstFreeSpot(full, 1, 1)).toBeNull();
    expect(clampRect({ x: 30, y: -3, w: 9, h: 0 })).toEqual({ x: 18, y: 0, w: 6, h: 1 });
  });
});

describe("saving a floor's plan", () => {
  let orgId: string, A: string, B: string, ground: string, terrace: string;
  const T: Record<string, string> = {};
  const role = (r: string, outlet = A): AccessContext => ({ userId: `${r}-${RUN}`, organizationId: orgId, outletIds: [outlet], roles: [r], outletRoles: { [outlet]: [r] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });
  const at = (code: string) => prisma.restaurantTable.findUniqueOrThrow({ where: { id: T[code] } });
  const spot = (code: string, x: number | null, y: number | null, w = 2, h = 2, shape: "SQUARE" | "ROUND" = "SQUARE") => ({ id: T[code], x, y, w, h, shape });

  beforeAll(async () => {
    orgId = (await prisma.organization.create({ data: { name: `FP ${RUN}` } })).id;
    A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `FPA${RUN}`, name: "A" } })).id;
    B = (await prisma.outlet.create({ data: { organizationId: orgId, code: `FPB${RUN}`, name: "B" } })).id;
    ground = (await prisma.floor.create({ data: { organizationId: orgId, outletId: A, name: "Ground" } })).id;
    terrace = (await prisma.floor.create({ data: { organizationId: orgId, outletId: A, name: "Terrace" } })).id;
    for (const [code, floorId, outletId] of [["G1", ground, A], ["G2", ground, A], ["G3", ground, A], ["R1", terrace, A], ["B1", null, B]] as const) {
      T[code] = (await prisma.restaurantTable.create({ data: { organizationId: orgId, outletId, floorId, code: `${code}-${RUN}`, capacity: 4 } })).id;
    }
  });
  afterAll(async () => { await prisma.$disconnect(); });

  it("a manager places, resizes, rounds and takes off tables; one audit row for the floor", async () => {
    expect(await saveFloorPlan(role("MANAGER"), { outletId: A, floorId: ground, tables: [spot("G1", 0, 0), spot("G2", 4, 0, 3, 2, "ROUND"), spot("G3", null, null)] })).toEqual({ saved: 3 });
    expect(await at("G2")).toMatchObject({ planX: 4, planY: 0, planW: 3, planH: 2, planShape: "ROUND" });
    expect(await at("G3")).toMatchObject({ planX: null, planY: null });
    expect(await prisma.auditLog.count({ where: { organizationId: orgId, entityType: "FloorPlan", entityId: ground } })).toBe(1);
  });

  it("an overlap with a placed table left out of the request is refused, as is a table outside the floor", async () => {
    // G1 stays at 0,0 (saved above, not in this request): G3 on top of it is refused.
    await expect(saveFloorPlan(role("MANAGER"), { outletId: A, floorId: ground, tables: [spot("G3", 1, 1)] })).rejects.toThrow(/overlap/);
    await expect(saveFloorPlan(role("MANAGER"), { outletId: A, floorId: ground, tables: [spot("G3", 23, 0)] })).rejects.toThrow(/outside the floor/);
    await expect(saveFloorPlan(role("MANAGER"), { outletId: A, floorId: ground, tables: [{ ...spot("G3", 5, 5), y: null }] })).rejects.toBeInstanceOf(ValidationError);
    expect(await at("G3")).toMatchObject({ planX: null, planY: null });
  });

  it("only tables of that floor of that outlet; only people who manage the outlet", async () => {
    await expect(saveFloorPlan(role("MANAGER"), { outletId: A, floorId: ground, tables: [spot("R1", 10, 10)] })).rejects.toThrow(/not on this floor/);
    await expect(saveFloorPlan(role("MANAGER"), { outletId: A, floorId: null, tables: [spot("B1", 10, 10)] })).rejects.toThrow(/not on this floor/);
    await expect(saveFloorPlan(role("CASHIER"), { outletId: A, floorId: ground, tables: [spot("G3", 10, 10)] })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(saveFloorPlan(role("MANAGER", B), { outletId: A, floorId: ground, tables: [spot("G3", 10, 10)] })).rejects.toBeInstanceOf(ForbiddenError);
    const otherOrg = (await prisma.organization.create({ data: { name: `FP other ${RUN}` } })).id;
    const outsider: AccessContext = { ...role("OWNER"), organizationId: otherOrg };
    await expect(saveFloorPlan(outsider, { outletId: A, floorId: ground, tables: [spot("G3", 10, 10)] })).rejects.toThrow();
    expect(await at("G3")).toMatchObject({ planX: null });
  });
});
