/**
 * WS07 — shared-terminal staff PIN sign-in, through the REAL route handlers and database:
 *  - terminals are enrolled behind a password step-up and bind every PIN operation; revoking one ends its sessions;
 *  - PINs are stored only as user-bound bcrypt hashes, weak PINs are refused, the PIN never appears in audit rows;
 *  - switching opens a fresh session for the new person and kills the one the browser held (no privilege carry-over);
 *  - online guessing locks, then disables, a PIN; one uniform failure for every reason;
 *  - a PIN never satisfies a password step-up;
 *  - in-place approvals: one-shot, one record, one scope, approver re-checked at consumption, both people audited;
 *  - access loss (deactivation, last membership revoked) drops the PIN and its sessions;
 *  - an open order survives a switch and is visible to the next person per their permissions;
 *  - tenant isolation: a foreign user id, a foreign terminal list.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { resolveFromToken } from "@/server/auth/current-user";
import { prisma } from "@/server/db/client";
import { createSession, hashToken } from "@/server/auth/session";
import { hashPassword } from "@/server/auth/password";
import { buildAccessContext } from "@/server/auth/context";
import { SESSION_COOKIE, TERMINAL_COOKIE, PIN_APPROVAL_TTL_SECONDS } from "@/constants/auth";
import { consumePinApprovalTx, grantPinApproval, isWeakPin, PIN_FAILED_MESSAGE, resolveTerminal, verifyPinHash } from "@/server/auth/staffPin";
import { setUserActive, revokeMembership } from "@/server/services/staff";
import * as Pin from "@/app/api/auth/pin/[[...path]]/route";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import * as Payments from "@/app/api/payments/[[...path]]/route";
import { POST as reauthRoute } from "@/app/api/auth/reauth/route";

const RUN = Date.now().toString(36);
const PW = "Counter#Shift42";
let orgId: string, outletA: string, outletB: string, org2Id: string, outlet2: string;
let ownerId: string, managerId: string, cashier1Id: string, cashier2Id: string, kitchenId: string, cashierBId: string, owner2Id: string;

type Mod = Record<string, (req: NextRequest, c: { params: Promise<{ path?: string[] }> }) => Promise<Response>>;
type Opts = { token?: string; terminal?: string; body?: unknown; query?: Record<string, string>; headers?: Record<string, string> };

async function call(module: object, method: string, path: string, opts: Opts = {}) {
  const url = new URL(`http://localhost/api/x/${path}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  const cookies: string[] = [];
  if (opts.token) cookies.push(`${SESSION_COOKIE}=${opts.token}`);
  if (opts.terminal) cookies.push(`${TERMINAL_COOKIE}=${opts.terminal}`);
  const headers: Record<string, string> = { host: "localhost", "x-forwarded-for": `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`, ...opts.headers };
  if (cookies.length) headers.cookie = cookies.join("; ");
  const req = new NextRequest(url, { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await (module as unknown as Mod)[method](req, { params: Promise.resolve({ path: path ? path.split("/") : undefined }) });
  const setCookie = res.headers.get("set-cookie") ?? "";
  return { status: res.status, json: (await res.json()) as any, setCookie };
}
const cookieValue = (setCookie: string, name: string) => new RegExp(`(?:^|,\\s*)${name}=([^;]*)`).exec(setCookie)?.[1] ?? null;

async function reauth(token: string, scope: string, password = PW) {
  const res = await reauthRoute(new NextRequest("http://localhost/api/auth/reauth", { method: "POST", body: JSON.stringify({ password, scope }), headers: { host: "localhost", "x-forwarded-for": "10.9.250.1", cookie: `${SESSION_COOKIE}=${token}` } }));
  expect(res.status).toBe(200);
}
const login = async (userId: string) => (await createSession(prisma, userId)).token;
const sessionOf = (token: string) => prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } });
const audits = (action: string, entityId?: string) => prisma.auditLog.findMany({ where: { organizationId: orgId, action, ...(entityId ? { entityId } : {}) }, orderBy: { createdAt: "asc" } });

async function mkUser(org: string, tag: string, role: string, outletId: string | null) {
  const u = await prisma.user.create({ data: { organizationId: org, email: `${tag}-${RUN}@pin.test`, name: tag, passwordHash: await hashPassword(PW) } });
  await prisma.membership.create({ data: { organizationId: org, userId: u.id, outletId, role } });
  return u.id;
}

/** Owner enrols the calling browser as a terminal of `outletId` (password step-up first). Returns the terminal cookie. */
async function enrol(ownerToken: string, outletId: string, name = "Counter 1") {
  await reauth(ownerToken, "settings.manage");
  const r = await call(Pin, "POST", "terminals", { token: ownerToken, body: { outletId, name } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const cookie = cookieValue(r.setCookie, TERMINAL_COOKIE);
  expect(cookie).toBeTruthy();
  return { terminalId: r.json.data.terminal.id as string, cookie: cookie! };
}
async function setPin(userId: string, pin: string) {
  const token = await login(userId);
  const r = await call(Pin, "POST", "set", { token, body: { pin, password: PW } });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return token;
}
async function openOrder(token: string, outletId = outletA, unitPrice = 100) {
  const id = (await call(Orders, "POST", "", { token, body: { outletId, channel: "TAKEAWAY" } })).json.data.id as string;
  const it = await call(Orders, "POST", `${id}/items`, { token, body: { name: "Thali", qty: 1, unitPrice } });
  expect(it.status).toBe(200);
  return id;
}

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Pin Org ${RUN}` } })).id;
  outletA = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PA${RUN}`, name: "A" } })).id;
  outletB = (await prisma.outlet.create({ data: { organizationId: orgId, code: `PB${RUN}`, name: "B" } })).id;
  ownerId = await mkUser(orgId, "owner", "OWNER", null);
  managerId = await mkUser(orgId, "manager", "MANAGER", outletA);
  cashier1Id = await mkUser(orgId, "cashier1", "CASHIER", outletA);
  cashier2Id = await mkUser(orgId, "cashier2", "CASHIER", outletA);
  kitchenId = await mkUser(orgId, "kitchen", "KITCHEN", outletA);
  cashierBId = await mkUser(orgId, "cashierB", "CASHIER", outletB);
  org2Id = (await prisma.organization.create({ data: { name: `Pin Org2 ${RUN}` } })).id;
  outlet2 = (await prisma.outlet.create({ data: { organizationId: org2Id, code: `P2${RUN}`, name: "Z" } })).id;
  owner2Id = await mkUser(org2Id, "owner2", "OWNER", null);
});
afterAll(async () => { await prisma.$disconnect(); });

