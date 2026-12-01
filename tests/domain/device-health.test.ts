/**
 * Must-do (hardware): device health for the owner. An unreachable printer is a problem; a silent print station is a
 * problem only while print jobs wait for it; a desktop whose cloud link ends within a week is a problem; idle tills
 * and desktops are information. Managers only; other restaurants' devices never appear.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { deviceHealth, STATION_CONNECTED_MS } from "@/server/services/deviceHealth";
import { ForbiddenError } from "@/server/db/scope";
import { makeEnv, type Env } from "./growthSupport";

let env: Env;
const now = new Date();
const ago = (ms: number) => new Date(now.getTime() - ms);
let windowsPrinter: string;
let seq = 0;

beforeAll(async () => {
  env = await makeEnv("Dvh");
  const base = { organizationId: env.orgId, outletId: env.outletA };
  await prisma.printer.create({ data: { ...base, name: "Kitchen LAN", role: "KOT", transport: "NETWORK_ESCPOS", host: "192.168.1.60", lastStatus: "OFFLINE", lastError: "Printer did not respond (timeout)" } });
  await prisma.printer.create({ data: { ...base, name: "Bar", role: "KOT", transport: "NETWORK_ESCPOS", host: "192.168.1.61", lastStatus: "ONLINE", lastSeenAt: ago(60_000) } });
  windowsPrinter = (await prisma.printer.create({ data: { ...base, name: "Counter Epson", role: "RECEIPT", transport: "WINDOWS", windowsPrinterName: "EPSON TM-T88V" } })).id;
  await prisma.printStation.create({ data: { ...base, name: "Counter PC", tokenHash: `t-${Date.now()}-${++seq}`, lastSeenAt: ago(STATION_CONNECTED_MS + 60_000) } });
  await prisma.cloudDevice.create({ data: { ...base, enrolledById: "x", name: "Back office PC", tokenHash: `c-${Date.now()}-${++seq}`, expiresAt: new Date(now.getTime() + 3 * 86_400_000), lastSeenAt: ago(3600_000) } });
  await prisma.terminal.create({ data: { ...base, name: "Till 1", tokenHash: `term-${Date.now()}-${++seq}`, enrolledById: "x" } });
  await prisma.printer.create({ data: { organizationId: env.orgId, outletId: env.outletB, name: "Other outlet", role: "KOT", transport: "NETWORK_ESCPOS", host: "192.168.1.70", lastStatus: "OFFLINE" } });
});

describe("device health", () => {
  it("lists problems first: the unreachable printer and the expiring desktop link; a silent station with nothing waiting is idle", async () => {
    const h = await deviceHealth(prisma, env.manager, env.outletA, now);
    expect(h.problems).toBe(2);
    const by = Object.fromEntries(h.devices.map((d) => [d.name, d]));
    expect(by["Kitchen LAN"]).toMatchObject({ state: "problem", detail: "Could not print: Printer did not respond (timeout)" });
    expect(by["Back office PC"]).toMatchObject({ state: "problem" });
    expect(by["Back office PC"].detail).toMatch(/ends in 3 days: pair it again/);
    expect(by["Bar"].state).toBe("ok");
    expect(by["Counter PC"]).toMatchObject({ state: "idle", detail: "Not connected now" });
    expect(by["Till 1"]).toMatchObject({ state: "idle", detail: "Enrolled till, not used yet" });
    expect(h.devices.slice(0, 2).every((d) => d.state === "problem")).toBe(true);
    expect(by["Other outlet"]).toBeUndefined();
  });

  it("a silent station becomes a problem once a print job has waited more than a minute", async () => {
    await prisma.printJob.create({ data: { organizationId: env.orgId, outletId: env.outletA, printerId: windowsPrinter, kind: "KOT", dedupeKey: `dvh-${Date.now()}`, content: "x", status: "QUEUED", createdAt: ago(5 * 60_000) } });
    const h = await deviceHealth(prisma, env.manager, env.outletA, now);
    const station = h.devices.find((d) => d.name === "Counter PC")!;
    expect(station.state).toBe("problem");
    expect(station.detail).toMatch(/Not connected while 1 print job waits/);
    expect(h.problems).toBe(3);
  });

  it("only people who manage the outlet see it", async () => {
    await expect(deviceHealth(prisma, env.cashier, env.outletA, now)).rejects.toBeInstanceOf(ForbiddenError);
  });
});
