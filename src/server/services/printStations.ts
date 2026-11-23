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

export type PrintStationView = { id: string; outletId: string; name: string; createdAt: string; lastSeenAt: string | null; revoked: boolean };
const view = (s: { id: string; outletId: string; name: string; createdAt: Date; lastSeenAt: Date | null; revokedAt: Date | null }): PrintStationView => ({
  id: s.id, outletId: s.outletId, name: s.name, createdAt: s.createdAt.toISOString(), lastSeenAt: s.lastSeenAt?.toISOString() ?? null, revoked: s.revokedAt !== null,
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
