/**
 * Endpoint authorization perimeter (WS06-04).
 *
 * Every route.ts under src/app/api is classified: createRouter tables (and the guest QR table) are parsed from
 * source so a new public:true flag cannot land without being named here; hand-written routes are a closed list.
 * Public createRouter routes must sit under OPEN_API_PREFIXES (the edge lets them through). Handlers that are
 * not public still 401 without a session — the edge's `/api/auth` prefix is not a licence to skip the handler.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi } from "vitest";
// Handlers that read the cookie through next/headers (auth/me) see an empty jar: the "no credential" case.
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, getAll: () => [], has: () => false }), headers: async () => new Headers() }));
import { NextRequest } from "next/server";
import { PROTECTED_PAGES, middleware, OPEN_API_PREFIXES } from "@/middleware";
import { SESSION_COOKIE } from "@/constants/auth";
import { PERMISSIONS } from "@/server/auth/rbac";
import { assertDeclaredRoutes, createRouter, routeAuthzMode } from "@/server/api/router";
import { routeFiles, parseRouterTable } from "./routeTable";
import { GET as me } from "@/app/api/auth/me/route";
import { GET as cronWorker } from "@/app/api/cron/worker/route";
import { GET as cronPayments } from "@/app/api/cron/payments/route";
import { POST as printAgent } from "@/app/api/desktop/print-agent/route";
import { GET as security } from "@/app/api/auth/security/route";
import { POST as reauth } from "@/app/api/auth/reauth/route";
import { POST as changePassword } from "@/app/api/auth/password/change/route";
import { POST as recoveryCodes } from "@/app/api/auth/recovery-codes/route";
import { POST as verifyRequest } from "@/app/api/auth/email/verify-request/route";
import * as Pin from "@/app/api/auth/pin/[[...path]]/route";
import * as Orders from "@/app/api/orders/[[...path]]/route";
import * as Payments from "@/app/api/payments/[[...path]]/route";
import * as Staff from "@/app/api/staff/[[...path]]/route";
import * as Sync from "@/app/api/sync/[[...path]]/route";

const API = path.join(process.cwd(), "src", "app", "api");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name === "route.ts") out.push(p);
  }
  return out;
}

const rel = (abs: string) => path.relative(API, abs).split(path.sep).join("/");


/**
 * Hand-written routes (no createRouter / createGuestRouter) and their authorization declaration (Stage A4).
 * Closed: a new file must be added here with its access class and how it authenticates.
 *  - public: no session (sign-in, recovery and one-time links carry their own proof; health is anonymous)
 *  - signed-in: the handler requires a valid session cookie and acts on the caller's own account only
 *  - machine: a shared machine credential (Bearer token / provider signature), never a user session
 */
