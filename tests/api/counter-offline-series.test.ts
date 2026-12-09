/**
 * rc.10 offline billing, slice 1 (docs/rc10-offline-billing-plan.md §3.1, §3.3): a counter (print station) gets its own
 * offline invoice series. Invoice numbers are unique per outlet only if a counter's series never equals the outlet's own
 * series or another counter's, and never changes once an invoice carries it.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/server/db/client";
import type { AccessContext } from "@/server/db/scope";
import { createPrintStation, revokePrintStation, setStationOffline, listPrintStations } from "@/server/services/printStations";
import { updateOutlet } from "@/server/services/masterData";

const RUN = Date.now().toString(36);
let orgId: string, otherOrgId: string, outletA: string, outletB: string;
let owner: AccessContext, manager: AccessContext, stranger: AccessContext;
const ctx = (org: string, id: string, r: string, outlets: string[], orgWide: boolean): AccessContext => ({
  userId: `${id}-${RUN}`, organizationId: org, outletIds: outlets, roles: [r],
  outletRoles: orgWide ? {} : Object.fromEntries(outlets.map((o) => [o, [r]])), orgRoles: [r], isOrgWide: orgWide, isSuperAdmin: false,
});
const station = async (outletId: string, name: string) => (await createPrintStation(owner, { outletId, name })).station.id;
const invoice = (outletId: string, number: string, tag: string) =>
  prisma.taxInvoice.create({
    data: {
      organizationId: orgId, outletId, orderId: `ord-${RUN}-${tag}`, kind: "INVOICE", number, fiscalYear: "2026-27", seq: 1, sourceKey: `cs:${RUN}:${tag}`,
      sellerName: "Series Cafe", supplyType: "UNREGISTERED", taxableValue: 100, cgst: 0, sgst: 0, igst: 0, totalTax: 5, total: 105,
    },
  });

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Series ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  otherOrgId = (await prisma.organization.create({ data: { name: `Series other ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  // Codes chosen so the outlets' default series (first 4 letters/digits of the code) are known: SRA1, SRB1.
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SRA1${RUN}`, name: "Series A", invoiceSeries: "SRA1" } })).id;
  outletB = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SRB1${RUN}`, name: "Series B", invoiceSeries: "SRB1" } })).id;
  owner = ctx(orgId, "owner", "OWNER", [outletA, outletB], true);
  manager = ctx(orgId, "mgr", "MANAGER", [outletA], false);
  stranger = ctx(otherOrgId, "other-owner", "OWNER", [], true);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("turning offline billing on for a counter", () => {
  it("the Owner turns it on; the first counter gets CT1, the next CT2; the list shows it", async () => {
    const t1 = await station(outletA, "Till 1");
    const t2 = await station(outletA, "Till 2");
    const a = await setStationOffline(owner, t1, { enabled: true });
    expect(a.offline).toMatchObject({ enabled: true, series: "CT1", pending: 0, lastSyncAt: null, offlineSince: null });
    expect((await setStationOffline(owner, t2, { enabled: true })).offline.series).toBe("CT2");
    const list = await listPrintStations(prisma, owner, { outletId: outletA });
    expect(list.stations.find((s) => s.id === t1)?.offline.series).toBe("CT1");
    const audit = await prisma.auditLog.findFirst({ where: { organizationId: orgId, entityType: "PrintStation", entityId: t1, action: "UPDATE" } });
    expect(audit).not.toBeNull();
  });

  it("each outlet numbers its own counters: CT1 is free again at another outlet", async () => {
    const b1 = await station(outletB, "Till 1");
    expect((await setStationOffline(owner, b1, { enabled: true })).offline.series).toBe("CT1");
  });

  it("only the Owner may change it; another organization cannot see the station", async () => {
    const t = await station(outletA, "Till M");
    await expect(setStationOffline(manager, t, { enabled: true })).rejects.toThrow();
    await expect(setStationOffline(stranger, t, { enabled: true })).rejects.toThrow(/not found/i);
    const row = await prisma.printStation.findUniqueOrThrow({ where: { id: t } });
    expect(row.offlineEnabledAt).toBeNull();
  });

  it("turning it off keeps the series, so numbering continues if it is turned on again", async () => {
    const t = await station(outletA, "Till Off");
    const on = await setStationOffline(owner, t, { enabled: true, series: "CT7" });
    const off = await setStationOffline(owner, t, { enabled: false });
    expect(off.offline).toMatchObject({ enabled: false, series: "CT7" });
    expect((await setStationOffline(owner, t, { enabled: true })).offline.series).toBe(on.offline.series);
  });

  it("a revoked counter cannot be turned on, and shows as off", async () => {
    const t = await station(outletA, "Till Revoked");
    await setStationOffline(owner, t, { enabled: true, series: "CT8" });
    const v = await revokePrintStation(owner, t);
    expect(v.offline.enabled).toBe(false);
    await expect(setStationOffline(owner, t, { enabled: true })).rejects.toThrow(/revoked/);
  });
});

describe("the series keeps invoice numbers unique", () => {
  it("1-4 capital letters or digits; lower case is accepted as capitals", async () => {
    const t = await station(outletA, "Till Format");
    for (const bad of ["", "CT-1", "CTONE", "ct 1"]) await expect(setStationOffline(owner, t, { enabled: true, series: bad })).rejects.toThrow();
    expect((await setStationOffline(owner, t, { enabled: true, series: "ct9" })).offline.series).toBe("CT9");
  });

  it("never the outlet's own series, never another counter's", async () => {
    const t = await station(outletA, "Till Clash");
    await expect(setStationOffline(owner, t, { enabled: true, series: "SRA1" })).rejects.toThrow(/outlet's own invoice series/);
    await expect(setStationOffline(owner, t, { enabled: true, series: "CT1" })).rejects.toThrow(/belongs to "Till 1"/);
  });

  it("never a series already printed on earlier invoices of the outlet", async () => {
    await invoice(outletA, "OLD1/2627/00001", "old");
    const t = await station(outletA, "Till Old");
    await expect(setStationOffline(owner, t, { enabled: true, series: "OLD1" })).rejects.toThrow(/Earlier invoices/);
  });

  it("fixed once an invoice carries it", async () => {
    const t = await station(outletA, "Till Fixed");
    await setStationOffline(owner, t, { enabled: true, series: "CT5" });
    await invoice(outletA, "CT5/2627/00001", "ct5");
    await expect(setStationOffline(owner, t, { enabled: true, series: "CT6" })).rejects.toThrow(/cannot be changed/);
    expect((await setStationOffline(owner, t, { enabled: true, series: "CT5" })).offline.series).toBe("CT5");
  });

  it("the automatic choice skips series used on earlier invoices", async () => {
    await invoice(outletB, "CT2/2627/00001", "b-ct2");
    const t = await station(outletB, "Till Skip");
    expect((await setStationOffline(owner, t, { enabled: true })).offline.series).toBe("CT3");
  });

  it("the outlet's series (or its code, when it has no series) cannot be changed to a counter's series", async () => {
    await expect(updateOutlet(owner, outletA, { invoiceSeries: "CT1" })).rejects.toThrow(/offline series of counter "Till 1"/);
    const plain = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PL${RUN}`, name: "Plain" } })).id;
    const p1 = (await createPrintStation(owner, { outletId: plain, name: "Till 1" })).station.id;
    await setStationOffline(owner, p1, { enabled: true, series: "CTX" });
    await expect(updateOutlet(owner, plain, { code: "CTX" })).rejects.toThrow(/offline series/);
    await expect(updateOutlet(owner, outletA, { invoiceSeries: "SRA2" })).resolves.toBeTruthy();
  });

  it("the database refuses two counters with one series at an outlet, even past the service", async () => {
    const t = await station(outletA, "Till Raw");
    await expect(prisma.printStation.update({ where: { id: t }, data: { offlineSeries: "CT1" } })).rejects.toMatchObject({ code: "P2002" });
  });
});
