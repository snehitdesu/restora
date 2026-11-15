/**
 * Customer token settings and release over HTTP (ORDER_TOKEN_NUMBERING_SPECIFICATION.md §8): outlet.manage reads and
 * changes the numbering, a shrink below held numbers is a 409 until confirmed, order.cancel releases one order's
 * token, other roles and other restaurants are refused.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { createSession } from "@/server/auth/session";
import { hashPassword } from "@/server/auth/password";
import { SESSION_COOKIE } from "@/constants/auth";
import { systemContext } from "@/server/auth/context";
import { placeOrder } from "@/server/services/orders";
import * as Master from "@/app/api/master/[[...path]]/route";
import * as Orders from "@/app/api/orders/[[...path]]/route";

const RUN = Date.now().toString(36);
let orgId: string, A: string, dish: string;
let manager: string, kitchen: string, foreign: string;

type Mod = Record<string, (req: NextRequest, c: { params: Promise<{ path?: string[] }> }) => Promise<Response>>;
async function call(module: object, method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { host: "localhost", "content-type": "application/json" };
  if (opts.token) headers.cookie = `${SESSION_COOKIE}=${opts.token}`;
  const req = new NextRequest(new URL(`http://localhost/api/x/${path}`), { method, headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body) });
  const res = await (module as unknown as Mod)[method](req, { params: Promise.resolve({ path: path.split("/") }) });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json };
}
async function session(org: string, role: string, outlet: string | null) {
  const u = await prisma.user.create({ data: { organizationId: org, email: `${role}-${RUN}-${Math.random().toString(36).slice(2, 6)}@tok.test`, name: role, passwordHash: await hashPassword("Token#Pass123") } });
  await prisma.membership.create({ data: { organizationId: org, userId: u.id, outletId: outlet, role } });
  return (await createSession(prisma, u.id)).token;
}
const send = () => placeOrder(systemContext(orgId, [A]), { outletId: A, channel: "TAKEAWAY", submit: true, items: [{ menuItemId: dish, qty: 1 }] } as Parameters<typeof placeOrder>[1]);

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Tok API ${RUN}`, timezone: "Asia/Kolkata" } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `TK${RUN}`, name: "TK", timezone: "Asia/Kolkata" } })).id;
  dish = (await prisma.menuItem.create({ data: { organizationId: orgId, name: `Poha ${RUN}`, price: 40, taxPct: 5, station: "KITCHEN" } })).id;
  manager = await session(orgId, "MANAGER", A);
  kitchen = await session(orgId, "KITCHEN", A);
  foreign = await session((await prisma.organization.create({ data: { name: `Tok API other ${RUN}` } })).id, "OWNER", null);
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("token settings routes", () => {
  it("a manager reads the cyclic 1–30 default and changes the range; kitchen staff and other restaurants cannot", async () => {
    const get = await call(Master, "GET", `outlets/${A}/tokens`, { token: manager });
    expect(get.status).toBe(200);
    expect(get.json.data).toMatchObject({ mode: "CYCLIC", range: { min: 1, max: 30 }, next: 1, presets: [{ min: 1, max: 20 }, { min: 1, max: 30 }, { min: 1, max: 50 }] });
    expect((await call(Master, "GET", `outlets/${A}/tokens`, { token: kitchen })).status).toBe(403);
    expect([403, 404]).toContain((await call(Master, "GET", `outlets/${A}/tokens`, { token: foreign })).status);
    expect((await call(Master, "PATCH", `outlets/${A}/tokens`, { token: kitchen, body: { mode: "CYCLIC", min: 1, max: 20 } })).status).toBe(403);

    const set = await call(Master, "PATCH", `outlets/${A}/tokens`, { token: manager, body: { mode: "CYCLIC", min: 20, max: 30 } });
    expect(set.status).toBe(200);
    expect(set.json.data).toMatchObject({ mode: "CYCLIC", range: { min: 20, max: 30 }, next: 20 });
    expect((await call(Master, "PATCH", `outlets/${A}/tokens`, { token: manager, body: { mode: "CYCLIC", min: 9, max: 3 } })).status).toBe(422);
  });

  it("a shrink below a held number is a 409 until confirmed; the held list shows the order; release by order.cancel", async () => {
    const o = await send(); // token 20
    const shrink = await call(Master, "PATCH", `outlets/${A}/tokens`, { token: manager, body: { mode: "CYCLIC", min: 1, max: 10 } });
    expect(shrink.status).toBe(409);
    expect(shrink.json.error.message).toMatch(/20 are in use outside 1–10/);
    const ok = await call(Master, "PATCH", `outlets/${A}/tokens`, { token: manager, body: { mode: "CYCLIC", min: 1, max: 10, confirmShrink: true } });
    expect(ok.status).toBe(200);
    expect(ok.json.data.held).toEqual([expect.objectContaining({ number: 20, orders: [expect.objectContaining({ id: o.id, token: "20" })] })]);

    expect((await call(Orders, "POST", `${o.id}/token/release`, { token: kitchen, body: {} })).status).toBe(403);
    expect([403, 404]).toContain((await call(Orders, "POST", `${o.id}/token/release`, { token: foreign, body: {} })).status);
    expect([403, 404]).toContain((await call(Master, "PATCH", `outlets/${A}/tokens`, { token: foreign, body: { mode: "DAILY" } })).status);
    expect([403, 404]).toContain((await call(Master, "POST", `outlets/${A}/tokens/release-settled`, { token: foreign })).status);
    const rel = await call(Orders, "POST", `${o.id}/token/release`, { token: manager, body: { reason: "collected" } });
    expect(rel.status).toBe(200);
    expect(rel.json.data).toMatchObject({ orderId: o.id, released: "20" });
    expect((await call(Orders, "POST", `${o.id}/token/release`, { token: manager, body: {} })).status).toBe(422);
    const sweep = await call(Master, "POST", `outlets/${A}/tokens/release-settled`, { token: manager });
    expect(sweep.status).toBe(200);
    expect(sweep.json.data).toEqual({ released: [] });
  });
});
