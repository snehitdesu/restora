/**
 * Must-do (hardware): the health of an outlet's devices in one list for the owner, and the problems for the dashboard.
 *  - Printers: a printer RESTORA could not reach (OFFLINE) is a problem.
 *  - Print stations (a counter PC that prints for the hosted restaurant; it checks in every 1.5 s): connected when
 *    heard from in the last 2 minutes. Silent is a problem only while print jobs are waiting for Windows printers, so a
 *    PC switched off at night is not one.
 *  - Linked desktops and enrolled tills: when they were last connected or used, for information; never a problem by
 *    being idle.
 * Phones and kitchen screens are ordinary sign-ins, not devices RESTORA tracks.
 */
import type { PrismaClient } from "@prisma/client";
import { type AccessContext, assertOutletAccess } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";

export const STATION_CONNECTED_MS = 2 * 60_000;
/** A Windows print job waiting longer than this while no station is connected makes the silent station a problem. */
export const WAITING_JOB_MS = 60_000;

export type DeviceKind = "printer" | "print-station" | "desktop" | "till";
export type DeviceState = "ok" | "problem" | "idle";
export type DeviceRow = { kind: DeviceKind; id: string; name: string; state: DeviceState; lastSeenAt: string | null; detail: string };
export type DeviceHealth = { problems: number; devices: DeviceRow[] };

const ORDER: Record<DeviceState, number> = { problem: 0, ok: 1, idle: 2 };

export async function deviceHealth(db: PrismaClient, ctx: AccessContext, outletId: string, now = new Date()): Promise<DeviceHealth> {
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "outlet.manage", outletId);
  const scope = { organizationId: ctx.organizationId, outletId };
  const [printers, stations, desktops, tills, waiting] = await Promise.all([
    db.printer.findMany({ where: { ...scope, active: true }, select: { id: true, name: true, transport: true, lastStatus: true, lastError: true, lastSeenAt: true } }),
    db.printStation.findMany({ where: { ...scope, revokedAt: null }, select: { id: true, name: true, lastSeenAt: true } }),
    db.cloudDevice.findMany({ where: { ...scope, status: "ACTIVE" }, select: { id: true, name: true, lastSeenAt: true, expiresAt: true } }),
    db.terminal.findMany({ where: { ...scope, revokedAt: null }, select: { id: true, name: true, lastSeenAt: true } }),
    db.printJob.count({ where: { ...scope, status: "QUEUED", printer: { transport: "WINDOWS" }, createdAt: { lt: new Date(now.getTime() - WAITING_JOB_MS) } } }),
  ]);
  const iso = (d: Date | null) => d?.toISOString() ?? null;
  const rows: DeviceRow[] = [];

  for (const p of printers) {
    if (p.transport === "SIMULATED") {
      rows.push({ kind: "printer", id: p.id, name: p.name, state: "idle", lastSeenAt: iso(p.lastSeenAt), detail: "Simulated: nothing reaches paper" });
    } else if (p.lastStatus === "OFFLINE") {
      rows.push({ kind: "printer", id: p.id, name: p.name, state: "problem", lastSeenAt: iso(p.lastSeenAt), detail: p.lastError ? `Could not print: ${p.lastError}` : "Could not be reached" });
    } else {
      rows.push({ kind: "printer", id: p.id, name: p.name, state: p.lastSeenAt ? "ok" : "idle", lastSeenAt: iso(p.lastSeenAt), detail: p.lastSeenAt ? "Last print went through" : "No print yet" });
    }
  }

  const anyStationConnected = stations.some((s) => s.lastSeenAt && now.getTime() - s.lastSeenAt.getTime() <= STATION_CONNECTED_MS);
  for (const s of stations) {
    const connected = Boolean(s.lastSeenAt && now.getTime() - s.lastSeenAt.getTime() <= STATION_CONNECTED_MS);
    if (connected) rows.push({ kind: "print-station", id: s.id, name: s.name, state: "ok", lastSeenAt: iso(s.lastSeenAt), detail: "Connected" });
    else if (waiting > 0 && !anyStationConnected) rows.push({ kind: "print-station", id: s.id, name: s.name, state: "problem", lastSeenAt: iso(s.lastSeenAt), detail: `Not connected while ${waiting} print job${waiting === 1 ? " waits" : "s wait"}: open RESTORA on this counter computer` });
    else rows.push({ kind: "print-station", id: s.id, name: s.name, state: "idle", lastSeenAt: iso(s.lastSeenAt), detail: s.lastSeenAt ? "Not connected now" : "Never connected" });
  }

  for (const d of desktops) {
    const days = Math.floor((d.expiresAt.getTime() - now.getTime()) / 86_400_000);
    rows.push({ kind: "desktop", id: d.id, name: d.name, state: days < 7 ? "problem" : "idle", lastSeenAt: iso(d.lastSeenAt), detail: days < 7 ? `Its link to the cloud ends in ${Math.max(days, 0)} day${days === 1 ? "" : "s"}: pair it again` : d.lastSeenAt ? "Linked desktop" : "Linked, never synced" });
  }
  for (const t of tills) {
    rows.push({ kind: "till", id: t.id, name: t.name, state: "idle", lastSeenAt: iso(t.lastSeenAt), detail: t.lastSeenAt ? "Enrolled till (last staff PIN sign-in)" : "Enrolled till, not used yet" });
  }

  rows.sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.name.localeCompare(b.name));
  return { problems: rows.filter((r) => r.state === "problem").length, devices: rows };
}
