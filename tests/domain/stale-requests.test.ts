/**
 * Clearing unconfirmed guest table requests (reservations.expireStaleOnlineRequests): only never-confirmed ONLINE
 * requests whose time passed more than an hour ago are cancelled, with a reason and an audit row; everything else is
 * left to people; running it twice changes nothing more.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "@/server/db/client";
import { expireStaleOnlineRequests, STALE_REQUEST_GRACE_MS } from "@/server/services/reservations";

const RUN = Date.now().toString(36);
const NOW = new Date("2026-12-10T12:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
let orgId: string, outletId: string;
const ids: Record<string, string> = {};

async function make(label: string, data: { source: string | null; status: string; reservedAt: Date }) {
  ids[label] = (await prisma.reservation.create({ data: { organizationId: orgId, outletId, partySize: 2, guestName: label, ...data } })).id;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Stale Org ${RUN}` } })).id;
  outletId = (await prisma.outlet.create({ data: { organizationId: orgId, code: `SR${RUN}`.slice(0, 12), name: "Stale Central" } })).id;
  await make("old-online-booked", { source: "ONLINE", status: "BOOKED", reservedAt: ago(STALE_REQUEST_GRACE_MS + 60_000) });
  await make("recent-online-booked", { source: "ONLINE", status: "BOOKED", reservedAt: ago(STALE_REQUEST_GRACE_MS - 60_000) });
  await make("future-online-booked", { source: "ONLINE", status: "BOOKED", reservedAt: new Date(NOW.getTime() + 86_400_000) });
  await make("old-online-confirmed", { source: "ONLINE", status: "CONFIRMED", reservedAt: ago(3 * 3_600_000) });
  await make("old-phone-booked", { source: "PHONE", status: "BOOKED", reservedAt: ago(3 * 3_600_000) });
  await make("old-no-source", { source: null, status: "BOOKED", reservedAt: ago(3 * 3_600_000) });
});

const status = async (label: string) => (await prisma.reservation.findUniqueOrThrow({ where: { id: ids[label] } }));

describe("expire stale online requests", () => {
  it("cancels only an unconfirmed online request whose time passed more than an hour ago", async () => {
    const r = await expireStaleOnlineRequests(prisma, NOW);
    expect(r.expired).toBeGreaterThanOrEqual(1);
    const old = await status("old-online-booked");
    expect(old).toMatchObject({ status: "CANCELLED", cancelReason: "Not confirmed before the requested time" });
    expect(old.cancelledAt).not.toBeNull();
    for (const keep of ["recent-online-booked", "future-online-booked"]) expect((await status(keep)).status).toBe("BOOKED");
    expect((await status("old-online-confirmed")).status).toBe("CONFIRMED");
    expect((await status("old-phone-booked")).status).toBe("BOOKED");
    expect((await status("old-no-source")).status).toBe("BOOKED");
  });

  it("writes an audit row saying the system did it", async () => {
    const audit = await prisma.auditLog.findFirst({ where: { organizationId: orgId, entityType: "Reservation", entityId: ids["old-online-booked"] } });
    expect(audit).not.toBeNull();
    expect(JSON.stringify(audit!.after)).toContain("expiredBySystem");
  });

  it("running it again changes nothing more", async () => {
    const before = await prisma.auditLog.count({ where: { organizationId: orgId, entityType: "Reservation" } });
    await expireStaleOnlineRequests(prisma, NOW);
    expect(await prisma.auditLog.count({ where: { organizationId: orgId, entityType: "Reservation" } })).toBe(before);
  });
});
