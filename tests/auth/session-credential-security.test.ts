/**
 * Gaps 7B and 7C (acceptance rows A-04 and A-05), through the REAL sign-in and sign-out route handlers.
 *
 * 7B — session cookie attributes. The routes set the cookie through next/headers, which needs Next's request scope;
 *      here it is replaced by a jar that records every set() WITH its options, and Next's own serializer
 *      (@edge-runtime/cookies stringifyCookie, the one ResponseCookies uses) turns them into the Set-Cookie line a
 *      browser would receive. This is level L2 (route handler). A real-browser check (L4) is separate.
 * 7C — the raw session token is never persisted or logged: only SHA-256(token) is stored, every text column of every
 *      table is swept for the raw value (SQLite), the stored digest cannot be replayed as a token, and no log line or
 *      response body carries it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

type CookieSet = { name: string; value: string; options: Record<string, unknown> };
const jar = vi.hoisted(() => ({ sets: [] as CookieSet[], current: new Map<string, string>() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    set: (name: string, value: string, options: Record<string, unknown> = {}) => {
      jar.sets.push({ name, value, options });
      if (value) jar.current.set(name, value);
      else jar.current.delete(name);
    },
    get: (name: string) => (jar.current.has(name) ? { name, value: jar.current.get(name)! } : undefined),
  }),
}));

import { NextRequest } from "next/server";
import { stringifyCookie } from "next/dist/compiled/@edge-runtime/cookies";
import { prisma } from "@/server/db/client";
import { SESSION_COOKIE } from "@/constants/auth";
import { hashPassword } from "@/server/auth/password";
import { hashToken, validateSession } from "@/server/auth/session";
import { issuePasswordToken } from "@/server/auth/passwordTokens";
import { setLogSink } from "@/server/observability/log";
import { POST as loginRoute } from "@/app/api/auth/login/route";
import { POST as logoutRoute } from "@/app/api/auth/logout/route";

const RUN = Date.now().toString(36);
const PASSWORD = "Cookie#Check-42";
const EMAIL = `cookie-${RUN}@cookie.test`;
const pg = process.env.TEST_DATABASE_URL?.startsWith("postgres");
let orgId: string, userId: string;

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Cookie Org ${RUN}` } })).id;
  userId = (await prisma.user.create({ data: { organizationId: orgId, email: EMAIL, name: "Cookie", passwordHash: await hashPassword(PASSWORD) } })).id;
});
let lines: string[] = [];
let restoreSink: () => void = () => undefined;
beforeEach(() => {
  jar.sets.length = 0;
  jar.current.clear();
  lines = [];
  restoreSink = setLogSink((_level, line) => lines.push(line));
  vi.stubEnv("RATE_LIMIT_DISABLED", "true");
});
afterEach(() => {
  restoreSink();
  vi.unstubAllEnvs();
});
afterAll(async () => { await prisma.$disconnect(); });

/** A browser POST from the deployment's own origin (or `origin` when given). */
function post(path: string, body: unknown, at = { host: "localhost", origin: "http://localhost" }) {
  const cookie = jar.current.get(SESSION_COOKIE);
  return new NextRequest(`${at.origin.startsWith("https") ? "https" : "http"}://${at.host}${path}`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { host: at.host, origin: at.origin, "x-forwarded-for": "198.51.100.40", "user-agent": "vitest", ...(cookie ? { cookie: `${SESSION_COOKIE}=${cookie}` } : {}) },
  });
}
const sessionSets = () => jar.sets.filter((s) => s.name === SESSION_COOKIE);
const setCookieLine = (s: CookieSet) => stringifyCookie({ name: s.name, value: s.value, ...s.options } as Parameters<typeof stringifyCookie>[0]);

async function signIn(at?: { host: string; origin: string }) {
  const res = await loginRoute(post("/api/auth/login", { email: EMAIL, password: PASSWORD }, at));
  const body = await res.text();
  return { res, body, json: JSON.parse(body) as { ok: boolean; data?: { expiresAt: string } } };
}