// ---------------------------------------------------------------------------------------------------------------

describe("PIN policy", () => {
  it("S-17 refuses one-digit PINs, runs and the common ones; accepts ordinary ones", () => {
    for (const weak of ["1234", "4321", "0000", "7777", "123456", "987654", "2580", "11111111"]) expect(isWeakPin(weak), weak).toBe(true);
    for (const ok of ["2468", "7391", "140592", "8020", "1357"]) expect(isWeakPin(ok), ok).toBe(false);
  });
});

describe("terminals", () => {
  it("S-01 enrolling needs a settings.manage step-up and outlet.manage; the browser gets an httpOnly cookie; only a hash is stored", async () => {
    const owner = await login(ownerId);
    const noReauth = await call(Pin, "POST", "terminals", { token: owner, body: { outletId: outletA, name: "Counter" } });
    expect(noReauth.status).toBe(403);
    expect(noReauth.json.error.code).toBe("ReauthRequiredError");
    const cashier = await login(cashier1Id);
    await reauth(cashier, "settings.manage");
    expect((await call(Pin, "POST", "terminals", { token: cashier, body: { outletId: outletA, name: "Counter" } })).status).toBe(403);
    const { terminalId, cookie } = await enrol(owner, outletA);
    const row = await prisma.terminal.findUniqueOrThrow({ where: { id: terminalId } });
    expect(row.tokenHash).toBe(hashToken(cookie));
    expect(row.tokenHash).not.toContain(cookie);
    expect((await audits("TERMINAL_ENROLLED", terminalId)).length).toBe(1);
    const who = await call(Pin, "GET", "terminal", { terminal: cookie });
    expect(who.json.data.terminal).toMatchObject({ id: terminalId, outletId: outletA, name: "Counter 1" });
    expect((await call(Pin, "GET", "terminal", {})).json.data.terminal).toBeNull();
  });

  it("S-16 another organization's owner neither lists nor revokes this organization's terminals", async () => {
    const owner = await login(ownerId);
    const { terminalId } = await enrol(owner, outletA, "Counter X");
    const owner2 = await login(owner2Id);
    const list = await call(Pin, "GET", "terminals", { token: owner2, query: { outletId: outletA } });
    expect(list.status).toBe(404); // the outlet is not theirs
    await reauth(owner2, "settings.manage");
    expect((await call(Pin, "POST", `terminals/${terminalId}/revoke`, { token: owner2 })).status).toBe(404);
    expect((await prisma.terminal.findUniqueOrThrow({ where: { id: terminalId } })).revokedAt).toBeNull();
  });
});

