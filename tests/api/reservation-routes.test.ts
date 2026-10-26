/** Reservation routes added for the desktop host stand (Phase 2) over HTTP: who may call them, validation, and the shapes the screen reads. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import { createReservation } from "@/server/services/reservations";
import { makeEnv, type Env } from "../domain/growthSupport";
import * as Reservations from "@/app/api/reservations/[[...path]]/route";
import { call, sessionFor } from "./routeSupport";

let env: Env;
const s: Record<string, string> = {};
let t1: string, t2: string;
const inMin = (m: number) => new Date(Date.now() + m * 60000).toISOString();

beforeAll(async () => {
  env = await makeEnv("Rsr");
  s.cashier = await sessionFor(env.orgId, "CASHIER", env.outletA);
  s.manager = await sessionFor(env.orgId, "MANAGER", env.outletA);
  s.kitchen = await sessionFor(env.orgId, "KITCHEN", env.outletA);
  s.foreign = await sessionFor((await prisma.organization.create({ data: { name: `Other ${Date.now()}` } })).id, "OWNER", null);
  t1 = (await prisma.restaurantTable.create({ data: { organizationId: env.orgId, outletId: env.outletA, code: `RR1-${Date.now()}`, capacity: 4 } })).id;
  t2 = (await prisma.restaurantTable.create({ data: { organizationId: env.orgId, outletId: env.outletA, code: `RR2-${Date.now()}`, capacity: 4 } })).id;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("POST /api/reservations, PATCH /api/reservations/:id", () => {
  it("the cashier books a name-only guest and reschedules it with the version it saw; an old version is a 409; the kitchen is a 403", async () => {
    const made = await call(Reservations, "POST", "", { session: s.cashier, body: { outletId: env.outletA, tableId: t1, partySize: 2, reservedAt: inMin(24 * 60), guestName: "Route Guest", guestPhone: "98450 12345", source: "PHONE", durationMins: 60 } });
    expect(made.status).toBe(200);
    const r = made.json.data;
    expect(r).toMatchObject({ guestName: "Route Guest", durationMins: 60, source: "PHONE", status: "BOOKED" });
    expect((await call(Reservations, "POST", "", { session: s.kitchen, body: { outletId: env.outletA, partySize: 2, reservedAt: inMin(60) } })).status).toBe(403);
    expect((await call(Reservations, "POST", "", { session: s.cashier, body: { outletId: env.outletA, partySize: 2, reservedAt: inMin(60), durationMins: 5 } })).status).toBe(422);

    const moved = await call(Reservations, "PATCH", r.id, { session: s.cashier, body: { reservedAt: inMin(25 * 60), durationMins: 90, expectedUpdatedAt: r.updatedAt } });
    expect(moved.status).toBe(200);
    expect(moved.json.data.durationMins).toBe(90);
    const stale = await call(Reservations, "PATCH", r.id, { session: s.manager, body: { partySize: 3, expectedUpdatedAt: r.updatedAt } });
    expect(stale.status).toBe(409);
    expect(stale.json.error.message).toMatch(/changed by someone else/);
    expect((await call(Reservations, "PATCH", r.id, { session: s.cashier, body: { partySize: 3, nonsense: true } })).status).toBe(422);
    expect((await call(Reservations, "PATCH", r.id, { session: s.kitchen, body: { partySize: 3 } })).status).toBe(403);
    expect((await call(Reservations, "PATCH", r.id, { session: s.foreign, body: { partySize: 3 } })).status).toBe(404);
  });
});

describe("check-in, seat, cancel with a reason, history", () => {
  it("the steps follow the transition table over HTTP; history lists them", async () => {
    const r = await createReservation(env.owner, { outletId: env.outletA, tableId: t2, partySize: 2, reservedAt: new Date(Date.now() + 5 * 60000), guestName: "Steps" });
    expect((await call(Reservations, "POST", `${r.id}/check-in`, { session: s.cashier, body: {} })).json.data.status).toBe("ARRIVED");
    const noShow = await call(Reservations, "POST", `${r.id}/no-show`, { session: s.cashier, body: {} });
    expect(noShow.status).toBe(422); // an arrived guest is not a no-show
    expect((await call(Reservations, "POST", `${r.id}/seat`, { session: s.cashier, body: {} })).json.data.status).toBe("SEATED");
    expect((await call(Reservations, "POST", `${r.id}/complete`, { session: s.cashier, body: {} })).json.data.status).toBe("COMPLETED");
    const h = await call(Reservations, "GET", `${r.id}/history`, { session: s.cashier });
    expect(h.status).toBe(200);
    expect(h.json.data.events.map((e: { after: { status?: string } | null }) => e.after?.status).filter(Boolean)).toEqual(["ARRIVED", "SEATED", "COMPLETED"]);
    expect((await call(Reservations, "GET", `${r.id}/history`, { session: s.kitchen })).status).toBe(403);

    const c = await createReservation(env.owner, { outletId: env.outletA, partySize: 2, reservedAt: new Date(Date.now() + 48 * 3600_000) });
    const cancelled = await call(Reservations, "POST", `${c.id}/cancel`, { session: s.cashier, body: { reason: "Guest called" } });
    expect(cancelled.json.data).toMatchObject({ status: "CANCELLED", cancelReason: "Guest called" });
  });
});

describe("POST /api/reservations/walk-in", () => {
  it("seats a walk-in at a free table; a busy table and a table too small are 422s", async () => {
    const t = (await prisma.restaurantTable.create({ data: { organizationId: env.orgId, outletId: env.outletA, code: `RW-${Date.now()}`, capacity: 2 } })).id;
    expect((await call(Reservations, "POST", "walk-in", { session: s.cashier, body: { outletId: env.outletA, tableId: t, partySize: 3 } })).status).toBe(422);
    const ok = await call(Reservations, "POST", "walk-in", { session: s.cashier, body: { outletId: env.outletA, tableId: t, partySize: 2, guestName: "Walker" } });
    expect(ok.json.data).toMatchObject({ status: "SEATED", source: "WALK_IN", guestName: "Walker" });
    expect((await call(Reservations, "POST", "walk-in", { session: s.cashier, body: { outletId: env.outletA, tableId: t, partySize: 1 } })).status).toBe(422);
    expect((await call(Reservations, "POST", "walk-in", { session: s.kitchen, body: { outletId: env.outletA, tableId: t, partySize: 1 } })).status).toBe(403);
  });
});

describe("GET /api/reservations (late flags) and /settings", () => {
  it("lists carry late flags and the outlet's grace; the manager changes the settings, the cashier only reads them", async () => {
    const late = await createReservation(env.owner, { outletId: env.outletA, partySize: 2, reservedAt: new Date(Date.now() - 25 * 60000), guestName: "Route Late" });
    const list = await call(Reservations, "GET", `?outletId=${env.outletA}&active=1&from=${encodeURIComponent(new Date(Date.now() - 3600_000).toISOString())}`, { session: s.cashier });
    expect(list.status).toBe(200);
    expect(list.json.data).toMatchObject({ graceMins: 15, defaultDurationMins: 90 });
    expect(list.json.data.items.find((r: { id: string }) => r.id === late.id)).toMatchObject({ late: true });
    expect((await call(Reservations, "GET", `settings?outletId=${env.outletA}`, { session: s.cashier })).json.data).toEqual({ durationMins: 90, graceMins: 15 });
    expect((await call(Reservations, "PATCH", `settings?outletId=${env.outletA}`, { session: s.cashier, body: { graceMins: 5 } })).status).toBe(403);
    const changed = await call(Reservations, "PATCH", `settings?outletId=${env.outletA}`, { session: s.manager, body: { graceMins: 30, durationMins: 120 } });
    expect(changed.json.data).toEqual({ durationMins: 120, graceMins: 30 });
    expect((await call(Reservations, "PATCH", `settings?outletId=${env.outletA}`, { session: s.manager, body: { graceMins: 999 } })).status).toBe(422);
    await call(Reservations, "PATCH", `settings?outletId=${env.outletA}`, { session: s.manager, body: { graceMins: 15, durationMins: 90 } });
  });
});
