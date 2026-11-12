/**
 * One restaurant, many devices: an account is never tied to a device, and a
 * device never owns the restaurant. Through the REAL route handlers:
 *
 *  - the same Owner signs in on several devices at once; every sign-in is its
 *    own session and none ends another;
 *  - every device sees the same organization and the same data: what one
 *    writes, the others read (outlet settings, orders, kitchen tickets, takings);
 *  - signing out one device ends that device only;
 *  - deactivating a person ends every one of their devices at once, and a
 *    password change ends every other device;
 *  - a session of another organization reaches none of it;
 *  - sign-in attempts stay rate limited however many devices there are.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { NextRequest } from "next/server";

// The sign-in route sets its cookie through next/headers, which needs Next's request scope; calling the
// handler directly has none. Each "device" is its own cookie jar, selected before the call.
const jar = vi.hoisted(() => ({ current: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    // Sign-out clears the cookie by setting it empty with maxAge 0: the browser drops it.
    set: (name: string, value: string) => void (value ? jar.current.set(name, value) : jar.current.delete(name)),
    get: (name: string) => (jar.current.has(name) ? { name, value: jar.current.get(name)! } : undefined),
  }),
}));

import { prisma } from "@/server/db/client";
import { hashPassword } from "@/server/auth/password";
import { hashToken, validateToken } from "@/server/auth/session";
import { SESSION_COOKIE } from "@/constants/auth";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";
import { POST as reauthRoute } from "@/app/api/auth/reauth/route";
import { POST as changeRoute } from "@/app/api/auth/password/change/route";
import { RATE_POLICIES, resetRateLimitStoreForTests } from "@/server/api/rateLimit";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import * as Payments from "@/app/api/payments/[[...path]]/route";
import * as Kitchen from "@/app/api/kitchen/[[...path]]/route";
import * as Finance from "@/app/api/finance/[[...path]]/route";
import * as Master from "@/app/api/master/[[...path]]/route";
import * as Staff from "@/app/api/staff/[[...path]]/route";

const RUN = Date.now().toString(36);
const PW = "Tandoor!Night77";
const NEW_PW = "Monsoon$Biryani42";

type Device = { name: string; ip: string; userAgent: string; cookies: Map<string, string> };
let n = 0;
const device = (name: string, userAgent: string): Device => ({ name, userAgent, ip: `10.7.${++n}.${10 + n}`, cookies: new Map() });
const tokenOf = (d: Device) => d.cookies.get(SESSION_COOKIE);

function request(d: Device, path: string, method: string, body?: unknown) {
  const token = tokenOf(d);
  return new NextRequest(`http://localhost${path}`, {
    method,
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: { host: "localhost", origin: "http://localhost", "x-forwarded-for": d.ip, "user-agent": d.userAgent, ...(token ? { cookie: `${SESSION_COOKIE}=${token}` } : {}) },
  });
}
async function signIn(d: Device, email: string, password = PW) {
  jar.current = d.cookies;
  const res = await loginRoute(request(d, "/api/auth/login", "POST", { email, password }));
  return { status: res.status, json: (await res.json()) as any };
}
async function signOut(d: Device) {
  jar.current = d.cookies;
  return (await logoutRoute(request(d, "/api/auth/logout", "POST", {}))).status;
}
type Mod = Record<string, (req: NextRequest, c: { params: Promise<{ path?: string[] }> }) => Promise<Response>>;
async function call(d: Device, module: object, method: string, path: string, opts: { body?: unknown; query?: Record<string, string> } = {}) {
  jar.current = d.cookies;
  const qs = new URLSearchParams(opts.query ?? {}).toString();
  const req = request(d, `/api/x/${path}${qs ? `?${qs}` : ""}`, method, opts.body);
  const res = await (module as unknown as Mod)[method](req, { params: Promise.resolve({ path: path ? path.split("/") : undefined }) });
  return { status: res.status, json: (await res.json()) as any };
}
async function stepUp(d: Device, scope: string, password = PW) {
  jar.current = d.cookies;
  return (await reauthRoute(request(d, "/api/auth/reauth", "POST", { password, scope }))).status;
}
const live = async (d: Device) => (await validateToken(prisma, tokenOf(d))) !== null;
const sessionRow = (d: Device) => prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(tokenOf(d)!) } });

let orgId: string, outletA: string, org2Id: string, outletZ: string;
const mail = (tag: string) => `${tag}-${RUN}@devices.test`;
async function mkUser(org: string, tag: string, role: string, outletId: string | null) {
  const u = await prisma.user.create({ data: { organizationId: org, email: mail(tag), name: tag, passwordHash: await hashPassword(PW) } });
  await prisma.membership.create({ data: { organizationId: org, userId: u.id, outletId, role } });
  return u.id;
}

const pc = device("Owner Windows PC", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130");
const mac = device("Owner MacBook", "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) Safari/605.1.15");
const phone = device("Owner Android phone", "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130 Mobile");
const iphone = device("Owner iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) Safari/604.1");
const till = device("Cashier till", "Mozilla/5.0 (Windows NT 10.0) Chrome/130");
const tablet = device("Cashier tablet", "Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) Safari/604.1");
const kds = device("Kitchen screen", "Mozilla/5.0 (Linux; Android 13; Tab) Chrome/130");
const stranger = device("Another restaurant's laptop", "Mozilla/5.0 (X11; Linux x86_64) Firefox/131");

beforeAll(async () => {
  resetRateLimitStoreForTests();
  orgId = (await prisma.organization.create({ data: { name: `Devices Org ${RUN}` } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `DA${RUN}`, name: "Main" } })).id;
  await mkUser(orgId, "owner", "OWNER", null);
  await mkUser(orgId, "cashier", "CASHIER", outletA);
  await mkUser(orgId, "kitchen", "KITCHEN", outletA);
  org2Id = (await prisma.organization.create({ data: { name: `Devices Other ${RUN}` } })).id;
  outletZ = (await prisma.outlet.create({ data: { organizationId: org2Id, code: `DZ${RUN}`, name: "Elsewhere" } })).id;
  await mkUser(org2Id, "stranger", "OWNER", null);
}, 60000);
afterAll(async () => { await prisma.$disconnect(); });

describe("the same Owner on several devices at once", () => {
  it("each device gets its own session; a later sign-in ends none of the earlier ones", async () => {
    for (const d of [pc, mac, phone, iphone]) {
      const r = await signIn(d, mail("owner"));
      expect(r.status, d.name).toBe(200);
      expect(r.json.data.user.organizationId).toBe(orgId);
    }
    const tokens = [pc, mac, phone, iphone].map(tokenOf);
    expect(new Set(tokens).size).toBe(4);
    for (const d of [pc, mac, phone, iphone]) expect(await live(d), d.name).toBe(true);
    const rows = await Promise.all([pc, mac, phone, iphone].map(sessionRow));
    expect(new Set(rows.map((r) => r.userId)).size).toBe(1);
    expect(new Set(rows.map((r) => r.id)).size).toBe(4);
    // A session records where it was opened; it is not bound to that device (nothing compares them later).
    expect(rows.map((r) => r.userAgent)).toEqual([pc, mac, phone, iphone].map((d) => d.userAgent));
    // No second account and no second restaurant came out of signing in four times.
    expect(await prisma.user.count({ where: { email: mail("owner") } })).toBe(1);
    expect(await prisma.organization.count({ where: { name: `Devices Org ${RUN}` } })).toBe(1);
  });

  it("every device reads the same organization and outlets", async () => {
    const seen = [];
    for (const d of [pc, mac, phone, iphone]) {
      const r = await call(d, Master, "GET", "outlets");
      expect(r.status, d.name).toBe(200);
      seen.push((r.json.data as Array<{ id: string }>).map((o) => o.id).sort());
    }
    expect(seen.every((s) => JSON.stringify(s) === JSON.stringify([outletA]))).toBe(true);
  });

  it("a settings change made on one device is what the others read", async () => {
    expect(await stepUp(pc, "settings.manage")).toBe(200);
    const renamed = await call(pc, Master, "PATCH", `outlets/${outletA}`, { body: { name: "Main Dining" } });
    expect(renamed.status, JSON.stringify(renamed.json.error)).toBe(200);
    for (const d of [mac, phone, iphone]) {
      const r = await call(d, Master, "GET", "outlets");
      expect((r.json.data as Array<{ id: string; name: string }>).find((o) => o.id === outletA)?.name, d.name).toBe("Main Dining");
    }
    // The step-up grant belongs to the session that earned it, not to the account: the phone has none.
    expect((await call(phone, Master, "PATCH", `outlets/${outletA}`, { body: { name: "From the phone" } })).status).toBe(403);
  });
});

describe("staff on their own devices share the restaurant's data", () => {
  let orderId = "";
  it("the cashier's order reaches the kitchen screen and the owner's phone", async () => {
    expect((await signIn(till, mail("cashier"))).status).toBe(200);
    expect((await signIn(kds, mail("kitchen"))).status).toBe(200);
    const created = await call(till, Orders, "POST", "", { body: { outletId: outletA, channel: "TAKEAWAY" } });
    expect(created.json.ok, JSON.stringify(created.json.error)).toBe(true);
    orderId = created.json.data.id;
    expect((await call(till, Orders, "POST", `${orderId}/items`, { body: { name: "Masala Dosa", qty: 2, unitPrice: 120 } })).json.ok).toBe(true);
    const sent = await call(till, Orders, "POST", `${orderId}/submit`, { body: {} });
    expect(sent.json.ok, JSON.stringify(sent.json.error)).toBe(true);

    const tickets = await call(kds, Kitchen, "GET", "kots", { query: { outletId: outletA } });
    expect(tickets.status).toBe(200);
    const ticket = (tickets.json.data as Array<{ id: string; orderId: string; status: string }>).find((k) => k.orderId === orderId);
    expect(ticket, "the kitchen screen shows the cashier's ticket").toBeTruthy();

    // The kitchen moves the ticket; the owner's phone and the till see the new state.
    const moved = await call(kds, Kitchen, "POST", `kots/${ticket!.id}/status`, { body: { status: "ACCEPTED" } });
    expect(moved.status, JSON.stringify(moved.json.error)).toBe(200);
    const onPhone = await call(phone, Kitchen, "GET", "kots", { query: { outletId: outletA } });
    expect((onPhone.json.data as Array<{ id: string; status: string }>).find((k) => k.id === ticket!.id)?.status).toBe("ACCEPTED");
    // The cashier has no kitchen board (no kot.view on any device) but sees the ticket's state on the order.
    expect((await call(till, Kitchen, "GET", "kots", { query: { outletId: outletA } })).status).toBe(403);
    const onTill = await call(till, Orders, "GET", orderId);
    expect((onTill.json.data.kots as Array<{ id: string; status: string }>).find((k) => k.id === ticket!.id)?.status).toBe("ACCEPTED");
    const onMac = await call(mac, Orders, "GET", orderId);
    expect(onMac.status).toBe(200);
    expect(onMac.json.data.items.map((i: { name: string }) => i.name)).toEqual(["Masala Dosa"]);
  });

  it("the settled order is in the takings every authorized device reads", async () => {
    const pay = await call(till, Payments, "POST", "", { body: { orderId, method: "CASH", amount: 240 } });
    expect(pay.json.ok, JSON.stringify(pay.json.error)).toBe(true);
    const verified = await call(till, Payments, "POST", `${pay.json.data.id}/verify`);
    expect(verified.json.data.orderSettled).toBe(true);
    const views = [];
    for (const d of [pc, iphone]) {
      const r = await call(d, Finance, "GET", "payments", { query: { outletId: outletA } });
      expect(r.status, d.name).toBe(200);
      views.push(JSON.stringify(r.json.data));
      expect(JSON.stringify(r.json.data)).toContain(pay.json.data.id);
    }
    expect(views[0]).toBe(views[1]);
    // The kitchen role has no finance permission on any device.
    expect((await call(kds, Finance, "GET", "payments", { query: { outletId: outletA } })).status).toBe(403);
  });

  it("the same cashier on a second device is a second session with the same, not wider, permissions", async () => {
    expect((await signIn(tablet, mail("cashier"))).status).toBe(200);
    expect(await live(till)).toBe(true);
    expect((await call(tablet, Orders, "GET", orderId)).status).toBe(200);
    expect((await call(tablet, Staff, "POST", "", { body: { name: "X", email: mail("nobody"), role: "CASHIER", outletId: outletA } })).status).toBe(403);
  });
});

describe("another organization's device reaches nothing", () => {
  it("is refused the organization's outlet, orders, tickets and takings", async () => {
    expect((await signIn(stranger, mail("stranger"))).status).toBe(200);
    const outlets = await call(stranger, Master, "GET", "outlets");
    expect((outlets.json.data as Array<{ id: string }>).map((o) => o.id)).toEqual([outletZ]);
    for (const r of [
      await call(stranger, Orders, "GET", "", { query: { outletId: outletA } }),
      await call(stranger, Kitchen, "GET", "kots", { query: { outletId: outletA } }),
      await call(stranger, Finance, "GET", "payments", { query: { outletId: outletA } }),
      await call(stranger, Orders, "POST", "", { body: { outletId: outletA, channel: "TAKEAWAY" } }),
    ]) expect([403, 404]).toContain(r.status);
  });
});

describe("ending sessions", () => {
  it("signing out one device ends that device only", async () => {
    const macToken = tokenOf(mac)!;
    expect(await signOut(mac)).toBe(200);
    expect(await validateToken(prisma, macToken)).toBeNull();
    expect(tokenOf(mac)).toBeUndefined();
    for (const d of [pc, phone, iphone]) expect(await live(d), d.name).toBe(true);
    expect((await call(pc, Master, "GET", "outlets")).status).toBe(200);
    // The signed-out cookie, replayed from anywhere, is refused.
    mac.cookies.set(SESSION_COOKIE, macToken);
    expect((await call(mac, Master, "GET", "outlets")).status).toBe(401);
  });

  it("a password change on one device signs out every other device of that account, and only that account", async () => {
    expect((await signIn(mac, mail("owner"))).status).toBe(200);
    jar.current = pc.cookies;
    const res = await changeRoute(request(pc, "/api/auth/password/change", "POST", { currentPassword: PW, newPassword: NEW_PW }));
    expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
    expect(await live(pc)).toBe(true);
    for (const d of [mac, phone, iphone]) expect(await live(d), d.name).toBe(false);
    for (const d of [till, tablet, kds]) expect(await live(d), d.name).toBe(true);
    // The other devices sign in again with the new password; the old one is refused.
    expect((await signIn(phone, mail("owner"), PW)).status).toBe(401);
    expect((await signIn(phone, mail("owner"), NEW_PW)).status).toBe(200);
  });

  it("deactivating a person ends every one of their devices at once", async () => {
    const cashier = await prisma.user.findUniqueOrThrow({ where: { email: mail("cashier") } });
    expect(await live(till)).toBe(true);
    expect(await live(tablet)).toBe(true);
    expect(await stepUp(pc, "staff.manage", NEW_PW)).toBe(200);
    const off = await call(pc, Staff, "POST", `users/${cashier.id}/active`, { body: { active: false } });
    expect(off.status, JSON.stringify(off.json.error)).toBe(200);
    expect(await live(till)).toBe(false);
    expect(await live(tablet)).toBe(false);
    expect((await call(till, Orders, "GET", "", { query: { outletId: outletA } })).status).toBe(401);
    expect((await signIn(till, mail("cashier"))).status).toBe(401);
    // Nobody else was signed out.
    expect(await live(pc)).toBe(true);
    expect(await live(kds)).toBe(true);
  });
});

describe("more devices do not mean more guesses", () => {
  it("wrong passwords for one account are limited across every device and address", async () => {
    resetRateLimitStoreForTests();
    const statuses: number[] = [];
    for (let i = 0; i < RATE_POLICIES.loginPerEmail.limit + 2; i++) {
      statuses.push((await signIn(device(`guess ${i}`, "curl/8"), mail("kitchen"), "Wrong#Guess999")).status);
    }
    expect(statuses.slice(0, RATE_POLICIES.loginPerEmail.limit).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
    // The kitchen screen that was already signed in keeps working: throttling sign-in never ends a session.
    expect(await live(kds)).toBe(true);
    resetRateLimitStoreForTests();
  });
});
