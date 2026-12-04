/**
 * Print stations (Option A, cloud-hosted restaurants): one credential per counter PC that lets it print the Windows-printer
 * jobs of ONE outlet. The Owner creates a station; its token is shown once and only its SHA-256 hash is stored.
 *
 * Rules:
 *  - Creating and revoking: org.manage (the Owner; Owner-only in RESTORA's roles). Every change is audited.
 *  - A station token resolves to exactly one (organization, outlet). Nothing else is granted: no other outlet's jobs,
 *    no other API.
 *  - A revoked station is refused from the next request.
 *  - Used by the print-agent endpoint only when the server runs with PRINT_STATIONS_ENABLED=1 (off by default).
 */
import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { type AccessContext, assertOutletAccess, ConflictError, NotFoundError, ValidationError } from "@/server/db/scope";
import { assertCan } from "@/server/auth/rbac";
import { writeAudit } from "@/server/audit/log";
import { defaultSeries } from "@/domain/gst";
import { type Client, runInTx } from "@/server/services/_workflow";

export const PRINT_STATIONS_FLAG = "PRINT_STATIONS_ENABLED";
export function printStationsEnabled(): boolean {
  return process.env[PRINT_STATIONS_FLAG] === "1";
}

/** SHA-256 of the token, hex. The token itself is never stored. */
export function hashStationToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

const createSchema = z.object({
  outletId: z.string().min(1).max(64),
  name: z.string().trim().min(2, "Give the counter a name, e.g. Counter till").max(60),
}).strict();

export type OfflineView = { enabled: boolean; series: string | null; lastSyncAt: string | null; pending: number; offlineSince: string | null };
export type PrintStationView = { id: string; outletId: string; name: string; createdAt: string; lastSeenAt: string | null; revoked: boolean; offline: OfflineView };
type StationRow = {
  id: string; outletId: string; name: string; createdAt: Date; lastSeenAt: Date | null; revokedAt: Date | null;
  offlineSeries?: string | null; offlineEnabledAt?: Date | null; offlineLastSyncAt?: Date | null; offlinePending?: number; offlineSince?: Date | null;
};
const view = (s: StationRow): PrintStationView => ({
  id: s.id, outletId: s.outletId, name: s.name, createdAt: s.createdAt.toISOString(), lastSeenAt: s.lastSeenAt?.toISOString() ?? null, revoked: s.revokedAt !== null,
  offline: {
    enabled: Boolean(s.offlineEnabledAt) && s.revokedAt === null, series: s.offlineSeries ?? null, lastSyncAt: s.offlineLastSyncAt?.toISOString() ?? null,
    pending: s.offlinePending ?? 0, offlineSince: s.offlineSince?.toISOString() ?? null,
  },
});

/** Create a station. Returns the token ONCE; it cannot be shown again. */
export async function createPrintStation(ctx: AccessContext, input: unknown, db: Client = prisma): Promise<{ station: PrintStationView; token: string }> {
  const d = createSchema.parse(input);
  assertOutletAccess(ctx, d.outletId);
  assertCan(ctx, "org.manage");
  const token = randomBytes(32).toString("hex");
  return runInTx(db, async (tx) => {
    const outlet = await tx.outlet.findFirst({ where: { id: d.outletId, organizationId: ctx.organizationId }, select: { id: true } });
    if (!outlet) throw new NotFoundError("Outlet not found");
    const dup = await tx.printStation.findFirst({ where: { outletId: d.outletId, name: d.name, organizationId: ctx.organizationId }, select: { id: true } });
    if (dup) throw new ConflictError(`A print station called "${d.name}" already exists at this outlet`);
    const s = await tx.printStation.create({
      data: { organizationId: ctx.organizationId, outletId: d.outletId, name: d.name, tokenHash: hashStationToken(token), createdById: ctx.userId === "system" ? null : ctx.userId },
    });
    await writeAudit(tx, ctx, { action: "CREATE", entityType: "PrintStation", entityId: s.id, outletId: d.outletId, after: { name: d.name } });
    return { station: view(s), token };
  });
}

