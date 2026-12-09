/**
 * rc.10 offline billing, slice 3 (docs/rc10-offline-billing-plan.md §3.5): the day close waits for counters that hold
 * offline bills; a counter that has simply gone quiet is a warning, not a blocker; the Owner may close past a counter
 * with a reason, which is audited and flagged.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { prisma } from "@/server/db/client";
import type { AccessContext } from "@/server/db/scope";
import { closeDay, declareSales, getMoneyDesk } from "@/server/services/moneyDesk";
import { saveDailyReconciliation } from "@/server/services/finance";
import { createPrintStation, setStationOffline } from "@/server/services/printStations";
import { authenticateCounter, reportCounterStatus } from "@/server/services/offlineOrders";
import { POST as statusRoute } from "@/app/api/desktop/offline-status/route";
import { businessDayRange } from "@/domain/time";
import { systemContext } from "@/server/auth/context";

const RUN = Date.now().toString(36);
const TZ = "Asia/Kolkata";
const flag = process.env.PRINT_STATIONS_ENABLED;
let orgId: string, owner: AccessContext;
const today = () => businessDayRange(new Date(), TZ).date;
const manager = (outletId: string): AccessContext => ({ userId: `mgr-${RUN}`, organizationId: orgId, outletIds: [outletId], roles: ["MANAGER"], outletRoles: { [outletId]: ["MANAGER"] }, orgRoles: [], isOrgWide: false, isSuperAdmin: false });

afterEach(() => {
  if (flag === undefined) delete process.env.PRINT_STATIONS_ENABLED;
  else process.env.PRINT_STATIONS_ENABLED = flag;
});

let n = 0;
/** An outlet whose day is otherwise ready to close, with one counter that has offline billing on. */
async function readyOutlet() {
  const outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `ODC${++n}${RUN}`, name: `ODC ${n}`, timezone: TZ } })).id;
  owner.outletIds.push(outletId);
  const m = manager(outletId);
  await declareSales(m, { outletId, businessDate: today(), declared: [{ channel: "DINE_IN", amount: 0 }] });
  await saveDailyReconciliation(m, { outletId, businessDate: today(), actuals: [{ method: "CASH", actual: 0 }] });
  const s = await createPrintStation(owner, { outletId, name: "Till 1" });
  await setStationOffline(owner, s.station.id, { enabled: true });
  const counter = (await authenticateCounter(s.token))!;
  await reportCounterStatus(counter, { pending: 0, offlineSince: null }); // online and caught up
  return { outletId, m, counter, token: s.token, stationId: s.station.id };
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Offline close ${RUN}`, timezone: TZ } })).id;
  owner = { ...systemContext(orgId, []), userId: `owner-${RUN}`, roles: ["OWNER"], orgRoles: ["OWNER"], isOrgWide: true, isSuperAdmin: false };
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("the day close and offline counters", () => {
  it("a counter online and caught up does not hold the close", async () => {
    const o = await readyOutlet();
    const desk = await getMoneyDesk(prisma, o.m, { outletId: o.outletId, businessDate: today() });
    expect(desk.offlineCounters).toEqual({ blockers: [], warnings: [] });
    await expect(closeDay(o.m, { outletId: o.outletId, businessDate: today() })).resolves.toBeTruthy();
  });

  it("a counter that reported unsent offline bills holds the close until it has sent them", async () => {
    const o = await readyOutlet();
    await reportCounterStatus(o.counter, { pending: 3, offlineSince: new Date(Date.now() - 30 * 60_000).toISOString() });
    await expect(closeDay(o.m, { outletId: o.outletId, businessDate: today() })).rejects.toThrow(/counter "Till 1" has 3 offline bill\(s\) not sent yet/);
    await reportCounterStatus(o.counter, { pending: 0, offlineSince: null });
    await expect(closeDay(o.m, { outletId: o.outletId, businessDate: today() })).resolves.toBeTruthy();
  });

  it("a counter that reported being offline (nothing counted yet) also holds it", async () => {
    const o = await readyOutlet();
    await reportCounterStatus(o.counter, { pending: 0, offlineSince: new Date(Date.now() - 10 * 60_000).toISOString() });
    await expect(closeDay(o.m, { outletId: o.outletId, businessDate: today() })).rejects.toThrow(/has been offline since \d\d:\d\d/);
  });

  it("a quiet counter (maybe switched off) is a warning only", async () => {
    const o = await readyOutlet();
    await prisma.printStation.update({ where: { id: o.stationId }, data: { lastSeenAt: new Date(Date.now() - 20 * 60_000) } });
    const desk = await getMoneyDesk(prisma, o.m, { outletId: o.outletId, businessDate: today() });
    expect(desk.offlineCounters!.blockers).toEqual([]);
    expect(desk.offlineCounters!.warnings[0]).toMatch(/counter "Till 1" was last heard from at \d\d:\d\d/);
    expect(desk.readyToClose).toBe(true);
  });
});

describe("closing past a counter (Owner, with a reason)", () => {
  it("the Owner closes; audited and flagged HIGH", async () => {
    const o = await readyOutlet();
    await reportCounterStatus(o.counter, { pending: 2, offlineSince: new Date(Date.now() - 60 * 60_000).toISOString() });
    const close = await closeDay(owner, { outletId: o.outletId, businessDate: today(), offlineOverride: { reason: "Till 1 PC broken; bills entered by hand" } });
    const closeId = (close as { id?: string }).id ?? (await prisma.dayClose.findFirstOrThrow({ where: { outletId: o.outletId } })).id;
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { entityType: "DayClose", entityId: closeId, action: "UPDATE" } });
    expect(JSON.parse(audit.after!)).toMatchObject({ offlineOverride: true, reason: "Till 1 PC broken; bills entered by hand" });
    const a = await prisma.anomaly.findFirstOrThrow({ where: { organizationId: orgId, type: "OFFLINE_BILL_REVIEW", entityId: closeId } });
    expect(a.severity).toBe("HIGH");
  });

  it("a manager cannot; a short reason is refused; other blockers still apply", async () => {
    const o = await readyOutlet();
    await reportCounterStatus(o.counter, { pending: 1, offlineSince: null });
    await expect(closeDay(o.m, { outletId: o.outletId, businessDate: today(), offlineOverride: { reason: "Till 1 PC broken; bills entered by hand" } })).rejects.toThrow();
    await expect(closeDay(owner, { outletId: o.outletId, businessDate: today(), offlineOverride: { reason: "broken" } })).rejects.toThrow();
    // A cash drawer still open blocks even with the override.
    await prisma.cashDrawerSession.create({ data: { organizationId: orgId, outletId: o.outletId, openedById: `mgr-${RUN}`, openingFloat: 0, status: "OPEN" } });
    const desk = await getMoneyDesk(prisma, o.m, { outletId: o.outletId, businessDate: today() });
    expect(desk.blockers.some((b) => b.includes("cash drawer"))).toBe(true);
    await expect(closeDay(owner, { outletId: o.outletId, businessDate: today(), offlineOverride: { reason: "Till 1 PC broken; bills entered by hand" } })).rejects.toThrow(/cash drawer/);
    expect(await prisma.dayClose.count({ where: { outletId: o.outletId } })).toBe(0);
  });
});

describe("counter status report (route)", () => {
  it("records pending bills and 'seen'; 401 without a token; 404 without stations", async () => {
    const o = await readyOutlet();
    process.env.PRINT_STATIONS_ENABLED = "1";
    const call = (body: unknown, tok = o.token) =>
      statusRoute(new Request("https://restora.test/api/desktop/offline-status", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tok}` }, body: JSON.stringify(body) }));
    expect((await call({ pending: 4, offlineSince: null })).status).toBe(200);
    const row = await prisma.printStation.findUniqueOrThrow({ where: { id: o.stationId } });
    expect(row.offlinePending).toBe(4);
    expect(row.lastSeenAt!.getTime()).toBeGreaterThan(Date.now() - 60_000);
    expect((await call({ pending: -1, offlineSince: null })).status).toBe(422);
    expect((await call({ pending: 0, offlineSince: null }, "b".repeat(64))).status).toBe(401);
    delete process.env.PRINT_STATIONS_ENABLED;
    expect((await call({ pending: 0, offlineSince: null })).status).toBe(404);
  });
});