describe("setting a PIN", () => {
  it("S-02 needs the password, refuses weak PINs, stores a user-bound bcrypt hash and audits without the PIN", async () => {
    const token = await login(cashier1Id);
    expect((await call(Pin, "POST", "set", { token, body: { pin: "7391", password: "wrong" } })).status).toBe(422);
    expect((await call(Pin, "POST", "set", { token, body: { pin: "1234", password: PW } })).status).toBe(422);
    expect((await call(Pin, "POST", "set", { token, body: { pin: "12a4", password: PW } })).status).toBe(422);
    expect((await call(Pin, "POST", "set", { token, body: { pin: "739", password: PW } })).status).toBe(422);
    expect((await call(Pin, "POST", "set", { token, body: { pin: "7391", password: PW } })).status).toBe(200);
    const token2 = await login(cashier2Id);
    expect((await call(Pin, "POST", "set", { token: token2, body: { pin: "7391", password: PW } })).status).toBe(200);
    const [a, b] = await Promise.all([prisma.staffPin.findUniqueOrThrow({ where: { userId: cashier1Id } }), prisma.staffPin.findUniqueOrThrow({ where: { userId: cashier2Id } })]);
    expect(a.pinHash).toMatch(/^\$2[aby]\$10\$/);
    expect(a.pinHash).not.toBe(b.pinHash); // same PIN, different people, different hashes
    expect(await verifyPinHash(cashier1Id, "7391", a.pinHash)).toBe(true);
    expect(await verifyPinHash(cashier2Id, "7391", a.pinHash)).toBe(false); // the hash is bound to its user
    const rows = await audits("PIN_SET", cashier1Id);
    expect(rows.length).toBe(1);
    expect(JSON.stringify(rows[0])).not.toContain("7391");
  });
});

