/**
 * Roadmap G-13: GET /api/kitchen/stream over the real router and sessions: a kitchen session gets an event stream that
 * starts with "ready"; no session is 401; a role without kot.view is 403; another restaurant's outlet is refused.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/server/db/client";
import { SESSION_COOKIE } from "@/constants/auth";
import * as Kitchen from "@/app/api/kitchen/[[...path]]/route";
import { kitchenStreamCount } from "@/server/services/kitchenEvents";
import { call, sessionFor } from "./routeSupport";

const RUN = Date.now().toString(36);
let orgId: string, A: string, foreignOutlet: string;
const s: Record<string, string> = {};

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `KS ${RUN}` } })).id;
  A = (await prisma.outlet.create({ data: { organizationId: orgId, code: `KS${RUN}`, name: "Stream" } })).id;
  const other = (await prisma.organization.create({ data: { name: `KS other ${RUN}` } })).id;
  foreignOutlet = (await prisma.outlet.create({ data: { organizationId: other, code: `KSX${RUN}`, name: "Elsewhere" } })).id;
  s.KITCHEN = await sessionFor(orgId, "KITCHEN", A);
  s.CASHIER = await sessionFor(orgId, "CASHIER", A);
});
afterAll(async () => { await prisma.$disconnect(); });

describe("kitchen stream route", () => {
  it("a kitchen session gets an event stream that starts with ready, and it closes when the board leaves", async () => {
    const before = kitchenStreamCount();
    const abort = new AbortController();
    const req = new NextRequest(new URL(`http://localhost/api/kitchen/stream?outletId=${A}`), { method: "GET", headers: { host: "localhost", cookie: `${SESSION_COOKIE}=${s.KITCHEN}` }, signal: abort.signal });
    const res = await (Kitchen as unknown as { GET: (r: NextRequest, c: unknown) => Promise<Response> }).GET(req, { params: Promise.resolve({ path: ["stream"] }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toMatch(/^text\/event-stream/);
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("event: ready");
    abort.abort();
    await reader.cancel();
    expect(kitchenStreamCount()).toBe(before);
  });

  it("no session → 401; without kot.view → 403; another restaurant's outlet is refused; outletId is required", async () => {
    expect((await call(Kitchen, "GET", `stream?outletId=${A}`)).status).toBe(401);
    expect((await call(Kitchen, "GET", `stream?outletId=${A}`, { session: s.CASHIER })).status).toBe(403);
    expect([403, 404]).toContain((await call(Kitchen, "GET", `stream?outletId=${foreignOutlet}`, { session: s.KITCHEN })).status);
    expect((await call(Kitchen, "GET", "stream", { session: s.KITCHEN })).status).toBe(422);
  });
});