type HandwrittenAccess = "public" | "signed-in" | "machine";
const HANDWRITTEN: Record<string, { access: HandwrittenAccess; how: string }> = {
  "auth/login/route.ts": { access: "public", how: "email or mobile number + password (rate limited); creates the session" },
  "auth/demo/route.ts": { access: "public", how: "only where DEMO_SIGNIN=on: a 2-hour session in the shared demo café, which can send nothing out (rate limited per address)" },
  "auth/login/code/route.ts": { access: "public", how: "the sign-in challenge token + a two-step code (rate limited, 5 tries); creates the session" },
  "auth/google/start/route.ts": { access: "public", how: "Sign in with Google step 1: redirects to Google with state / nonce / PKCE (rate limited; off unless configured, never on desktop)" },
  "auth/google/desktop/start/route.ts": { access: "public", how: "desktop exe only: creates a Google sign-in flow on the loopback origin (rate limited; off unless the desktop client is configured)" },
  "auth/google/desktop/callback/route.ts": { access: "public", how: "desktop exe only: the system browser returns the Google code; the session is held for the app window to collect (state single use, 10 min)" },
  "auth/google/desktop/status/route.ts": { access: "public", how: "desktop exe only: the app window collects its session with the state it started with (once)" },
  "auth/google/callback/route.ts": { access: "public", how: "Sign in with Google step 2: state check, code exchange, ID-token verification; opens a session for an existing active user only (rate limited)" },
  "auth/logout/route.ts": { access: "public", how: "revokes whatever session the cookie names; same-origin" },
  "auth/me/route.ts": { access: "signed-in", how: "requireContext(): the caller's own profile and effective permissions" },
  "auth/reauth/route.ts": { access: "signed-in", how: "session cookie + the caller's password; grants step-up on that session" },
  "auth/security/route.ts": { access: "signed-in", how: "session cookie; the caller's own security summary" },
  "auth/recovery/route.ts": { access: "public", how: "one-time Owner recovery code (rate limited)" },
  "auth/recovery/assisted/request/route.ts": { access: "public", how: "asks for an Owner recovery request code; changes nothing and answers the same for any email (rate limited)" },
  "auth/recovery/assisted/complete/route.ts": { access: "public", how: "authorization signed by the RESTORA support key for that request (Ed25519, verified against the compiled-in public key; rate limited)" },
  "auth/recovery-codes/route.ts": { access: "signed-in", how: "session cookie; the caller's own recovery codes" },
  "auth/two-factor/route.ts": { access: "signed-in", how: "session cookie + fresh password; the caller's own two-step sign-in" },
  "auth/password/reset/route.ts": { access: "public", how: "requests a reset link; answers the same whether or not the email exists" },
  "auth/password/complete/route.ts": { access: "public", how: "one-time password-link token" },
  "auth/password/change/route.ts": { access: "signed-in", how: "session cookie + current password" },
  "auth/email/verify/route.ts": { access: "public", how: "one-time email-verification token" },
  "auth/signup/request/route.ts": { access: "public", how: "new-restaurant sign-up: emails a one-time link; closed unless RESTORA_SIGNUP_ENABLED; same answer for any email (rate limited per IP and email)" },
  "auth/signup/check/route.ts": { access: "public", how: "state of a one-time sign-up link token; changes nothing (rate limited)" },
  "auth/signup/complete/route.ts": { access: "public", how: "one-time sign-up link token + new password: creates a new organization and its owner, opens that session (rate limited)" },
  "auth/email/verify-request/route.ts": { access: "signed-in", how: "session cookie; the caller's own address" },
  "health/route.ts": { access: "public", how: "liveness / readiness; no tenant data" },
  "health/live/route.ts": { access: "public", how: "liveness; no tenant data" },
  "health/ready/route.ts": { access: "public", how: "readiness; no tenant data" },
  "health/metrics/route.ts": { access: "machine", how: "Bearer METRICS_TOKEN (404 when unset)" },
  "cron/worker/route.ts": { access: "machine", how: "Bearer CRON_SECRET" },
  "cron/payments/route.ts": { access: "machine", how: "Bearer CRON_SECRET" },
  "webhooks/[kind]/[provider]/route.ts": { access: "machine", how: "provider signature (svix / messaging provider), rate limited" },
  "desktop/print-agent/route.ts": { access: "machine", how: "Bearer print-agent token (constant-time comparison)" },
  // rc.10 offline billing (docs/rc10-offline-billing-plan.md): counters authenticate with their print-station token (SHA-256 lookup), only with PRINT_STATIONS_ENABLED=1.
  "desktop/offline-orders/route.ts": { access: "machine", how: "Bearer print-station token (hash lookup); 404 unless PRINT_STATIONS_ENABLED=1" },
  "desktop/offline-status/route.ts": { access: "machine", how: "Bearer print-station token (hash lookup); 404 unless PRINT_STATIONS_ENABLED=1" },
  "desktop/offline-snapshot/route.ts": { access: "machine", how: "Bearer print-station token (hash lookup); 404 unless PRINT_STATIONS_ENABLED=1" },
  // The counter's own engine, driven by the desktop main process only: 404 unless AHAROS_OFFLINE_COUNTER=1, then the per-launch desktop token.
  "desktop/offline-engine/route.ts": { access: "machine", how: "Bearer per-launch desktop token (constant-time comparison); 404 unless AHAROS_OFFLINE_COUNTER=1" },
};