describe("7B: session cookie attributes (L2, real route handlers)", () => {
  it("sign-in sets one cookie: HttpOnly, SameSite=Lax, Path=/, host-only (no Domain), expiring with the session", async () => {
    const { res, json } = await signIn();
    expect(res.status).toBe(200);
    const sets = sessionSets();
    expect(sets).toHaveLength(1);
    const [c] = sets;
    expect(c.options).toMatchObject({ httpOnly: true, sameSite: "lax", path: "/" });
    expect(c.options.domain).toBeUndefined(); // host-only: never sent to sibling subdomains
    expect(c.options.maxAge).toBeUndefined();
    const row = await prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(c.value) } });
    expect((c.options.expires as Date).getTime()).toBe(row.expiresAt.getTime());
    expect(new Date(json.data!.expiresAt).getTime()).toBe(row.expiresAt.getTime());
    const line = setCookieLine(c);
    expect(line).toMatch(/; HttpOnly/);
    expect(line).toMatch(/; SameSite=lax/i);
    expect(line).toMatch(/; Path=\//);
    expect(line).not.toMatch(/Domain=/i);
    expect(line).toMatch(/; Expires=/);
  });

  it("outside production the cookie is not Secure (http://localhost development must work)", async () => {
    await signIn();
    expect(sessionSets()[0].options.secure).toBe(false);
    expect(setCookieLine(sessionSets()[0])).not.toMatch(/; Secure/);
  });

  it("in production the cookie is Secure", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { res } = await signIn({ host: "pos.example.com", origin: "https://pos.example.com" });
    expect(res.status).toBe(200);
    const [c] = sessionSets();
    expect(c.options).toMatchObject({ secure: true, httpOnly: true, sameSite: "lax", path: "/" });
    expect(setCookieLine(c)).toMatch(/; Secure/);
  });

  it("in production a plain-http origin is refused instead of relaxing Secure (no cookie is set)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const { res } = await signIn({ host: "pos.example.com", origin: "http://pos.example.com" });
    expect(res.status).toBe(422);
    expect(sessionSets()).toHaveLength(0);
  });

  it("sign-out clears the cookie (empty, Max-Age=0, same flags) and invalidates the session server-side", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await signIn({ host: "pos.example.com", origin: "https://pos.example.com" });
    const token = jar.current.get(SESSION_COOKIE)!;
    const out = await logoutRoute(post("/api/auth/logout", {}, { host: "pos.example.com", origin: "https://pos.example.com" }));
    expect(out.status).toBe(200);
    const cleared = sessionSets()[1];
    expect(cleared.value).toBe("");
    expect(cleared.options).toMatchObject({ maxAge: 0, httpOnly: true, sameSite: "lax", secure: true, path: "/" });
    expect(setCookieLine(cleared)).toMatch(/Max-Age=0/);
    expect((await prisma.session.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } })).revokedAt).not.toBeNull();
    expect(await validateSession(prisma, token)).toBeNull(); // a copy of the old cookie is dead
  });

  it("CSRF: a cross-origin sign-in sets no cookie, and a cross-origin sign-out neither clears the cookie nor ends the session", async () => {
    const evil = { host: "localhost", origin: "https://evil.example" };
    expect((await signIn(evil)).res.status).toBe(403);
    expect(sessionSets()).toHaveLength(0);

    await signIn();
    const token = jar.current.get(SESSION_COOKIE)!;
    expect((await logoutRoute(post("/api/auth/logout", {}, evil))).status).toBe(403);
    expect(sessionSets()).toHaveLength(1); // only the sign-in's
    expect((await validateSession(prisma, token))?.userId).toBe(userId);
  });

  it("a refused sign-in sets no cookie", async () => {
    const res = await loginRoute(post("/api/auth/login", { email: EMAIL, password: "Wrong#Guess-99" }));
    expect(res.status).toBe(401);
    expect(sessionSets()).toHaveLength(0);
  });
});

/** Every TEXT column of every table that contains `needle` (SQLite test database). */
async function sweep(needle: string): Promise<string[]> {
  const tables = await prisma.$queryRawUnsafe<Array<{ name: string }>>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  const hits: string[] = [];
  for (const { name } of tables) {
    const cols = (await prisma.$queryRawUnsafe<Array<{ name: string; type: string }>>(`PRAGMA table_info("${name}")`)).filter((c) => /TEXT|CHAR|CLOB|JSON/i.test(c.type));
    if (!cols.length) continue;
    const where = cols.map((c) => `instr(CAST("${c.name}" AS TEXT), ?) > 0`).join(" OR ");
    const [row] = await prisma.$queryRawUnsafe<Array<{ n: bigint | number }>>(`SELECT COUNT(*) AS n FROM "${name}" WHERE ${where}`, ...cols.map(() => needle));
    if (Number(row.n) > 0) hits.push(name);
  }
  return hits;
}

describe("7C: raw session tokens are never persisted or logged", () => {
  it("only SHA-256(token) is stored; the token is 32 random bytes; the row holds no raw copy", async () => {
    const { body } = await signIn();
    const token = jar.current.get(SESSION_COOKIE)!;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/); // base64url of 32 bytes
    const digest = createHash("sha256").update(token).digest("hex");
    const row = await prisma.session.findUniqueOrThrow({ where: { tokenHash: digest } });
    expect(row.tokenHash).toBe(hashToken(token));
    expect(row.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(body).not.toContain(token); // the response body never carries it (only the cookie does)
  });

  it.skipIf(pg)("no text column in any table contains the raw session token or the raw reset-link token (whole-database sweep)", async () => {
    await signIn();
    const token = jar.current.get(SESSION_COOKIE)!;
    await validateSession(prisma, token, { activity: true }); // an authenticated request
    const reset = await issuePasswordToken(prisma, { organizationId: orgId, userId, purpose: "RESET" });
    await logoutRoute(post("/api/auth/logout", {}));
    expect(await sweep(token)).toEqual([]);
    expect(await sweep(reset.token)).toEqual([]);
    // Control: the sweep does find what IS stored (the digest), so an empty result is meaningful.
    expect(await sweep(hashToken(token))).toContain("Session");
  });

  it("validation uses the digest: the stored hash, a modified token or an empty value never authenticate", async () => {
    await signIn();
    const token = jar.current.get(SESSION_COOKIE)!;
    expect((await validateSession(prisma, token))?.userId).toBe(userId);
    expect(await validateSession(prisma, hashToken(token))).toBeNull(); // a leaked database row cannot be replayed
    const flipped = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
    expect(await validateSession(prisma, flipped)).toBeNull();
    expect(await validateSession(prisma, ` ${token}`)).toBeNull();
    expect(await validateSession(prisma, "")).toBeNull();
    expect(await validateSession(prisma, undefined)).toBeNull();
  });

  it("no log line written during sign-in, use, a failed sign-in or sign-out contains the raw token", async () => {
    vi.stubEnv("LOG_LEVEL", "debug");
    await signIn();
    const token = jar.current.get(SESSION_COOKIE)!;
    await validateSession(prisma, token, { activity: true });
    await loginRoute(post("/api/auth/login", { email: EMAIL, password: "Wrong#Guess-99" }));
    await logoutRoute(post("/api/auth/logout", {}));
    expect(lines.length).toBeGreaterThan(0); // the sink did capture the flow's logging
    for (const l of lines) expect(l).not.toContain(token);
  });
});
