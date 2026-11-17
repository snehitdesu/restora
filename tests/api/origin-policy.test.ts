/**
 * AUTH-05 (desktop Host / DNS-rebinding protection) and AUTH-07 (CSRF Origin validation without a missing-Origin
 * bypass). Unit-level policy, the edge middleware, assertSameOrigin, and real route handlers.
 *
 * Desktop facts these tests rely on (desktop/main): the server binds 127.0.0.1 only; the window loads
 * http://localhost:<port>; the main process calls http://127.0.0.1:<port> with Node's fetch (no Origin, no
 * Sec-Fetch-Site — checked against Node 24's fetch while writing this).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { desktopHostAllowed, hostnameOf, missingOriginDecision, trustedForwardedHosts } from "@/server/api/originPolicy";
import { assertSameOrigin } from "@/server/api/router";
import { middleware } from "@/middleware";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";
import * as qrRoute from "@/app/api/qr/[[...path]]/route";

const PORT = 37310;
const desktop = () => vi.stubEnv("AHAROS_DESKTOP", "1");
const hosted = () => vi.stubEnv("AHAROS_DESKTOP", "0");
afterEach(() => vi.unstubAllEnvs());

const post = (url: string, headers: Record<string, string>) => new NextRequest(url, { method: "POST", headers });
const passed = (res: Response) => res.headers.get("x-middleware-next") === "1";

describe("originPolicy units", () => {
  it("hostnameOf parses names, ports and IPv6 and refuses malformed values", () => {
    expect(hostnameOf("LocalHost:37310")).toBe("localhost");
    expect(hostnameOf("127.0.0.1")).toBe("127.0.0.1");
    expect(hostnameOf("localhost.:37310")).toBe("localhost");
    expect(hostnameOf("[::1]:37310")).toBe("[::1]");
    for (const bad of [null, undefined, "", " ", "user@localhost", "localhost/x", "localhost:99999", "local host", "localhost:abc"]) expect(hostnameOf(bad), String(bad)).toBeNull();
  });

  it("missing Origin: allowed for non-browsers and same-origin browsers only", () => {
    expect(missingOriginDecision(null)).toBe("allow");
    expect(missingOriginDecision("same-origin")).toBe("allow");
    for (const s of ["cross-site", "same-site", "none", "garbage"]) expect(missingOriginDecision(s), s).toBe("reject");
  });

  it("forwarded hosts: only the trusted proxy hops, never on the desktop", () => {
    hosted();
    expect(trustedForwardedHosts("evil.example, pos.example.com")).toEqual(["pos.example.com"]);
    vi.stubEnv("TRUSTED_PROXY_HOPS", "2");
    expect(trustedForwardedHosts("evil.example, pos.example.com, lb.internal")).toEqual(["pos.example.com", "lb.internal"]);
    desktop();
    expect(trustedForwardedHosts("localhost:37310")).toEqual([]);
  });
});

describe("AUTH-05: desktop Host allow-list", () => {
  it("accepts the loopback names the desktop actually uses, on any port", () => {
    desktop();
    for (const h of [`localhost:${PORT}`, `127.0.0.1:${PORT}`, "localhost", `LOCALHOST:${PORT}`, "127.0.0.1:41999"]) expect(desktopHostAllowed(h), h).toBe(true);
  });

  it("refuses DNS-rebinding and other names that merely resolve to loopback", () => {
    desktop();
    for (const h of [`attacker.example:${PORT}`, `127.0.0.1.nip.io:${PORT}`, `localhost.attacker.example:${PORT}`, `7f000001.rbndr.us:${PORT}`, `[::1]:${PORT}`, `0.0.0.0:${PORT}`, `192.168.1.20:${PORT}`, "", "localhost@attacker.example"]) {
      expect(desktopHostAllowed(h), h).toBe(false);
    }
    expect(desktopHostAllowed(null)).toBe(false);
  });

  it("hosted deployments are not restricted by Host (no regression)", () => {
    hosted();
    expect(desktopHostAllowed("pos.example.com")).toBe(true);
    expect(desktopHostAllowed(null)).toBe(true);
  });

  it("middleware: a rebinding Host gets 421 on every kind of path, before any redirect is built", async () => {
    desktop();
    for (const path of ["/login", "/", "/dashboard", "/api/auth/login", "/api/health", "/api/orders", "/t/sometoken"]) {
      const res = middleware(new NextRequest(`http://attacker.example:${PORT}${path}`, { headers: { host: `attacker.example:${PORT}`, cookie: "aharos_session=stolen" } }));
      expect(res.status, path).toBe(421);
      expect(res.headers.get("location"), path).toBeNull();
    }
  });

  it("middleware: the desktop window and main process pass; hosted ignores Host", () => {
    desktop();
    expect(passed(middleware(new NextRequest(`http://localhost:${PORT}/login`, { headers: { host: `localhost:${PORT}` } })))).toBe(true);
    expect(passed(middleware(new NextRequest(`http://127.0.0.1:${PORT}/api/health`, { headers: { host: `127.0.0.1:${PORT}` } })))).toBe(true);
    // A protected page without a session still redirects to /login on the trusted name.
    const redirect = middleware(new NextRequest(`http://localhost:${PORT}/dashboard`, { headers: { host: `localhost:${PORT}` } }));
    expect(redirect.status).toBe(307);
    expect(new URL(redirect.headers.get("location")!).hostname).toBe("localhost");
    hosted();
    expect(passed(middleware(new NextRequest("https://pos.example.com/login", { headers: { host: "pos.example.com" } })))).toBe(true);
  });

  it("assertSameOrigin: a rebinding page is refused even though it is same-origin with itself", () => {
    desktop();
    expect(() => assertSameOrigin(post(`http://attacker.example:${PORT}/api/auth/login`, { host: `attacker.example:${PORT}`, origin: `http://attacker.example:${PORT}` }))).toThrow(/Untrusted host/);
    expect(() => assertSameOrigin(post(`http://attacker.example:${PORT}/api/auth/login`, { host: `attacker.example:${PORT}` }))).toThrow(/Untrusted host/);
  });

  it("assertSameOrigin: the desktop renderer and main process keep working", () => {
    desktop();
    // Renderer (http://localhost:<port>): Origin + Sec-Fetch-Site from Chromium.
    expect(() => assertSameOrigin(post(`http://localhost:${PORT}/api/orders`, { host: `localhost:${PORT}`, origin: `http://localhost:${PORT}`, "sec-fetch-site": "same-origin" }))).not.toThrow();
    // Main process (Node fetch to http://127.0.0.1:<port>, e.g. the owner restore authorization): no Origin, no fetch metadata.
    expect(() => assertSameOrigin(post(`http://127.0.0.1:${PORT}/api/backup/authorize`, { host: `127.0.0.1:${PORT}`, cookie: "aharos_session=x", "sec-fetch-mode": "cors" }))).not.toThrow();
  });

  it("assertSameOrigin: a spoofed X-Forwarded-Host is never honoured on the desktop", () => {
    desktop();
    expect(() => assertSameOrigin(post(`http://127.0.0.1:${PORT}/api/orders`, { host: `127.0.0.1:${PORT}`, "x-forwarded-host": "attacker.example", origin: "http://attacker.example" }))).toThrow(/Cross-origin/);
  });

  it("Cloud Mode (desktop window on the hosted origin) and a linked desktop's device calls are unaffected", () => {
    hosted();
    expect(() => assertSameOrigin(post("https://pos.example.com/api/orders", { host: "pos.example.com", origin: "https://pos.example.com", "sec-fetch-site": "same-origin" }))).not.toThrow();
    // Linked desktop -> hosted sync / payment with its device bearer token from the main process: no browser metadata.
    expect(() => assertSameOrigin(post("https://pos.example.com/api/payments", { host: "pos.example.com", authorization: "Bearer device-token" }))).not.toThrow();
  });

  it("local development (next dev, not the desktop edition) is unchanged", () => {
    hosted();
    expect(() => assertSameOrigin(post("http://192.168.1.20:3000/api/orders", { host: "192.168.1.20:3000", origin: "http://192.168.1.20:3000" }))).not.toThrow();
    expect(() => assertSameOrigin(post("http://localhost:3000/api/orders", { host: "localhost:3000", origin: "http://localhost:3000" }))).not.toThrow();
  });
});

describe("AUTH-07: CSRF Origin validation", () => {
  const host = { host: "pos.example.com" };
  const check = (headers: Record<string, string>) => () => assertSameOrigin(post("https://pos.example.com/api/orders", { ...host, ...headers }));

  it("accepts the correct Origin and rejects an untrusted one", () => {
    hosted();
    expect(check({ origin: "https://pos.example.com" })).not.toThrow();
    expect(check({ origin: "https://evil.example" })).toThrow(/Cross-origin/);
    expect(check({ origin: "https://pos.example.com.evil.example" })).toThrow(/Cross-origin/);
    expect(check({ origin: "https://pos.example.com:8443" })).toThrow(/Cross-origin/);
  });

  it("a browser request without Origin is refused unless the browser says same-origin", () => {
    hosted();
    expect(check({ "sec-fetch-site": "cross-site" })).toThrow(/Cross-origin/);
    expect(check({ "sec-fetch-site": "same-site" })).toThrow(/Cross-origin/);
    expect(check({ "sec-fetch-site": "none" })).toThrow(/Cross-origin/);
    expect(check({ "sec-fetch-site": "same-origin" })).not.toThrow();
  });

  it("a non-browser client without Origin (no fetch metadata) is allowed — it carries no victim's cookies", () => {
    hosted();
    expect(check({})).not.toThrow();
    expect(check({ authorization: "Bearer device-token" })).not.toThrow();
  });

  it("refuses a null Origin and malformed / non-web Origins", () => {
    hosted();
    for (const origin of ["null", "NULL", " null ", "not a url", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "https://"]) {
      expect(check({ origin }), origin).toThrow(/Cross-origin|Invalid Origin/);
    }
  });

  it("never accepts on the strength of a Referer", () => {
    hosted();
    expect(check({ "sec-fetch-site": "cross-site", referer: "https://pos.example.com/pos" })).toThrow(/Cross-origin/);
    expect(check({ origin: "https://evil.example", referer: "https://pos.example.com/pos" })).toThrow(/Cross-origin/);
  });

  it("a spoofed X-Forwarded-Host in front of the trusted proxy's entry does not authorize a foreign Origin", () => {
    hosted();
    vi.stubEnv("TRUSTED_PROXY_HOPS", "1");
    expect(check({ "x-forwarded-host": "evil.example, pos.example.com", origin: "https://evil.example" })).toThrow(/Cross-origin/);
  });
});

describe("AUTH-07 on real route handlers", () => {
  it("sign-in: a cross-site request with no Origin is refused (403) before any credential is checked", async () => {
    hosted();
    const res = await loginRoute(post("https://pos.example.com/api/auth/login", { host: "pos.example.com", "sec-fetch-site": "cross-site", "content-type": "text/plain" }));
    expect(res.status).toBe(403);
  });

  it("sign-out: a cross-site request is refused; a forged Origin too", async () => {
    hosted();
    expect((await logoutRoute(post("https://pos.example.com/api/auth/logout", { host: "pos.example.com", "sec-fetch-site": "cross-site", cookie: "aharos_session=x" }))).status).toBe(403);
    expect((await logoutRoute(post("https://pos.example.com/api/auth/logout", { host: "pos.example.com", origin: "https://evil.example", cookie: "aharos_session=x" }))).status).toBe(403);
  });

  it("guest QR ordering: a cross-site state change is refused; the guest's own page is not", async () => {
    hosted();
    vi.stubEnv("RATE_LIMIT_DISABLED", "true");
    const call = (headers: Record<string, string>) => (qrRoute as unknown as { POST: (r: NextRequest, c: unknown) => Promise<Response> }).POST(
      new NextRequest("https://pos.example.com/api/qr/t/no-such-token/orders", { method: "POST", body: "{}", headers: { host: "pos.example.com", ...headers } }),
      { params: Promise.resolve({ path: ["t", "no-such-token", "orders"] }) },
    );
    expect((await call({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await call({ origin: "https://evil.example" })).status).toBe(403);
    // Same-origin guest request: past the CSRF gate (it then fails on the unknown token / route, not with 403).
    expect((await call({ origin: "https://pos.example.com", "sec-fetch-site": "same-origin" })).status).not.toBe(403);
  });
});
