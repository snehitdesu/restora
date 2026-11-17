/**
 * AUTH-04 (failed sign-in auditing) and AUTH-08 (non-enumerating sign-in errors), against the test database.
 *
 *  - Unknown address, wrong password and deactivated account answer the SAME 401 body (status, code, message) and
 *    never create a session; the real reason is kept internally (audit row / log / metric).
 *  - A refusal against a real account writes one LOGIN_FAILED row in its organization (reason + request id; no
 *    password, hash or address); an unknown address writes no row (log only) — nobody can fill an audit log.
 *  - A failing audit write still answers the generic 401 (never a 500) and is reported at error level.
 *  - Legacy bcrypt hashes are upgraded to scrypt on a successful sign-in (AUTH-06).
 *  - The sign-in route's rate limit still applies, and a throttled attempt is logged as such.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import bcrypt from "bcryptjs";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "@/server/db/client";
import { fail } from "@/server/api/respond";
import { hashPassword, passwordScheme, verifyPassword } from "@/server/auth/password";
import { loginWithPassword, SignInFailedError, signInSubjectRef, SIGN_IN_FAILED_MESSAGE } from "@/server/auth/login";
import { setLogSink, withRequestContext } from "@/server/observability/log";
import { resetRateLimitStoreForTests } from "@/server/api/rateLimit";
import { POST as loginRoute } from "@/app/api/auth/login/route";

const RUN = Date.now().toString(36);
const PASSWORD = "Sign-In-Test-9";
const email = (who: string) => `${who}-${RUN}@signin.test`;
let orgId: string;
const ids: Record<string, string> = {};

beforeAll(async () => {
  orgId = (await prisma.organization.create({ data: { name: `Sign-in Org ${RUN}` } })).id;
  const hash = await hashPassword(PASSWORD);
  for (const who of ["active", "inactive", "concurrent"]) {
    ids[who] = (await prisma.user.create({ data: { organizationId: orgId, email: email(who), name: who, passwordHash: hash, active: who !== "inactive" } })).id;
  }
  // An account created before AUTH-06: bcrypt cost 10, as every existing install has.
  ids.legacy = (await prisma.user.create({ data: { organizationId: orgId, email: email("legacy"), name: "legacy", passwordHash: await bcrypt.hash(PASSWORD, 10) } })).id;
});

afterAll(async () => { await prisma.$disconnect(); });

let lines: string[] = [];
let restoreSink: () => void = () => undefined;
beforeEach(() => {
  lines = [];
  restoreSink = setLogSink((_level, line) => lines.push(line));
});
afterEach(() => {
  restoreSink();
  vi.unstubAllEnvs();
  resetRateLimitStoreForTests();
});

const failedRows = (userId: string) => prisma.auditLog.findMany({ where: { organizationId: orgId, action: "LOGIN_FAILED", entityId: userId }, orderBy: { createdAt: "asc" } });
const sessions = (userId: string) => prisma.session.count({ where: { userId } });
const attempt = (who: string, password: string) => loginWithPassword(prisma, { email: who.includes("@") ? who : email(who), password }, { ip: "198.51.100.4", userAgent: "vitest" });
const refusal = async (p: Promise<unknown>) => {
  const e = await p.then(() => { throw new Error("sign-in unexpectedly succeeded"); }, (err: unknown) => err);
  expect(e).toBeInstanceOf(SignInFailedError);
  return e as SignInFailedError;
};

describe("AUTH-08: one externally visible failure", () => {
  it("unknown address, wrong password and deactivated account (even with the right password) are indistinguishable to the caller", async () => {
    const cases = {
      unknown: await refusal(attempt(`ghost-${RUN}@signin.test`, PASSWORD)),
      wrongPassword: await refusal(attempt("active", "Wrong-Password-1")),
      inactiveRightPassword: await refusal(attempt("inactive", PASSWORD)),
      inactiveWrongPassword: await refusal(attempt("inactive", "Wrong-Password-1")),
    };
    const external = await Promise.all(Object.values(cases).map(async (e) => {
      const res = fail(e);
      return { status: res.status, headers: [...res.headers.entries()].filter(([k]) => k !== "date"), body: await res.text() };
    }));
    for (const r of external) expect(r).toEqual(external[0]);
    expect(external[0].status).toBe(401);
    expect(JSON.parse(external[0].body)).toEqual({ ok: false, error: { code: "UnauthorizedError", message: SIGN_IN_FAILED_MESSAGE } });
    expect(external[0].body).not.toMatch(/inactive|unknown|exist|disabled|suspend|reason/i);
    // ...while the internal classification is kept.
    expect(Object.fromEntries(Object.entries(cases).map(([k, e]) => [k, e.reason]))).toEqual({
      unknown: "unknown_account", wrongPassword: "invalid_password", inactiveRightPassword: "inactive_account", inactiveWrongPassword: "invalid_password",
    });
  });

  it("no failure creates a session; a deactivated account with the right password gets none either", async () => {
    const before = { inactive: await sessions(ids.inactive), active: await sessions(ids.active) };
    await refusal(attempt("inactive", PASSWORD));
    await refusal(attempt("active", "Wrong-Password-1"));
    expect(await sessions(ids.inactive)).toBe(before.inactive);
    expect(await sessions(ids.active)).toBe(before.active);
  });

  it("through the HTTP route: same status, body and no Set-Cookie for unknown vs deactivated", async () => {
    vi.stubEnv("RATE_LIMIT_DISABLED", "true");
    const post = (body: unknown) => loginRoute(new NextRequest("http://localhost/api/auth/login", { method: "POST", body: JSON.stringify(body), headers: { host: "localhost", origin: "http://localhost", "x-forwarded-for": "198.51.100.5" } }));
    const a = await post({ email: `ghost2-${RUN}@signin.test`, password: PASSWORD });
    const b = await post({ email: email("inactive"), password: PASSWORD });
    expect([a.status, b.status]).toEqual([401, 401]);
    expect(await a.json()).toEqual(await b.json());
    expect(a.headers.get("set-cookie")).toBeNull();
    expect(b.headers.get("set-cookie")).toBeNull();
  });
});

describe("AUTH-04: failed sign-ins are audited", () => {
  it("a wrong password writes one LOGIN_FAILED row with the reason and request id — no password, hash or address", async () => {
    const before = (await failedRows(ids.active)).length;
    await withRequestContext({ requestId: `req-${RUN}` }, () => refusal(attempt("active", "Wrong-Password-1")));
    const rows = await failedRows(ids.active);
    expect(rows.length).toBe(before + 1);
    const row = rows[rows.length - 1];
    expect(row).toMatchObject({ actorId: null, entityType: "User", entityId: ids.active, ip: "198.51.100.4", userAgent: "vitest" });
    expect(JSON.parse(row.after!)).toEqual({ reason: "invalid_password", requestId: `req-${RUN}` });
    const text = JSON.stringify(row);
    for (const secret of ["Wrong-Password-1", PASSWORD, email("active"), "$scrypt$", "$2a$"]) expect(text).not.toContain(secret);
  });

  it("a deactivated account is audited as such (internally)", async () => {
    await refusal(attempt("inactive", PASSWORD));
    const rows = await failedRows(ids.inactive);
    expect(JSON.parse(rows[rows.length - 1].after!).reason).toBe("inactive_account");
  });

  it("an unknown address writes no audit row, only a log line with a keyed reference instead of the address", async () => {
    const ghost = `ghost3-${RUN}@signin.test`;
    const before = await prisma.auditLog.count({ where: { action: "LOGIN_FAILED" } });
    await refusal(attempt(ghost, PASSWORD));
    expect(await prisma.auditLog.count({ where: { action: "LOGIN_FAILED" } })).toBe(before);
    const line = lines.find((l) => l.includes("unknown_account"))!;
    expect(line).toContain('"event":"auth_failure"');
    expect(line).toContain(signInSubjectRef(ghost));
    expect(line).not.toContain(ghost);
    expect(line).not.toContain(PASSWORD);
  });

  it("no log line of any refusal contains the password, the address or a hash", async () => {
    await refusal(attempt("active", "Wrong-Password-1"));
    await refusal(attempt("inactive", PASSWORD));
    const all = lines.join("\n");
    expect(all).toContain("invalid_password");
    for (const secret of ["Wrong-Password-1", PASSWORD, email("active"), email("inactive"), "$scrypt$", "$2a$"]) expect(all).not.toContain(secret);
  });

  it("a successful sign-in writes LOGIN, never LOGIN_FAILED", async () => {
    const before = (await failedRows(ids.active)).length;
    const res = await attempt("active", PASSWORD);
    expect(res.user.id).toBe(ids.active);
    expect((await failedRows(ids.active)).length).toBe(before);
    expect(await prisma.auditLog.count({ where: { action: "LOGIN", entityId: ids.active } })).toBeGreaterThan(0);
  });

  it("concurrent failures each leave exactly one complete row and no session", async () => {
    const before = (await failedRows(ids.concurrent)).length;
    const sessionsBefore = await sessions(ids.concurrent);
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => attempt("concurrent", "Wrong-Password-1")));
    expect(results.every((r) => r.status === "rejected" && r.reason instanceof SignInFailedError)).toBe(true);
    const rows = (await failedRows(ids.concurrent)).slice(before);
    expect(rows).toHaveLength(6);
    for (const r of rows) expect(JSON.parse(r.after!).reason).toBe("invalid_password");
    expect(await sessions(ids.concurrent)).toBe(sessionsBefore);
  });

  it("if the audit row cannot be written the caller still gets the generic 401 (not a 500) and the failure is reported", async () => {
    const broken = new Proxy(prisma, {
      get(target, prop) {
        if (prop === "auditLog") return { create: async () => { throw new Error("audit table unavailable"); } };
        return Reflect.get(target, prop);
      },
    }) as PrismaClient;
    const e = await refusal(loginWithPassword(broken, { email: email("active"), password: "Wrong-Password-1" }));
    expect(fail(e).status).toBe(401);
    expect(e.message).toBe(SIGN_IN_FAILED_MESSAGE);
    expect(lines.some((l) => l.includes("auth_audit_write_failed"))).toBe(true);
  });
});

describe("AUTH-06 at sign-in: legacy hashes are upgraded", () => {
  it("a bcrypt account signs in, its hash becomes scrypt, and the same password keeps working", async () => {
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: ids.legacy } })).passwordHash;
    expect(passwordScheme(before)).toBe("bcrypt");
    await refusal(attempt("legacy", "Wrong-Password-1"));
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids.legacy } })).passwordHash).toBe(before); // a failure upgrades nothing
    await attempt("legacy", PASSWORD);
    const after = (await prisma.user.findUniqueOrThrow({ where: { id: ids.legacy } })).passwordHash;
    expect(passwordScheme(after)).toBe("scrypt");
    expect(await verifyPassword(PASSWORD, after)).toBe(true);
    expect((await attempt("legacy", PASSWORD)).user.id).toBe(ids.legacy);
    await refusal(attempt("legacy", "Wrong-Password-1"));
  });
});

describe("rate limiting still guards the sign-in route", () => {
  it("the per-address limit answers 429 and the throttled attempt is logged as rate_limited (no audit row)", async () => {
    vi.stubEnv("RATE_LIMIT_DISABLED", "");
    resetRateLimitStoreForTests();
    const target = email("active");
    const before = (await failedRows(ids.active)).length;
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      // A different client address each time: the per-address limit cannot be dodged by rotating IPs.
      const res = await loginRoute(new NextRequest("http://localhost/api/auth/login", { method: "POST", body: JSON.stringify({ email: target, password: "Wrong-Password-1" }), headers: { host: "localhost", origin: "http://localhost", "x-forwarded-for": `203.0.113.${i + 20}` } }));
      statuses.push(res.status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect(lines.some((l) => l.includes("rate_limited"))).toBe(true);
    expect((await failedRows(ids.active)).length).toBe(before + 10); // the throttled 11th reached no account
  }, 60_000);
});