/** Revoke a station: its token is refused from the next request. */
export async function revokePrintStation(ctx: AccessContext, id: string, db: Client = prisma): Promise<PrintStationView> {
  assertCan(ctx, "org.manage");
  return runInTx(db, async (tx) => {
    // tenant-scope: looked up and changed by its own id and the caller's organization together.
    const s = await tx.printStation.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!s) throw new NotFoundError("Print station not found");
    assertOutletAccess(ctx, s.outletId);
    if (s.revokedAt) return view(s);
    const r = await tx.printStation.updateMany({ where: { id, organizationId: ctx.organizationId, revokedAt: null }, data: { revokedAt: new Date() } });
    await writeAudit(tx, ctx, { action: "VOID", entityType: "PrintStation", entityId: id, outletId: s.outletId, before: { revoked: false }, after: { revoked: true, name: s.name } });
    return view({ ...s, revokedAt: r.count ? new Date() : s.revokedAt });
  });
}

// ---------------- rc.10 offline billing: the counter's own invoice series (docs/rc10-offline-billing-plan.md §3.1, §3.3) ----------------

/** A counter series: 1-4 capital letters or digits, like the outlet's own series (invoice numbers stay ≤ 16 characters). */
export const COUNTER_SERIES_RE = /^[A-Z0-9]{1,4}$/;
const offlineSchema = z.object({
  enabled: z.boolean(),
  series: z.string().trim().toUpperCase().regex(COUNTER_SERIES_RE, "Counter series: 1-4 capital letters or digits, e.g. CT1").optional(),
}).strict();

type SeriesTx = Pick<PrismaClient, "outlet" | "printStation" | "taxInvoice">;

/** The outlet's own invoice series, as invoicing uses it. */
async function outletSeries(tx: SeriesTx, organizationId: string, outletId: string): Promise<string> {
  const o = await tx.outlet.findFirst({ where: { id: outletId, organizationId }, select: { code: true, invoiceSeries: true } });
  if (!o) throw new NotFoundError("Outlet not found");
  return o.invoiceSeries || defaultSeries(o.code);
}

/** Whether any invoice or credit note of this outlet already carries `series` (a series is fixed once used). */
async function seriesUsed(tx: SeriesTx, organizationId: string, outletId: string, series: string): Promise<boolean> {
  const n = await tx.taxInvoice.count({ where: { organizationId, outletId, number: { startsWith: `${series}/` } } });
  return n > 0;
}

/** The first free CT<n> at this outlet: not another counter's, not the outlet's, not on any earlier invoice. */
export async function nextFreeCounterSeries(tx: SeriesTx, organizationId: string, outletId: string): Promise<string> {
  const own = await outletSeries(tx, organizationId, outletId);
  const taken = new Set((await tx.printStation.findMany({ where: { organizationId, outletId, offlineSeries: { not: null } }, select: { offlineSeries: true } })).map((r) => r.offlineSeries));
  for (let n = 1; n <= 99; n++) {
    const c = `CT${n}`;
    if (c !== own && !taken.has(c) && !(await seriesUsed(tx, organizationId, outletId, c))) return c;
  }
  throw new ConflictError("No free counter series CT1-CT99 at this outlet; type one");
}

/**
 * Turn offline billing on or off for a counter, and choose its invoice series (Owner). Turning it off keeps the series,
 * so a counter's numbering continues if it is turned on again. Every change is audited.
 */