describe("switching at a terminal", () => {
  it("S-03 the lock screen lists only this outlet's staff with a usable PIN, by name and role, never by email", async () => {
    const owner = await login(ownerId);
    const { cookie } = await enrol(owner, outletA);
    await setPin(managerId, "8020");
    await setPin(ownerId, "140592");
    await setPin(cashierBId, "7391");
    const r = await call(Pin, "GET", "profiles", { terminal: cookie });
    expect(r.status).toBe(200);
    const ids = r.json.data.profiles.map((p: any) => p.id);
    expect(ids).toEqual(expect.arrayContaining([cashier1Id, cashier2Id, managerId, ownerId]));
    expect(ids).not.toContain(cashierBId); // other outlet
    expect(ids).not.toContain(kitchenId); // no PIN
    expect(JSON.stringify(r.json)).not.toContain("@pin.test");
    expect(r.json.data.profiles.find((p: any) => p.id === managerId).roles).toEqual(["MANAGER"]);
    expect((await call(Pin, "GET", "profiles", {})).status).toBe(401);
  });

  it("S-04 a correct PIN opens a PIN session bound to the terminal and ends the session the browser held", async () => {
    const owner = await login(ownerId);
    const { terminalId, cookie } = await enrol(owner, outletA);
    const previous = await login(cashier2Id);
    const r = await call(Pin, "POST", "switch", { terminal: cookie, token: previous, body: { userId: cashier1Id, pin: "7391" } });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(r.json.data.user).toEqual({ id: cashier1Id, name: "cashier1", organizationId: orgId });
    const newToken = cookieValue(r.setCookie, SESSION_COOKIE)!;
    expect(newToken).toBeTruthy();
    expect(r.setCookie).toMatch(/HttpOnly/i);
    const s = await sessionOf(newToken);
    expect(s).toMatchObject({ userId: cashier1Id, authMethod: "PIN", terminalId, revokedAt: null });
    expect((await sessionOf(previous)).revokedAt).not.toBeNull(); // the stale session is dead
    expect((await call(Orders, "GET", "", { token: previous, query: { outletId: outletA } })).status).toBe(401);
    expect((await call(Orders, "GET", "", { token: newToken, query: { outletId: outletA } })).status).toBe(200);
    const row = (await audits("PIN_LOGIN", s.id))[0];
    expect(row).toBeTruthy();
    expect(row.actorId).toBe(cashier1Id);
    expect(JSON.parse(row.after!)).toMatchObject({ terminalId, replacedSession: true });
    expect(JSON.stringify(row)).not.toContain("7391");
  });

  it("S-05 one uniform refusal: wrong PIN, no PIN, unknown person, other outlet's person, other organization's person, no terminal, revoked terminal", async () => {
    const owner = await login(ownerId);
    const { terminalId, cookie } = await enrol(owner, outletA);
    const cases: Array<[string, Opts]> = [
      ["wrong PIN", { terminal: cookie, body: { userId: cashier1Id, pin: "0001" } }],
      ["no PIN set", { terminal: cookie, body: { userId: kitchenId, pin: "7391" } }],
      ["unknown person", { terminal: cookie, body: { userId: "nobody", pin: "7391" } }],
      ["other outlet", { terminal: cookie, body: { userId: cashierBId, pin: "7391" } }],
      ["other organization", { terminal: cookie, body: { userId: owner2Id, pin: "7391" } }],
    ];
    for (const [label, opts] of cases) {
      const r = await call(Pin, "POST", "switch", opts);
      expect(r.status, label).toBe(401);
      expect(r.json.error.message, label).toBe(PIN_FAILED_MESSAGE);
      expect(r.setCookie, label).not.toContain(SESSION_COOKIE);
    }
    expect((await call(Pin, "POST", "switch", { body: { userId: cashier1Id, pin: "7391" } })).status).toBe(401);
    await reauth(owner, "settings.manage");
    expect((await call(Pin, "POST", `terminals/${terminalId}/revoke`, { token: owner })).status).toBe(200);
    expect((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: cashier1Id, pin: "7391" } })).status).toBe(401);
    expect(await resolveTerminal(prisma, cookie)).toBeNull();
  });

  it("S-06 five wrong PINs lock the PIN (the right one is refused too); ten disable it; a manager's reset restores it", async () => {
    const victim = await mkUser(orgId, "victim", "CASHIER", outletA);
    await setPin(victim, "7391");
    const owner = await login(ownerId);
    const { cookie } = await enrol(owner, outletA);
    for (let i = 0; i < 5; i++) expect((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: victim, pin: "0002" } })).status).toBe(401);
    let pin = await prisma.staffPin.findUniqueOrThrow({ where: { userId: victim } });
    expect(pin.failedAttempts).toBe(5);
    expect(pin.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
    expect((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: victim, pin: "7391" } })).status).toBe(401); // locked: even the right PIN
    expect((await call(Pin, "GET", "profiles", { terminal: cookie })).json.data.profiles.find((p: any) => p.id === victim).locked).toBe(true);
    expect((await audits("PIN_LOCKED", victim)).length).toBe(1);
    // Lock over: more wrong PINs disable it.
    await prisma.staffPin.update({ where: { userId: victim }, data: { lockedUntil: new Date(Date.now() - 1000) } });
    for (let i = 0; i < 5; i++) expect((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: victim, pin: "0003" } })).status).toBe(401);
    pin = await prisma.staffPin.findUniqueOrThrow({ where: { userId: victim } });
    expect(pin.disabledAt).not.toBeNull();
    expect((await call(Pin, "GET", "profiles", { terminal: cookie })).json.data.profiles.map((p: any) => p.id)).not.toContain(victim);
    expect((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: victim, pin: "7391" } })).status).toBe(401);
    // Stage A (D2): PIN resets are the Owner's. A Manager is refused even after a fresh confirmation.
    const manager = await login(managerId);
    await reauth(manager, "staff.manage");
    expect((await call(Pin, "POST", "reset", { token: manager, body: { userId: victim, pin: "6150" } })).status).toBe(403);
    // Owner reset (step-up for staff.manage; the earlier settings.manage confirmation does not count) brings it back.
    expect((await call(Pin, "POST", "reset", { token: owner, body: { userId: victim, pin: "6150" } })).status).toBe(403);
    await reauth(owner, "staff.manage");
    expect((await call(Pin, "POST", "reset", { token: owner, body: { userId: victim, pin: "6150" } })).status).toBe(200);
    const r = await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: victim, pin: "6150" } });
    expect(r.status).toBe(200);
    expect((await prisma.staffPin.findUniqueOrThrow({ where: { userId: victim } })).failedAttempts).toBe(0);
  });

  it("S-13 only someone of a higher role resets or revokes a PIN; nobody resets their own this way", async () => {
    const manager = await login(managerId);
    await reauth(manager, "staff.manage");
    expect((await call(Pin, "POST", "reset", { token: manager, body: { userId: managerId, pin: "6150" } })).status).toBe(403);
    expect((await call(Pin, "POST", "reset", { token: manager, body: { userId: ownerId, pin: "6150" } })).status).toBe(403);
    const cashier = await login(cashier2Id);
    await reauth(cashier, "staff.manage");
    expect((await call(Pin, "POST", "reset", { token: cashier, body: { userId: cashier1Id, pin: "6150" } })).status).toBe(403); // same rank, no staff.manage
    const owner = await login(ownerId);
    await reauth(owner, "staff.manage");
    expect((await call(Pin, "POST", "reset", { token: owner, body: { userId: managerId, pin: "6150" } })).status).toBe(200);
    expect(await verifyPinHash(managerId, "6150", (await prisma.staffPin.findUniqueOrThrow({ where: { userId: managerId } })).pinHash)).toBe(true);
    await reauth(owner, "staff.manage");
    expect((await call(Pin, "POST", "reset", { token: owner, body: { userId: managerId, pin: "8020" } })).status).toBe(200); // back to the PIN the other tests use
    // Revoke (step-up) deletes the PIN and ends that person's PIN sessions.
    const extra = await mkUser(orgId, "extra", "CASHIER", outletA);
    await setPin(extra, "7391");
    const { cookie } = await enrol(owner, outletA);
    const sw = await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: extra, pin: "7391" } });
    const pinSession = cookieValue(sw.setCookie, SESSION_COOKIE)!;
    await reauth(owner, "staff.manage");
    const rv = await call(Pin, "POST", "revoke", { token: owner, body: { userId: extra } });
    expect(rv.status).toBe(200);
    expect(rv.json.data).toEqual({ revoked: true, sessionsEnded: 1 });
    expect(await prisma.staffPin.findUnique({ where: { userId: extra } })).toBeNull();
    expect((await sessionOf(pinSession)).revokedAt).not.toBeNull();
  });

  it("S-11 revoking a terminal (lost device) ends every PIN session opened from it and the terminal cookie stops working", async () => {
    const owner = await login(ownerId);
    const { terminalId, cookie } = await enrol(owner, outletA, "Lost tablet");
    const a = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: cashier1Id, pin: "7391" } })).setCookie, SESSION_COOKIE)!;
    const b = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, token: a, body: { userId: cashier2Id, pin: "7391" } })).setCookie, SESSION_COOKIE)!;
    expect((await sessionOf(a)).revokedAt).not.toBeNull(); // b replaced a (same browser)
    const ownerPw = await login(ownerId); // a password session is never touched by a terminal revoke
    await reauth(owner, "settings.manage");
    const r = await call(Pin, "POST", `terminals/${terminalId}/revoke`, { token: owner });
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({ revoked: true, sessionsEnded: 1 });
    expect((await sessionOf(b)).revokedAt).not.toBeNull();
    expect((await call(Orders, "GET", "", { token: b, query: { outletId: outletA } })).status).toBe(401);
    expect((await call(Orders, "GET", "", { token: ownerPw, query: { outletId: outletA } })).status).toBe(200);
    expect((await call(Pin, "GET", "profiles", { terminal: cookie })).status).toBe(401);
    expect((await audits("TERMINAL_REVOKED", terminalId)).length).toBe(1);
  });

  it("S-14 an order opened by one cashier survives the switch and is visible to the next person; the lock ends the session", async () => {
    const owner = await login(ownerId);
    const { cookie } = await enrol(owner, outletA);
    const c1 = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: cashier1Id, pin: "7391" } })).setCookie, SESSION_COOKIE)!;
    const orderId = await openOrder(c1);
    const m = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, token: c1, body: { userId: managerId, pin: "8020" } })).setCookie, SESSION_COOKIE)!;
    const seen = await call(Orders, "GET", orderId, { token: m });
    expect(seen.status).toBe(200);
    expect(seen.json.data.id).toBe(orderId);
    expect(seen.json.data.status).not.toBe("CANCELLED");
    const lock = await call(Pin, "POST", "lock", { token: m, terminal: cookie });
    expect(lock.status).toBe(200);
    expect(lock.json.data).toEqual({ locked: true });
    expect((await sessionOf(m)).revokedAt).not.toBeNull();
    expect((await call(Orders, "GET", orderId, { token: m })).status).toBe(401);
    expect((await audits("TERMINAL_LOCKED")).length).toBeGreaterThan(0);
    // The terminal is still enrolled: the lock screen can list profiles and sign the next person in.
    expect((await call(Pin, "GET", "profiles", { terminal: cookie })).status).toBe(200);
  });

  it("S-18 locking through the till route ends the session even if the browser keeps the cookie", async () => {
    const owner = await login(ownerId);
    const { cookie } = await enrol(owner, outletA);
    const c1 = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: cashier1Id, pin: "7391" } })).setCookie, SESSION_COOKIE)!;
    const orderId = await openOrder(c1);
    const lock = await call(Pin, "POST", "lock", { token: c1, terminal: cookie });
    expect(lock.status).toBe(200);
    expect(lock.json.data).toEqual({ locked: true });
    expect(lock.setCookie).toMatch(/Max-Age=0/i);
    expect(await resolveFromToken(c1)).toBeNull();
    expect((await call(Orders, "GET", orderId, { token: c1 })).status).toBe(401);
    expect((await call(Orders, "POST", `${orderId}/items`, { token: c1, body: { name: "Extra", qty: 1, unitPrice: 10 } })).status).toBe(401);
    const stale = new NextRequest("http://localhost/pos", { headers: { cookie: `${SESSION_COOKIE}=${c1}` } });
    expect(middleware(stale).headers.get("location")).toBeNull();
    const cleared = middleware(new NextRequest("http://localhost/pos"));
    expect(cleared.status).toBe(307);
    expect(cleared.headers.get("location")).toBe("http://localhost/login?next=%2Fpos");
    const again = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: cashier1Id, pin: "7391" } })).setCookie, SESSION_COOKIE)!;
    expect(await resolveFromToken(again)).not.toBeNull();
    expect((await call(Orders, "GET", orderId, { token: again })).status).toBe(200);
  });

  it("S-07 a PIN session never satisfies a password step-up: the refund route still demands the password", async () => {
    const owner = await login(ownerId);
    const { cookie } = await enrol(owner, outletA);
    const m = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: managerId, pin: "8020" } })).setCookie, SESSION_COOKIE)!;
    const orderId = await openOrder(m);
    const pay = (await call(Payments, "POST", "", { token: m, body: { orderId, method: "CASH", amount: 100 } })).json.data;
    expect((await call(Payments, "POST", `${pay.id}/verify`, { token: m })).status).toBe(200);
    const refund = await call(Payments, "POST", `${pay.id}/refund`, { token: m, body: { amount: 10, reason: "Guest complaint about the dish" } });
    expect(refund.status).toBe(403);
    expect(refund.json.error.code).toBe("ReauthRequiredError");
    // The password (not the PIN) still works from a PIN session.
    await reauth(m, "payment.refund");
    expect((await call(Payments, "POST", `${pay.id}/refund`, { token: m, body: { amount: 10, reason: "Guest complaint about the dish" } })).status).toBe(200);
  });
});