/** createRouter / createGuestRouter routes that are allowed to run without a session. Anything new fails this test. */
const PUBLIC_ROUTES = new Set([
  "auth/pin/[[...path]]/route.ts GET terminal",
  "auth/pin/[[...path]]/route.ts GET profiles",
  "auth/pin/[[...path]]/route.ts POST switch",
  "sync/[[...path]]/route.ts POST pair/complete",
  "sync/[[...path]]/route.ts POST enroll",
  // Guest QR: the whole mount is anonymous; tenant comes from the table token / order key, not a session.
  "qr/[[...path]]/route.ts GET t/:token",
  "qr/[[...path]]/route.ts POST t/:token/quote",
  // Shared cart (roadmap G-18): the table's QR token and the cart's own 128-bit code; dishes only, no personal data.
  "qr/[[...path]]/route.ts POST t/:token/carts",
  "qr/[[...path]]/route.ts GET t/:token/carts/:code",
  "qr/[[...path]]/route.ts POST t/:token/carts/:code",
  "qr/[[...path]]/route.ts POST t/:token/orders",
  // Guest table-booking requests (services/guestReservations.ts): public by design, like ordering; rate-limited per device and per phone.
  "qr/[[...path]]/route.ts GET t/:token/reservation-info",
  "qr/[[...path]]/route.ts POST t/:token/reservations",
  "qr/[[...path]]/route.ts GET orders/:id",
  "qr/[[...path]]/route.ts POST orders/:id/payments",
  "qr/[[...path]]/route.ts POST orders/:id/payments/confirm",
  "qr/[[...path]]/route.ts POST orders/:id/feedback",
  "qr/[[...path]]/route.ts GET feedback/:token",
  "qr/[[...path]]/route.ts POST feedback/:token",
  "qr/[[...path]]/route.ts GET unsubscribe/:token",
  "qr/[[...path]]/route.ts POST unsubscribe/:token",
]);

function apiPathOf(file: string): string {
  return "/api/" + file.replace(/\/route\.ts$/, "").replace(/\/\[\[[^\]]+\]\]/g, "").replace(/\/\[[^\]]+\]/g, "/x");
}

