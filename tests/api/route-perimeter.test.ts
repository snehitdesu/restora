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
import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { PROTECTED_PAGES, middleware, OPEN_API_PREFIXES } from "@/middleware";
import { SESSION_COOKIE } from "@/constants/auth";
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

type Decl = { method: string; path: string; public: boolean; reauth: string | null };
function parseRouterTable(src: string): Decl[] {
  const out: Decl[] = [];
  const re = /\{\s*method:\s*"(GET|POST|PATCH|DELETE)"\s*,\s*path:\s*"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const window = src.slice(m.index, m.index + 500);
    const handlerAt = window.search(/handler\s*:/);
    const attrs = handlerAt >= 0 ? window.slice(0, handlerAt) : window;
    out.push({
      method: m[1],
      path: m[2],
      public: /public:\s*true/.test(attrs),
      reauth: /reauth:\s*"([^"]+)"/.exec(attrs)?.[1] ?? null,
    });
  }
  return out;
}

/** Hand-written (no createRouter / createGuestRouter). Closed: a new file must be added here with how it authenticates. */
const HANDWRITTEN = new Set([
  "auth/login/route.ts",
  "auth/logout/route.ts",
  "auth/me/route.ts",
  "auth/reauth/route.ts",
  "auth/security/route.ts",
  "auth/recovery/route.ts",
  "auth/recovery-codes/route.ts",
  "auth/password/reset/route.ts",
  "auth/password/complete/route.ts",
  "auth/password/change/route.ts",
  "auth/email/verify/route.ts",
  "auth/email/verify-request/route.ts",
  "health/route.ts",
  "health/live/route.ts",
  "health/ready/route.ts",
  "health/metrics/route.ts",
  "cron/worker/route.ts",
  "cron/payments/route.ts",
  "webhooks/[kind]/[provider]/route.ts",
  "desktop/print-agent/route.ts",
]);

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
  "qr/[[...path]]/route.ts POST t/:token/orders",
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
      if (HANDWRITTEN.has(f)) expect(routed, f).toBe(false);
      else expect(routed, `${f} is not in HANDWRITTEN and has no router table`).toBe(true);
    }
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