describe("in-place approvals", () => {
  it("S-08 a cashier's 10% discount is refused with a machine-readable limit; a manager's PIN approval lets exactly that discount through once, and the audit names both", async () => {
    const owner = await login(ownerId);
    const { terminalId, cookie } = await enrol(owner, outletA);
    const c1 = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: cashier1Id, pin: "7391" } })).setCookie, SESSION_COOKIE)!;
    const orderId = await openOrder(c1);
    const refused = await call(Orders, "POST", `${orderId}/discount`, { token: c1, body: { reason: "CUSTOMER_COMPLAINT", amount: 10 } });
    expect(refused.status).toBe(403);
    expect(refused.json.error.details).toMatchObject({ code: "DISCOUNT_LIMIT", discountPct: "10", limitPct: 5, approvalScope: "order.discount", targetId: orderId });
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).discount.toNumber()).toBe(0);
    // Wrong manager PIN: uniform refusal, counted against the manager's PIN.
    const bad = await call(Pin, "POST", "approve", { token: c1, terminal: cookie, body: { approverId: managerId, pin: "0004", scope: "order.discount", targetId: orderId } });
    expect(bad.status).toBe(401);
    expect(bad.json.error.message).toBe(PIN_FAILED_MESSAGE);
    expect((await prisma.staffPin.findUniqueOrThrow({ where: { userId: managerId } })).failedAttempts).toBe(1);
    // Right PIN: a one-shot token.
    const ok = await call(Pin, "POST", "approve", { token: c1, terminal: cookie, body: { approverId: managerId, pin: "8020", scope: "order.discount", targetId: orderId } });
    expect(ok.status, JSON.stringify(ok.json)).toBe(200);
    expect(ok.json.data.approver).toEqual({ id: managerId, name: "manager" });
    const token = ok.json.data.token as string;
    expect(token.length).toBeGreaterThan(30);
    expect((await prisma.pinApproval.findMany({ where: { targetId: orderId } }))[0].tokenHash).toBe(hashToken(token));
    // A token for THIS order does nothing for another order...
    const other = await openOrder(c1);
    expect((await call(Orders, "POST", `${other}/discount`, { token: c1, body: { reason: "CUSTOMER_COMPLAINT", amount: 10, approvalToken: token } })).status).toBe(403);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: other } })).discount.toNumber()).toBe(0);
    // ...and a stranger's session cannot spend it either.
    const c2 = await login(cashier2Id);
    expect((await call(Orders, "POST", `${orderId}/discount`, { token: c2, body: { reason: "CUSTOMER_COMPLAINT", amount: 10, approvalToken: token } })).status).toBe(403);
    // The requester applies the discount with it.
    const applied = await call(Orders, "POST", `${orderId}/discount`, { token: c1, body: { reason: "CUSTOMER_COMPLAINT", amount: 10, approvalToken: token } });
    expect(applied.status, JSON.stringify(applied.json)).toBe(200);
    expect(Number(applied.json.data.discount)).toBe(10);
    const audit = (await prisma.auditLog.findMany({ where: { entityType: "Order", entityId: orderId, action: "UPDATE" }, orderBy: { createdAt: "desc" } }))[0];
    expect(audit.actorId).toBe(cashier1Id);
    expect(JSON.parse(audit.after!).policy).toMatchObject({ discountPct: "10", limitPct: 5, approvedById: managerId, approverLimitPct: 20 });
    expect((await audits("PIN_APPROVAL_GRANTED")).some((r) => JSON.parse(r.after!).terminalId === terminalId && r.actorId === managerId)).toBe(true);
    expect((await audits("PIN_APPROVAL_USED")).some((r) => JSON.parse(r.after!).targetId === orderId)).toBe(true);
    // One-shot: the same token is spent.
    const again = await call(Orders, "POST", `${orderId}/discount`, { token: c1, body: { reason: "CUSTOMER_COMPLAINT", amount: 12, approvalToken: token } });
    expect(again.status).toBe(403);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).discount.toNumber()).toBe(10);
    // Lowering the discount needs no approval at all.
    expect((await call(Orders, "POST", `${orderId}/discount`, { token: c1, body: { reason: "CUSTOMER_COMPLAINT", amount: 4 } })).status).toBe(200);
  });

  it("S-09 refused approvals: yourself, an equal, someone without the permission, a manager whose own limit is too low, an expired token, a token from another terminal", async () => {
    const owner = await login(ownerId);
    const { cookie } = await enrol(owner, outletA);
    const c1 = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: cashier1Id, pin: "7391" } })).setCookie, SESSION_COOKIE)!;
    const orderId = await openOrder(c1);
    const ask = (approverId: string, pin: string) => call(Pin, "POST", "approve", { token: c1, terminal: cookie, body: { approverId, pin, scope: "order.discount", targetId: orderId } });
    expect((await ask(cashier1Id, "7391")).status).toBe(403); // yourself
    expect((await ask(cashier2Id, "7391")).status).toBe(403); // same rank
    await setPin(kitchenId, "7391");
    expect((await ask(kitchenId, "7391")).status).toBe(403); // no order.discount
    expect((await call(Pin, "POST", "approve", { token: c1, terminal: cookie, body: { approverId: managerId, pin: "8020", scope: "payment.refund", targetId: orderId } })).status).toBe(422); // not an approval scope
    expect((await call(Pin, "POST", "approve", { token: c1, body: { approverId: managerId, pin: "8020", scope: "order.discount", targetId: orderId } })).status).toBe(401); // no terminal
    expect((await audits("PIN_APPROVAL_FAILED")).length).toBeGreaterThanOrEqual(2); // the equal and the kitchen account (asking for yourself is refused before any PIN is checked)
    // The manager (20 %) approves, but the cashier then asks for 30 %: the approver's own limit is checked at consumption.
    const grant = await ask(managerId, "8020");
    expect(grant.status).toBe(200);
    const tooMuch = await call(Orders, "POST", `${orderId}/discount`, { token: c1, body: { reason: "CUSTOMER_COMPLAINT", amount: 30, approvalToken: grant.json.data.token } });
    expect(tooMuch.status).toBe(403);
    expect(tooMuch.json.error.message).toMatch(/approver's limit of 20%/);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).discount.toNumber()).toBe(0);
    // The failed attempt consumed the one-shot token (the transaction rolled back, so it is still unused): a second try at 10 % works.
    expect((await call(Orders, "POST", `${orderId}/discount`, { token: c1, body: { reason: "CUSTOMER_COMPLAINT", amount: 10, approvalToken: grant.json.data.token } })).status).toBe(200);
    // Expiry, checked at the service with an explicit clock.
    const terminal = (await resolveTerminal(prisma, cookie))!;
    const requester = await buildAccessContext(prisma, cashier1Id);
    const issuedAt = new Date();
    const g = await grantPinApproval(prisma, terminal, requester, { approverId: managerId, pin: "8020", scope: "order.discount", targetId: orderId }, {}, issuedAt);
    const late = new Date(issuedAt.getTime() + (PIN_APPROVAL_TTL_SECONDS + 1) * 1000);
    await expect(prisma.$transaction((tx) => consumePinApprovalTx(tx, { token: g.token, scope: "order.discount", targetId: orderId, outletId: outletA, requester }, late))).rejects.toThrow(/expired/);
    // The owner has no limit: an owner's approval covers 30 %.
    const ownerGrant = await ask(ownerId, "140592");
    expect(ownerGrant.status).toBe(200);
    const big = await call(Orders, "POST", `${orderId}/discount`, { token: c1, body: { reason: "CUSTOMER_COMPLAINT", amount: 30, approvalToken: ownerGrant.json.data.token } });
    expect(big.status, JSON.stringify(big.json)).toBe(200);
    expect(Number(big.json.data.discount)).toBe(30);
  });

  it("S-10 an approval from a manager who loses their role before it is used is refused", async () => {
    const tempManagerId = await mkUser(orgId, "tempmgr", "MANAGER", outletA);
    await setPin(tempManagerId, "8020");
    const owner = await login(ownerId);
    const { cookie } = await enrol(owner, outletA);
    const c1 = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: cashier1Id, pin: "7391" } })).setCookie, SESSION_COOKIE)!;
    const orderId = await openOrder(c1);
    const grant = await call(Pin, "POST", "approve", { token: c1, terminal: cookie, body: { approverId: tempManagerId, pin: "8020", scope: "order.discount", targetId: orderId } });
    expect(grant.status).toBe(200);
    const m = await prisma.membership.findFirstOrThrow({ where: { userId: tempManagerId, role: "MANAGER" } });
    await revokeMembership(await buildAccessContext(prisma, ownerId), m.id);
    expect(await prisma.staffPin.findUnique({ where: { userId: tempManagerId } })).toBeNull(); // the PIN went with the role
    const r = await call(Orders, "POST", `${orderId}/discount`, { token: c1, body: { reason: "CUSTOMER_COMPLAINT", amount: 10, approvalToken: grant.json.data.token } });
    expect(r.status).toBe(403);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).discount.toNumber()).toBe(0);
  });
});

describe("access loss", () => {
  it("S-12 deactivating a person deletes their PIN and ends their PIN sessions; reactivation does not revive the PIN", async () => {
    const leaver = await mkUser(orgId, "leaver", "CASHIER", outletA);
    await setPin(leaver, "7391");
    const owner = await login(ownerId);
    const { cookie } = await enrol(owner, outletA);
    const s = cookieValue((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: leaver, pin: "7391" } })).setCookie, SESSION_COOKIE)!;
    const ownerCtx = await buildAccessContext(prisma, ownerId);
    await setUserActive(ownerCtx, leaver, false);
    expect(await prisma.staffPin.findUnique({ where: { userId: leaver } })).toBeNull();
    expect((await sessionOf(s)).revokedAt).not.toBeNull();
    await setUserActive(ownerCtx, leaver, true);
    expect(await prisma.staffPin.findUnique({ where: { userId: leaver } })).toBeNull();
    expect((await call(Pin, "POST", "switch", { terminal: cookie, body: { userId: leaver, pin: "7391" } })).status).toBe(401);
  });
});