describe("route files", () => {
  const files = walk(API).map(rel);

  it("every route.ts is either a known hand-written file or a createRouter / createGuestRouter table", () => {
    for (const f of files) {
      const src = fs.readFileSync(path.join(API, f), "utf8");
      const routed = src.includes("createRouter(") || src.includes("createGuestRouter(");
      if (f in HANDWRITTEN) expect(routed, f).toBe(false);
      else expect(routed, `${f} is not in HANDWRITTEN and has no router table`).toBe(true);
    }
    expect(Object.keys(HANDWRITTEN).sort()).toEqual(files.filter((f) => f in HANDWRITTEN).sort());
  });

  it("the public createRouter / guest routes are an explicit allow-list, and they sit behind an open edge prefix", () => {
    const found = new Set<string>();
    for (const f of files) {
      const src = fs.readFileSync(path.join(API, f), "utf8");
      if (!src.includes("createRouter(") && !src.includes("createGuestRouter(")) continue;
      const guest = src.includes("createGuestRouter(");
      for (const r of parseRouterTable(src)) {
        const key = `${f} ${r.method} ${r.path}`;
        const isPublic = r.public || guest;
        if (isPublic) {
          found.add(key);
          expect(PUBLIC_ROUTES.has(key), `unexpected public route ${key}`).toBe(true);
          const apiPath = apiPathOf(f);
          const open = OPEN_API_PREFIXES.map((p) => p.replace(/\/$/, ""));
          expect(open.some((p) => apiPath === p || apiPath.startsWith(`${p}/`)), `${key} is public but ${apiPath} is not under OPEN_API_PREFIXES`).toBe(true);
        } else {
          expect(PUBLIC_ROUTES.has(key), `${key} is listed as public but the source is not`).toBe(false);
        }
        if (r.reauth) expect(["GET", "POST", "PATCH", "DELETE"]).toContain(r.method);
      }
    }
    expect([...PUBLIC_ROUTES].sort()).toEqual([...found].sort());
  });

  it("every route declares exactly one of permission / signed-in / public, and every permission is in the registry (Stage A4)", () => {
    const known = new Set<string>(PERMISSIONS);
    const counts = { routes: 0, permission: 0, anyOf: 0, signedIn: 0, public: 0, guest: 0 };
    const problems: string[] = [];
    for (const rf of routeFiles()) {
      for (const r of rf.routes) {
        counts.routes++;
        const key = `${rf.file} ${r.method} ${r.path}`;
        if (rf.kind === "guest") {
          // The guest router never reads a session: public by construction (confined to /api/qr above).
          counts.guest++;
          if (r.permission || r.access) problems.push(`${key}: guest routes cannot declare a permission or signed-in access`);
          continue;
        }
        const kinds = [r.public, r.access !== null, r.permission !== null].filter(Boolean).length;
        if (kinds !== 1) problems.push(`${key}: ${kinds} declarations`);
        if (r.access !== null && r.access !== "signed-in") problems.push(`${key}: unknown access "${r.access}"`);
        if (r.permission) {
          if (!r.permission.length) problems.push(`${key}: empty permission list`);
          for (const p of r.permission) if (!known.has(p)) problems.push(`${key}: unknown permission "${p}"`);
          counts.permission++;
          if (r.permission.length > 1) counts.anyOf++;
        }
        if (r.access === "signed-in") counts.signedIn++;
        if (r.public) counts.public++;
      }
    }
    expect(problems).toEqual([]);
    expect(PERMISSIONS.length).toBe(65); // V6 increment 8 added settings.receipts; Owner Dashboard Slice 1A added dashboard.owner (S-2)
    expect(counts.routes).toBe(counts.permission + counts.signedIn + counts.public + counts.guest);
  });

  it("createRouter refuses, at load, a route without a declaration, with two, or with an unknown permission", () => {
    const h = async () => null;
    expect(() => createRouter([{ method: "GET", path: "x", handler: h }])).toThrow(/exactly one of permission/);
    expect(() => createRouter([{ method: "GET", path: "x", handler: h, permission: "order.view", access: "signed-in" }])).toThrow(/exactly one of permission/);
    expect(() => createRouter([{ method: "GET", path: "x", handler: h, public: true, permission: "order.view" }])).toThrow(/exactly one of permission/);
    expect(() => createRouter([{ method: "GET", path: "x", handler: h, permission: "order.fly" as never }])).toThrow(/unknown permission "order.fly"/);
    expect(() => createRouter([{ method: "GET", path: "x", handler: h, permission: [] }])).toThrow(/empty permission list/);
    expect(() => createRouter([{ method: "GET", path: "x", handler: h, access: "anyone" as never }])).toThrow(/unknown access/);
    expect(() => assertDeclaredRoutes([{ method: "GET", path: "x", permission: ["order.view", "kot.view"] }, { method: "POST", path: "y", access: "signed-in" }, { method: "POST", path: "z", public: true }])).not.toThrow();
  });

  it("production always enforces route authorization; report-only is honoured only in development and test", () => {
    const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
    expect(routeAuthzMode(env({ NODE_ENV: "production" }))).toBe("enforce");
    expect(routeAuthzMode(env({ NODE_ENV: "production", ROUTE_AUTHZ_MODE: "report" }))).toBe("enforce");
    expect(routeAuthzMode(env({ NODE_ENV: "development" }))).toBe("enforce");
    expect(routeAuthzMode(env({ NODE_ENV: "test" }))).toBe("enforce");
    expect(routeAuthzMode(env({ NODE_ENV: "development", ROUTE_AUTHZ_MODE: "report" }))).toBe("report");
    expect(routeAuthzMode(env({ NODE_ENV: "test", ROUTE_AUTHZ_MODE: "report" }))).toBe("report");
    expect(routeAuthzMode(env({ NODE_ENV: "test", ROUTE_AUTHZ_MODE: "off" }))).toBe("enforce"); // unknown values enforce
  });

  it("PROTECTED_PAGES still covers every operator surface (middleware matcher is tested separately)", () => {
    expect(PROTECTED_PAGES).toEqual(expect.arrayContaining(["/pos", "/kitchen", "/dashboard", "/staff", "/settings", "/account"]));
    expect(PROTECTED_PAGES).not.toContain("/lock"); // the till lock screen is public; the terminal cookie is the credential
    expect(PROTECTED_PAGES).not.toContain("/login");
  });
});

