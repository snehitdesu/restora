/**
 * deploy/railway/smoke.mjs against a stubbed hosted server (no network): a healthy deployment passes every check, and
 * the checks that guard security really fail when the server misbehaves (leaked connection string, open protected API,
 * cross-origin sign-in accepted, readiness without migrations).
 */
import { describe, expect, it } from "vitest";
import { smoke } from "../../deploy/railway/smoke.mjs";

const BASE = "https://restora-app-staging.up.railway.app";
type Over = Record<string, (init: RequestInit) => Response>;

function server(over: Over = {}) {
  const page = '<html><script src="/_next/static/chunks/main-abc.js"></script></html>';
  const sec = { "strict-transport-security": "max-age=31536000", "content-security-policy": "default-src 'self'", "x-content-type-options": "nosniff" };
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...sec } });
  const routes: Over = {
    "http:/api/health/live": () => new Response(null, { status: 301, headers: { location: `${BASE}/api/health/live` } }),
    "/api/health/live": () => json(200, { ok: true }),
    "/api/health": () => json(200, { ok: true, db: "up", latencyMs: 3 }),
    "/api/health/ready": () => json(200, { ok: true, status: "ready", checks: { database: "up", migrations: "ok" } }),
    "/api/health/metrics": () => new Response("", { status: 404 }),
    "/": () => new Response(page, { status: 200, headers: sec }),
    "/login": () => new Response(page, { status: 200, headers: sec }),
    "/_next/static/chunks/main-abc.js": () => new Response("x", { status: 200 }),
    "/api/auth/me": () => json(401, { ok: false, error: { code: "UnauthorizedError" } }),
    "/api/orders": () => json(401, { ok: false, error: { code: "UnauthorizedError" } }),
    "/dashboard": () => new Response(null, { status: 307, headers: { location: "/login?next=%2Fdashboard" } }),
    "/api/auth/login": (init) => {
      const origin = (init.headers as Record<string, string>).origin;
      if (origin !== BASE) return json(403, { ok: false, error: { code: "ForbiddenError" } });
      if (String(init.body).startsWith("{not")) return json(400, { ok: false, error: { code: "ValidationError" } });
      return json(401, { ok: false, error: { code: "UnauthorizedError" } });
    },
    "/api/does-not-exist-smoke": () => json(401, { ok: false }),
    ...over,
  };
  return async (input: URL | string, init: RequestInit = {}) => {
    const u = new URL(String(input));
    const key = u.protocol === "http:" ? `http:${u.pathname}` : u.pathname;
    const h = routes[key];
    return h ? h(init) : new Response("", { status: 404 });
  };
}

describe("Railway staging smoke test (smoke.mjs)", () => {
  it("passes every check on a healthy deployment", async () => {
    const r = await smoke(BASE, { fetchImpl: server() as typeof fetch });
    expect(r.filter((c: { ok: boolean }) => !c.ok)).toEqual([]);
    expect(r.length).toBeGreaterThanOrEqual(16);
  });

  it("fails on a leaked connection string, an open protected API, an accepted cross-origin sign-in and pending migrations", async () => {
    const r = await smoke(BASE, {
      fetchImpl: server({
        "/login": () => new Response("postgresql://u:p@restora-staging-db.railway.internal:5432/railway", { status: 200 }),
        "/api/auth/me": () => new Response("{}", { status: 200 }),
        "/api/auth/login": () => new Response('{"ok":false,"error":{"code":"x"}}', { status: 401 }),
        "/api/health/ready": () => new Response(JSON.stringify({ ok: false, checks: { database: "up", migrations: "pending" } }), { status: 503 }),
      }) as typeof fetch,
    });
    const failed = r.filter((c: { ok: boolean }) => !c.ok).map((c: { name: string }) => c.name);
    expect(failed).toEqual(expect.arrayContaining(["page /login", "protected API requires a session (/api/auth/me)", "cross-origin sign-in is rejected (403)", "readiness /api/health/ready (migrations ok)"]));
    expect(JSON.stringify(r)).not.toContain("u:p@"); // a leak is named, never echoed
  });
});
