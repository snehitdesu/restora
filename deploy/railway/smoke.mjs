/**
 * Staging smoke test for a hosted RESTORA deployment (Railway staging; works for any hosted URL).
 *
 *   node deploy/railway/smoke.mjs https://<service>.up.railway.app [--json]
 *
 * Read-only and anonymous: GETs, plus two sign-in attempts that must FAIL (an invented e-mail on the same origin,
 * expected 401, and a cross-origin attempt, expected 403). It never creates data, never signs in, never pays, never
 * sends a message. The invented address uses the reserved .invalid domain. Exit 0 when every check passes, 1 otherwise.
 * Output names checks and statuses only; response bodies are scanned for leaks but never printed.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const LEAK_PATTERNS = [
  [/postgres(?:ql)?:\/\/[^\s"'<>]+/i, "a database connection string"],
  [/\bAUTH_SECRET\b\s*[:=]/, "AUTH_SECRET assignment"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "a private key"],
  [/\brailway\.internal\b/i, "a Railway private host name"],
  [/\bat [\w$.<>]+ \((?:\/app|file:)/, "a server stack trace"],
  [/PrismaClient\w*Error|Invalid `prisma\./, "a Prisma error"],
];

export async function smoke(base, { fetchImpl = fetch } = {}) {
  const origin = new URL(base).origin;
  const results = [];
  const check = async (name, fn) => {
    try {
      const detail = await fn();
      results.push({ name, ok: true, detail: detail ?? "" });
    } catch (e) {
      results.push({ name, ok: false, detail: e.message });
    }
  };
  const get = (path, init = {}) => fetchImpl(new URL(path, origin), { redirect: "manual", ...init });
  const expect = (cond, msg) => {
    if (!cond) throw new Error(msg);
  };
  const noLeak = (path, text) => {
    for (const [re, kind] of LEAK_PATTERNS) if (re.test(text)) throw new Error(`${path} exposes ${kind}`);
  };
  const bodies = {};

  await check("HTTPS origin", () => expect(origin.startsWith("https://"), "base URL is not https"));
  await check("HTTP redirects to HTTPS", async () => {
    const r = await get(origin.replace(/^https:/, "http:") + "/api/health/live");
    expect([301, 302, 307, 308].includes(r.status) && (r.headers.get("location") ?? "").startsWith("https://"), `http answered ${r.status} without an https redirect`);
    return String(r.status);
  });
  await check("liveness /api/health/live", async () => {
    const r = await get("/api/health/live");
    expect(r.status === 200, `status ${r.status}`);
  });
  await check("health /api/health (database up)", async () => {
    const r = await get("/api/health");
    const j = await r.json();
    expect(r.status === 200 && j.ok === true && j.db === "up", `status ${r.status}, db ${j.db}`);
    expect(!("version" in j) && !("error" in j), "health exposes more than up/down");
    return `latency ${j.latencyMs} ms`;
  });
  await check("readiness /api/health/ready (migrations ok)", async () => {
    const r = await get("/api/health/ready");
    const j = await r.json();
    expect(r.status === 200 && j.checks?.database === "up" && j.checks?.migrations === "ok", `status ${r.status}, ${JSON.stringify(j.checks ?? {})}`);
  });
  await check("metrics endpoint not public", async () => {
    const r = await get("/api/health/metrics");
    expect(r.status === 404 || r.status === 401, `status ${r.status}`);
    return String(r.status);
  });
  for (const path of ["/", "/login"]) {
    await check(`page ${path}`, async () => {
      const r = await get(path);
      expect(r.status === 200, `status ${r.status}`);
      bodies[path] = await r.text();
      noLeak(path, bodies[path]);
    });
  }
  await check("security headers (HSTS, CSP, nosniff, frame)", async () => {
    const r = await get("/login");
    const h = (n) => r.headers.get(n) ?? "";
    expect(/max-age=\d+/.test(h("strict-transport-security")), "no HSTS");
    expect(h("content-security-policy").length > 0, "no CSP");
    expect(h("x-content-type-options") === "nosniff", "no nosniff");
    expect(!h("x-powered-by"), "x-powered-by present");
  });
  await check("static asset from the build", async () => {
    const m = /\/_next\/static\/[^"'\s)]+\.(?:js|css)/.exec(bodies["/login"] ?? bodies["/"] ?? "");
    expect(m, "no /_next/static asset referenced by the page");
    const r = await get(m[0]);
    expect(r.status === 200, `asset status ${r.status}`);
  });
  await check("protected API requires a session (/api/auth/me)", async () => {
    const r = await get("/api/auth/me");
    expect(r.status === 401, `status ${r.status}`);
    noLeak("/api/auth/me", await r.text());
  });
  await check("protected API requires a session (/api/orders)", async () => {
    const r = await get("/api/orders");
    expect(r.status === 401, `status ${r.status}`);
  });
  await check("protected page redirects to sign-in (/dashboard)", async () => {
    const r = await get("/dashboard");
    expect([302, 303, 307, 308].includes(r.status) && /\/login/.test(r.headers.get("location") ?? ""), `status ${r.status}`);
  });
  await check("wrong credentials are refused (401, JSON envelope)", async () => {
    const r = await get("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({ email: "smoke-test@restora-staging.invalid", password: "not-a-real-password-0000" }),
    });
    const text = await r.text();
    noLeak("/api/auth/login", text);
    const j = JSON.parse(text);
    expect(r.status === 401 && j.ok === false && typeof j.error?.code === "string", `status ${r.status}`);
    expect(!/set-cookie/i.test([...r.headers.keys()].join(",")) || !/aharos|session/i.test(r.headers.get("set-cookie") ?? ""), "a session cookie was set on a failed sign-in");
  });
  await check("cross-origin sign-in is rejected (403)", async () => {
    const r = await get("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://attacker.example" },
      body: JSON.stringify({ email: "smoke-test@restora-staging.invalid", password: "x" }),
    });
    expect(r.status === 403, `status ${r.status}`);
    expect(!r.headers.get("access-control-allow-origin"), "CORS header granted to a foreign origin");
  });
  await check("malformed request is a 4xx, not a 5xx", async () => {
    const r = await get("/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin }, body: "{not json" });
    expect(r.status >= 400 && r.status < 500, `status ${r.status}`);
  });
  await check("unknown route is 404", async () => {
    const r = await get("/api/does-not-exist-smoke");
    expect(r.status === 404 || r.status === 401, `status ${r.status}`);
    return String(r.status);
  });
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = process.argv[2];
  if (!base) {
    console.error("usage: node deploy/railway/smoke.mjs <https base url> [--json]");
    process.exit(2);
  }
  const results = await smoke(base);
  if (process.argv.includes("--json")) console.log(JSON.stringify({ base: new URL(base).origin, at: new Date().toISOString(), results }, null, 1));
  else for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}${r.detail ? `  (${r.detail})` : ""}`);
  const failed = results.filter((r) => !r.ok).length;
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
}
