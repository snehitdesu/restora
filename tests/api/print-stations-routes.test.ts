/**
 * Print stations over HTTP (Option A step 3): GET / POST /api/print/stations and POST /api/print/stations/:id/revoke.
 * Owner only (org.manage is Owner-only in RESTORA's roles), password re-confirmation for create and revoke, refused unless the server runs with
 * PRINT_STATIONS_ENABLED=1, token returned once and never listed, other organizations refused.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { createSession } from "@/server/auth/session";
import { hashPassword } from "@/server/auth/password";
import { SESSION_COOKIE } from "@/constants/auth";
import * as Print from "@/app/api/print/[[...path]]/route";
import { POST as reauthRoute } from "@/app/api/auth/reauth/route";
import { authenticatePrintStation } from "@/server/services/printStations";

const RUN = Date.now().toString(36);
const PW = "Stations#Pass123";
const flagBefore = process.env.PRINT_STATIONS_ENABLED;
let orgId: string, A: string, owner: string, admin: string, manager: string, foreignOwner: string;

type Mod = Record<string, (req: NextRequest, c: { params: Promise<{ path?: string[] }> }) => Promise<Response>>;
async function call(method: string, path: string, opts: { token?: string; body?: unknown; query?: Record<string, string> } = {}) {
  const url = new URL(`http://localhost/api/print/${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  const headers: Record<string, string> = { host: "localhost" };
  if (opts.token) headers.cookie = `${SESSION_COOKIE}=${opts.token}`;
  const req = new NextRequest(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await (Print as unknown as Mod)[method](req, { params: Promise.resolve({ path: path.split("/") }) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
async function session(org: string, role: string, outlet: string | null) {
  const u = await prisma.user.create({ data: { organizationId: org, email: `${role}-${RUN}-${Math.random().toString(36).slice(2, 7)}@stations.test`, name: role, passwordHash: await hashPassword(PW) } });
  await prisma.membership.create({ data: { organizationId: org, userId: u.id, outletId: outlet, role } });
  return (await createSession(prisma, u.id)).token;
}
async function reauth(token: string) {
  const req = new NextRequest("http://localhost/api/auth/reauth", { method: "POST", body: JSON.stringify({ password: PW, scope: "settings.manage" }), headers: { host: "localhost", "x-forwarded-for": `10.9.${Math.floor(Math.random() * 250)}.7`, cookie: `${SESSION_COOKIE}=${token}` } });
  return (await reauthRoute(req)).status;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Stations API ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PSA${RUN}`, name: "Counter outlet" } })).id;
  const foreignOrg = (await prisma.organization.create({ data: { name: `Stations foreign ${RUN}` } })).id;
  await prisma.outlet.create({ data: { organizationId: foreignOrg, code: `PSX${RUN}`, name: "Foreign" } });
  owner = await session(orgId, "OWNER", null);
  admin = await session(orgId, "ADMIN", null);
  manager = await session(orgId, "MANAGER", A);
  foreignOwner = await session(foreignOrg, "OWNER", null);
});
afterEach(() => {
  if (flagBefore === undefined) delete process.env.PRINT_STATIONS_ENABLED;
  else process.env.PRINT_STATIONS_ENABLED = flagBefore;
});
afterAll(async () => { await prisma.$disconnect(); });

describe("print stations over HTTP", () => {
  it("no session 401; a manager 403; the Owner lists, and sees whether stations are enabled", async () => {
    expect((await call("GET", "stations", { query: { outletId: A } })).status).toBe(401);
    expect((await call("GET", "stations", { token: manager, query: { outletId: A } })).status).toBe(403);
    delete process.env.PRINT_STATIONS_ENABLED;
    const off = await call("GET", "stations", { token: owner, query: { outletId: A } });
    expect(off.status).toBe(200);
    expect(off.json.data).toEqual({ enabled: false, stations: [] });
  });

  it("creating needs the password again, and is refused on a server without stations", async () => {
    delete process.env.PRINT_STATIONS_ENABLED;
    const first = await call("POST", "stations", { token: owner, body: { outletId: A, name: "Counter till" } });
    expect([first.status, first.json.error.code]).toEqual([403, "ReauthRequiredError"]);
    expect(await reauth(owner)).toBe(200);
    const refused = await call("POST", "stations", { token: owner, body: { outletId: A, name: "Counter till" } });
    expect(refused.status).toBe(422);
    expect(refused.json.error.message).toMatch(/cloud-hosted/);
  });

  it("with stations enabled: an Admin may not create one (Owner only); the Owner gets the token once, it works, it is never listed", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    expect(await reauth(admin)).toBe(200);
    expect((await call("POST", "stations", { token: admin, body: { outletId: A, name: "Admin try" } })).status).toBe(403);
    expect(await reauth(owner)).toBe(200);
    const made = await call("POST", "stations", { token: owner, body: { outletId: A, name: "Bar counter" } });
    expect(made.status, JSON.stringify(made.json)).toBe(200);
    const token = made.json.data.token as string;
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(await authenticatePrintStation(token)).toMatchObject({ outletId: A });
    const list = await call("GET", "stations", { token: owner, query: { outletId: A } });
    expect(list.json.data.enabled).toBe(true);
    expect(list.json.data.stations.map((s: { name: string }) => s.name)).toContain("Bar counter");
    expect(JSON.stringify(list.json)).not.toContain(token);
  });

  it("revoking needs the password again and stops the token at once; a manager cannot revoke", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    expect(await reauth(owner)).toBe(200);
    const made = await call("POST", "stations", { token: owner, body: { outletId: A, name: "Old laptop" } });
    const { station, token } = made.json.data;
    expect((await call("POST", `stations/${station.id}/revoke`, { token: manager, body: {} })).status).toBe(403);
    const revoked = await call("POST", `stations/${station.id}/revoke`, { token: owner, body: {} });
    expect(revoked.status).toBe(200);
    expect(revoked.json.data.revoked).toBe(true);
    expect(await authenticatePrintStation(token)).toBeNull();
  });

  it("another organization neither sees nor revokes these stations", async () => {
    process.env.PRINT_STATIONS_ENABLED = "1";
    expect([403, 404]).toContain((await call("GET", "stations", { token: foreignOwner, query: { outletId: A } })).status);
    const any = await prisma.printStation.findFirstOrThrow({ where: { organizationId: orgId, revokedAt: null } });
    expect(await reauth(foreignOwner)).toBe(200);
    expect([403, 404]).toContain((await call("POST", `stations/${any.id}/revoke`, { token: foreignOwner, body: {} })).status);
    expect((await prisma.printStation.findUniqueOrThrow({ where: { id: any.id } })).revokedAt).toBeNull();
  });

  it("capabilities: staff who see printers learn who prints Windows printers here", async () => {
    delete process.env.PRINT_STATIONS_ENABLED;
    expect((await call("GET", "capabilities", { query: { outletId: A } })).status).toBe(401);
    expect((await call("GET", "capabilities", { token: manager, query: { outletId: A } })).json.data).toEqual({ windowsPrinters: "none" });
    process.env.PRINT_STATIONS_ENABLED = "1";
    expect((await call("GET", "capabilities", { token: owner, query: { outletId: A } })).json.data).toEqual({ windowsPrinters: "print-station" });
    expect([403, 404]).toContain((await call("GET", "capabilities", { token: foreignOwner, query: { outletId: A } })).status);
  });
});