describe("handlers that sit under an open edge prefix still authenticate", () => {
  const noCookie = (url: string, method: string, body?: unknown) =>
    new NextRequest(url, { method, headers: { host: "localhost" }, body: body === undefined ? undefined : JSON.stringify(body) });

  it("session-required /api/auth/* handlers answer 401 without a cookie (the edge does not check them)", async () => {
    expect((await security(noCookie("http://localhost/api/auth/security", "GET"))).status).toBe(401);
    expect((await reauth(noCookie("http://localhost/api/auth/reauth", "POST", { password: "x", scope: "payment.refund" }))).status).toBe(401);
    expect((await changePassword(noCookie("http://localhost/api/auth/password/change", "POST", { current: "x", next: "Newpass#1" }))).status).toBe(401);
    expect((await recoveryCodes(noCookie("http://localhost/api/auth/recovery-codes", "POST", {}))).status).toBe(401);
    expect((await verifyRequest(noCookie("http://localhost/api/auth/email/verify-request", "POST", {}))).status).toBe(401);
  });

  it("hand-written signed-in and machine routes refuse a caller with no credential (Stage A4)", async () => {
    expect((await me()).status).toBe(401);
    // Cron: hosted serves it, and without the Bearer CRON_SECRET it is 401.
    expect((await cronWorker(noCookie("http://localhost/api/cron/worker", "GET"))).status).toBe(401);
    expect((await cronPayments(noCookie("http://localhost/api/cron/payments", "GET"))).status).toBe(401);
    // Print agent: off (404) unless a desktop with a configured token; with one, no Bearer is 401.
    expect((await printAgent(noCookie("http://localhost/api/desktop/print-agent", "POST", { action: "claim" }))).status).toBe(404);
    expect(Object.entries(HANDWRITTEN).filter(([, v]) => v.access === "signed-in").map(([f]) => f).sort()).toEqual([
      "auth/email/verify-request/route.ts", "auth/me/route.ts", "auth/password/change/route.ts", "auth/reauth/route.ts", "auth/recovery-codes/route.ts", "auth/security/route.ts", "auth/two-factor/route.ts",
    ]);
  });

  it("createRouter non-public routes 401 without a session; public PIN routes do not", async () => {
    const pin = (method: "GET" | "POST", segs: string[], body?: unknown) =>
      (Pin as { GET: Function; POST: Function })[method](noCookie(`http://localhost/api/auth/pin/${segs.join("/")}`, method, body), { params: Promise.resolve({ path: segs }) });
    const orders = (method: "GET" | "POST", segs: string[] = [], body?: unknown) =>
      (Orders as { GET: Function; POST: Function })[method](noCookie(`http://localhost/api/orders/${segs.join("/")}`, method, body), { params: Promise.resolve({ path: segs.length ? segs : undefined }) });
    const payments = () =>
      (Payments as { POST: Function }).POST(noCookie("http://localhost/api/payments", "POST", { orderId: "x", method: "CASH", amount: 1 }), { params: Promise.resolve({ path: undefined }) });
    const staff = () =>
      (Staff as { GET: Function }).GET(noCookie("http://localhost/api/staff", "GET"), { params: Promise.resolve({ path: undefined }) });
    const sync = (segs: string[], body: unknown) =>
      (Sync as { POST: Function }).POST(noCookie(`http://localhost/api/sync/${segs.join("/")}`, "POST", body), { params: Promise.resolve({ path: segs }) });

    expect((await pin("GET", ["terminal"])).status).toBe(200); // public: { terminal: null }
    expect((await pin("GET", ["profiles"])).status).toBe(401); // public but needs a terminal cookie
    expect((await pin("POST", ["switch"], { userId: "u", pin: "1234" })).status).toBe(401);
    expect((await pin("POST", ["set"], { pin: "1234", password: "x" })).status).toBe(401);
    expect((await pin("POST", ["lock"], {})).status).toBe(401);
    expect((await pin("GET", ["terminals"])).status).toBe(401);
    expect((await orders("GET")).status).toBe(401);
    expect((await payments()).status).toBe(401);
    expect((await staff()).status).toBe(401);
    expect((await sync(["pair"], {})).status).toBe(401); // pairing creation needs a session
  });

  it("the edge still 401s a protected API with no credential at all", () => {
    const req = new NextRequest("http://localhost/api/orders", { method: "GET" });
    const res = middleware(req);
    expect(res.status).toBe(401);
  });

  it("a cookie of any value is enough for the edge; the handler authenticates it", () => {
    const req = new NextRequest("http://localhost/api/orders", { headers: { cookie: `${SESSION_COOKIE}=not-a-session` } });
    expect(middleware(req).status).not.toBe(401);
  });
});