export async function setStationOffline(ctx: AccessContext, id: string, input: unknown, db: Client = prisma): Promise<PrintStationView> {
  const d = offlineSchema.parse(input);
  assertCan(ctx, "org.manage");
  return runInTx(db, async (tx) => {
    // tenant-scope: by the station's own id and the caller's organization together.
    const s = await tx.printStation.findFirst({ where: { id, organizationId: ctx.organizationId } });
    if (!s) throw new NotFoundError("Print station not found");
    assertOutletAccess(ctx, s.outletId);
    if (s.revokedAt) throw new ConflictError("This counter's station was revoked; create a new one");
    const before = { enabled: Boolean(s.offlineEnabledAt), series: s.offlineSeries };
    if (!d.enabled) {
      // tenant-scope: the station was just loaded by its id and this organization (setStationOffline, above)
      const off = await tx.printStation.update({ where: { id: s.id }, data: { offlineEnabledAt: null } });
      await writeAudit(tx, ctx, { action: "UPDATE", entityType: "PrintStation", entityId: s.id, outletId: s.outletId, before, after: { enabled: false, series: s.offlineSeries } });
      return view(off);
    }
    const series = d.series ?? s.offlineSeries ?? (await nextFreeCounterSeries(tx, ctx.organizationId, s.outletId));
    if (series !== s.offlineSeries) {
      if (s.offlineSeries && (await seriesUsed(tx, ctx.organizationId, s.outletId, s.offlineSeries))) {
        throw new ConflictError(`Counter series ${s.offlineSeries} is already on invoices; it cannot be changed`);
      }
      if (series === (await outletSeries(tx, ctx.organizationId, s.outletId))) throw new ValidationError(`${series} is the outlet's own invoice series; choose another, e.g. CT1`);
      const other = await tx.printStation.findFirst({ where: { organizationId: ctx.organizationId, outletId: s.outletId, offlineSeries: series, id: { not: s.id } }, select: { name: true } });
      if (other) throw new ConflictError(`Counter series ${series} belongs to "${other.name}"`);
      if (await seriesUsed(tx, ctx.organizationId, s.outletId, series)) throw new ConflictError(`Earlier invoices at this outlet already use ${series}; choose another`);
    }
    // tenant-scope: the station was just loaded by its id and this organization (setStationOffline, above)
    const on = await tx.printStation.update({ where: { id: s.id }, data: { offlineSeries: series, offlineEnabledAt: s.offlineEnabledAt ?? new Date() } });
    await writeAudit(tx, ctx, { action: "UPDATE", entityType: "PrintStation", entityId: s.id, outletId: s.outletId, before, after: { enabled: true, series } });
    return view(on);
  });
}

/** Outlet edits call this: the outlet's series may never become one of its counters' series. */
export async function assertNotCounterSeries(tx: Pick<PrismaClient, "printStation">, organizationId: string, outletId: string, series: string): Promise<void> {
  const c = await tx.printStation.findFirst({ where: { organizationId, outletId, offlineSeries: series }, select: { name: true } });
  if (c) throw new ValidationError(`Invoice series ${series} is the offline series of counter "${c.name}"; choose another`);
}

/** The outlet's stations (never their tokens) and whether this server accepts station tokens at all. */
export async function listPrintStations(db: PrismaClient, ctx: AccessContext, input: { outletId?: unknown }): Promise<{ enabled: boolean; stations: PrintStationView[] }> {
  const { outletId } = z.object({ outletId: z.string().min(1).max(64) }).parse(input);
  assertOutletAccess(ctx, outletId);
  assertCan(ctx, "org.manage");
  const rows = await db.printStation.findMany({ where: { organizationId: ctx.organizationId, outletId }, orderBy: [{ revokedAt: "asc" }, { name: "asc" }] });
  return { enabled: printStationsEnabled(), stations: rows.map(view) };
}

/** Route guard: stations exist only on a server that accepts their tokens (PRINT_STATIONS_ENABLED=1). */
export function assertPrintStationsEnabled(): void {
  if (!printStationsEnabled()) throw new ValidationError("Print stations are for cloud-hosted restaurants. On a RESTORA Desktop counter, printing needs no station.");
}

export type StationScope = { stationId: string; organizationId: string; outletId: string };

/** Resolve a presented token to its station, or null (unknown, wrong length, or revoked). */
export async function authenticatePrintStation(token: string, db: PrismaClient = prisma): Promise<StationScope | null> {
  if (token.length !== 64 || !/^[0-9a-f]+$/.test(token)) return null;
  // tenant-scope: the token hash is the credential; it identifies exactly one station, which carries its own organization.
  const s = await db.printStation.findFirst({ where: { tokenHash: hashStationToken(token), revokedAt: null }, select: { id: true, organizationId: true, outletId: true } });
  return s ? { stationId: s.id, organizationId: s.organizationId, outletId: s.outletId } : null;
}

/** Record that a station polled (shown on the station list as "last seen"). */
export async function touchPrintStation(stationId: string, db: PrismaClient = prisma): Promise<void> {
  // tenant-scope: by the station's own id, taken from a token that was just authenticated.
  await db.printStation.updateMany({ where: { id: stationId }, data: { lastSeenAt: new Date() } });
}
