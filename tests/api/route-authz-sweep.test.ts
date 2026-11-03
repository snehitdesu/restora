/**
 * Stage A4 route authorization sweep: every createRouter route, called over its real HTTP handler as each caller,
 * with the router's gate decision and every service assertCan observed (test probes).
 *
 * Callers: no session; OWNER and ADMIN (organization-wide); AREA_MANAGER, MANAGER, STORE, KITCHEN, CAPTAIN,
 * CASHIER and ACCOUNTANT at outlet A1; a MANAGER at outlet A2 (another outlet); the OWNER of another organization.
 * Each request is sent twice: naming outlet A1 (query / body outletId) and naming no outlet. Step-up routes get a
 * fresh step-up on the calling session first, so the request reaches the gate and the service.
 *
 * Phase 1 (report): the gate only records. Checks: no session → 401; another organization's Owner naming A1 → 403/404;
 * the gate never refuses a request whose service allowed the declared permission at the same outlet (over-restriction);
 * a gate refusal that still answered 2xx is only one of the documented empty answers.
 * Phase 2 (enforce): every refusal is the router's own 403 (details.layer = "route"); every allowed request is not.
 *
 * Coverage note: path ids are not real records, so record-level service checks are mostly not reached here (they
 * answer 404 first). Those checks are covered by the domain route suites; this sweep proves the route layer.
 */
import fs from "node:fs";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { prisma } from "@/server/db/client";
import { hashToken, createSession } from "@/server/auth/session";
import { __setAssertProbe, OWNER_ONLY, PERMISSION_SCOPE, type AssertProbeEvent, type Permission } from "@/server/auth/rbac";
import { __setRouteGateProbe, type RouteGateDecision } from "@/server/api/router";
import { REPORTS } from "@/server/services/reports";
import { call, sessionFor } from "./routeSupport";
import { routeFiles, type ParsedRoute } from "./routeTable";

const RUN = Date.now().toString(36);
const CALLERS = ["OWNER", "ADMIN", "AREA_MANAGER", "MANAGER", "STORE", "KITCHEN", "CAPTAIN", "CASHIER", "ACCOUNTANT", "MANAGER@A2", "FOREIGN_OWNER"] as const;
type Caller = (typeof CALLERS)[number] | "NONE";
type Variant = "outlet" | "none";
type Result = { file: string; method: string; path: string; caller: Caller; variant: Variant; mode: "report" | "enforce"; status: number; layer?: string; gate: RouteGateDecision | null; asserts: AssertProbeEvent[]; declared: string };

/**
 * Gate refusals that the service answered with 2xx in report mode: list reads that return an empty page to a
 * caller holding none of the permission (no data is shown either way; enforcing turns the empty page into 403).
 * Keyed "file METHOD path caller variant"; filled from the sweep and each entry justified.
 */
const EXPECTED_EMPTY_ANSWERS = new Set<string>([
  // Linked-desktop outlet list: the service filters to outlets where the caller holds order.view; Store holds it nowhere.
  "sync/[[...path]]/route.ts GET outlets STORE outlet",
  "sync/[[...path]]/route.ts GET outlets STORE none",
]);

/**
 * The other accepted report-mode difference: a caller names an outlet they have no access to (the Manager of A2
 * naming A1) on an organization-level read the service answers without looking at the outlet. The same request
 * naming no outlet is allowed by the gate; enforcing refuses only the request that names a foreign-access outlet.
 */
function namesInaccessibleOutlet(r: Result): boolean {
  if (r.caller !== "MANAGER@A2" || r.variant !== "outlet") return false;
  const plain = results.find((x) => x.mode === r.mode && x.file === r.file && x.method === r.method && x.path === r.path && x.caller === r.caller && x.variant === "none");
  return Boolean(plain?.gate?.allowed);
}

/** Routes whose service permission depends on the requested item (the metric / the report); the declaration is the union. */
const DYNAMIC_PERMISSION_ROUTES = new Set(["analytics/[[...path]]/route.ts GET :metric", "reports/[[...path]]/route.ts GET :id"]);
/** The outlet the gate evaluated a declared permission at: catalogue permissions are organization-level. */
const gateOutlet = (p: string, r: Result) => (PERMISSION_SCOPE[p as Permission] === "catalogue" ? undefined : r.gate!.outletId);

let orgA: string, orgB: string, A1: string, A2: string;
const sessions = new Map<Caller, string>();
/** Routes that end the calling session (terminal lock, a desktop revoking itself): called with a disposable session of the same user. */
const SESSION_ENDING = new Set(["auth/pin/[[...path]]/route.ts POST lock", "sync/[[...path]]/route.ts POST device/revoke"]);
/** Sessions some other route revoked (must stay empty: the sweep would otherwise read 401s as answers). */
const revokedBy: string[] = [];

async function disposableSession(token: string): Promise<string> {
  const s = await prisma.session.findUnique({ where: { tokenHash: hashToken(token) }, select: { userId: true } });
  return (await createSession(prisma, s!.userId)).token;
}
const results: Result[] = [];
const files = routeFiles().filter((f) => f.kind === "router");
const reportId = Object.keys(REPORTS)[0];

function concretePath(p: string): string {
  return p
    .split("/")
    .map((s) => (s === ":outletId" ? A1 : s === ":metric" ? "sales-summary" : s === ":kind" ? "materials" : s.startsWith(":") ? "sweep-missing-id" : s))
    .join("/");
}

async function freshStepUp(token: string, scope: string) {
  await prisma.session.updateMany({ where: { tokenHash: hashToken(token) }, data: { reauthScope: scope, reauthExpiresAt: new Date(Date.now() + 5 * 60_000) } });
}

async function sweepFile(file: (typeof files)[number], mode: "report" | "enforce") {
  const mod = await import(/* @vite-ignore */ file.abs.split("\\").join("/"));
  const desktop = file.file.startsWith("cloud/");
  const saved = { d: process.env.AHAROS_DESKTOP, f: process.env.AHAROS_DESKTOP_FEATURES };
  if (desktop) { process.env.AHAROS_DESKTOP = "1"; process.env.AHAROS_DESKTOP_FEATURES = "cloudSync"; }
  try {
    for (const r of file.routes) {
      if (r.public) continue;
      const declared = r.access ?? (r.permission ?? []).join("|");
      const reportPath = r.path === ":id" && file.file.startsWith("reports/") ? reportId : concretePath(r.path);
      for (const caller of ["NONE", ...CALLERS] as Caller[]) {
        for (const variant of (caller === "NONE" ? ["outlet"] : ["outlet", "none"]) as Variant[]) {
          const own = sessions.get(caller);
          const token = own && SESSION_ENDING.has(`${file.file} ${r.method} ${r.path}`) ? await disposableSession(own) : own;
          if (token && r.reauth) await freshStepUp(token, r.reauth);
          const named = variant === "outlet";
          const path = r.method === "GET" && named ? `${reportPath}?outletId=${A1}` : reportPath;
          const body = r.method === "GET" ? undefined : named ? { outletId: A1 } : {};
          let gate: RouteGateDecision | null = null;
          const asserts: AssertProbeEvent[] = [];
          __setRouteGateProbe((d) => { gate = d; });
          __setAssertProbe((e) => { asserts.push(e); });
          let res: Awaited<ReturnType<typeof call>>;
          try {
            res = await call(mod, r.method, path, { session: token, body, headers: { "idempotency-key": `sweep-${RUN}-${results.length}` } });
          } finally {
            __setRouteGateProbe(null);
            __setAssertProbe(null);
          }
          const layer = (res.json as { error?: { details?: { layer?: string } } } | null)?.error?.details?.layer;
          results.push({ file: file.file, method: r.method, path: r.path, caller, variant, mode, status: res.status, layer, gate, asserts, declared });
          if (own && token === own && (await prisma.session.findUnique({ where: { tokenHash: hashToken(own) }, select: { revokedAt: true } }))?.revokedAt) {
            revokedBy.push(`${file.file} ${r.method} ${r.path} ${caller}`);
            sessions.set(caller, await disposableSession(own));
          }
        }
      }
    }
  } finally {
    if (desktop) {
      if (saved.d === undefined) delete process.env.AHAROS_DESKTOP; else process.env.AHAROS_DESKTOP = saved.d;
      if (saved.f === undefined) delete process.env.AHAROS_DESKTOP_FEATURES; else process.env.AHAROS_DESKTOP_FEATURES = saved.f;
    }
  }
}

const keyOf = (r: Result) => `${r.file} ${r.method} ${r.path} ${r.caller} ${r.variant}`;
const declaredPerms = (r: Result) => (r.declared === "signed-in" ? [] : r.declared.split("|"));

beforeAll(async () => {
  vi.stubEnv("RATE_LIMIT_DISABLED", "true");
  orgA = (await prisma.organization.create({ data: { name: `A4 sweep A ${RUN}` } })).id;
  orgB = (await prisma.organization.create({ data: { name: `A4 sweep B ${RUN}` } })).id;
  A1 = (await prisma.outlet.create({ data: { organizationId: orgA, code: `A1${RUN}`, name: "Outlet A1" } })).id;
  A2 = (await prisma.outlet.create({ data: { organizationId: orgA, code: `A2${RUN}`, name: "Outlet A2" } })).id;
  await prisma.outlet.create({ data: { organizationId: orgB, code: `B1${RUN}`, name: "Outlet B1" } });
  for (const c of CALLERS) {
    if (c === "FOREIGN_OWNER") sessions.set(c, await sessionFor(orgB, "OWNER", null));
    else if (c === "MANAGER@A2") sessions.set(c, await sessionFor(orgA, "MANAGER", A2));
    else sessions.set(c, await sessionFor(orgA, c, c === "OWNER" || c === "ADMIN" ? null : A1));
  }
});

afterAll(async () => {
  vi.unstubAllEnvs();
  if (process.env.ROUTE_SWEEP_REPORT) fs.writeFileSync(process.env.ROUTE_SWEEP_REPORT, JSON.stringify(results));
  await prisma.$disconnect();
});

describe("Stage A4 route sweep — report mode (the gate records, responses unchanged)", () => {
  for (const f of files) {
    it(`sweeps ${f.file}`, async () => {
      vi.stubEnv("ROUTE_AUTHZ_MODE", "report");
      await sweepFile(f, "report");
    }, 600_000);
  }

  it("no route outside the session-ending ones revoked the caller's session", () => {
    expect(revokedBy).toEqual([]);
  });

  it("no session is 401 on every non-public route", () => {
    const bad = results.filter((r) => r.mode === "report" && r.caller === "NONE" && r.status !== 401).map((r) => `${keyOf(r)} → ${r.status}`);
    expect(bad).toEqual([]);
  });

  it("another organization's Owner naming outlet A1 is refused (403/404) everywhere, before the gate", () => {
    const bad = results.filter((r) => r.mode === "report" && r.caller === "FOREIGN_OWNER" && r.variant === "outlet" && ![403, 404].includes(r.status)).map((r) => `${keyOf(r)} → ${r.status}`);
    expect(bad).toEqual([]);
    expect(results.filter((r) => r.caller === "FOREIGN_OWNER" && r.variant === "outlet" && r.gate !== null).map(keyOf)).toEqual([]);
  });

  it("the gate never refuses a request whose service allowed the declared permission at the same outlet (no over-restriction)", () => {
    const bad = results
      .filter((r) => r.mode === "report" && r.gate && !r.gate.allowed)
      .filter((r) => r.asserts.some((a) => declaredPerms(r).includes(a.permission) && a.allowed && a.outletId === gateOutlet(a.permission, r)))
      .map((r) => `${keyOf(r)} gate=${r.declared} asserts=${JSON.stringify(r.asserts)}`);
    expect(bad).toEqual([]);
  });

  it("a gate refusal that still answered 2xx is a documented empty answer or names an outlet the caller cannot access", () => {
    const bad = results
      .filter((r) => r.mode === "report" && r.gate && !r.gate.allowed && r.status < 300 && !EXPECTED_EMPTY_ANSWERS.has(keyOf(r)) && !namesInaccessibleOutlet(r))
      .map((r) => `${keyOf(r)} → ${r.status}`);
    expect(bad).toEqual([]);
  });

  it("the gate allows a request whose service then refuses the declared permission there only on the per-item (dynamic) routes", () => {
    const bad = results
      .filter((r) => r.mode === "report" && r.gate?.allowed && r.status === 403)
      .filter((r) => r.asserts.some((a) => declaredPerms(r).includes(a.permission) && !a.allowed && a.outletId === gateOutlet(a.permission, r)))
      .filter((r) => !DYNAMIC_PERMISSION_ROUTES.has(`${r.file} ${r.method} ${r.path}`))
      .map(keyOf);
    expect(bad).toEqual([]);
  });
});

describe("Stage A4 route sweep — enforce mode (the gate refuses before the handler)", () => {
  for (const f of files) {
    it(`sweeps ${f.file}`, async () => {
      vi.stubEnv("ROUTE_AUTHZ_MODE", "enforce");
      await sweepFile(f, "enforce");
    }, 600_000);
  }

  it("every gate refusal is the router's own 403, and no allowed request is refused by the router", () => {
    const enforce = results.filter((r) => r.mode === "enforce" && r.gate);
    const refusedWrong = enforce.filter((r) => !r.gate!.allowed && !(r.status === 403 && r.layer === "route")).map((r) => `${keyOf(r)} → ${r.status} ${r.layer ?? ""}`);
    const allowedRefused = enforce.filter((r) => r.gate!.allowed && r.layer === "route").map(keyOf);
    expect(refusedWrong).toEqual([]);
    expect(allowedRefused).toEqual([]);
  });

  it("enforcing changes no answer the gate allows: same status as report mode for every allowed request", () => {
    const report = new Map(results.filter((r) => r.mode === "report").map((r) => [keyOf(r), r]));
    const changed = results
      .filter((r) => r.mode === "enforce" && (r.gate === null || r.gate.allowed))
      // A write that succeeded in report mode changed state (a check-in, a created record): repeating it may differ.
      .filter((r) => { const before = report.get(keyOf(r)); return before && before.status !== r.status && !(r.method !== "GET" && before.status < 300); })
      .map((r) => `${keyOf(r)} report ${report.get(keyOf(r))!.status} → enforce ${r.status}`);
    expect(changed).toEqual([]);
  });

  it("a Manager of outlet A2 naming outlet A1 never succeeds on a permission route", () => {
    const bad = results.filter((r) => r.mode === "enforce" && r.caller === "MANAGER@A2" && r.variant === "outlet" && r.declared !== "signed-in" && r.status < 300).map((r) => `${keyOf(r)} → ${r.status}`);
    expect(bad).toEqual([]);
  });

  it("the Owner is never refused by the router; the Admin only where every declared permission is Owner-only", () => {
    const ownerOnly = new Set<string>(OWNER_ONLY); // the registry's Owner-only list (Stage A5 added vendor.approve and recipe.approve)
    const owner = results.filter((r) => r.mode === "enforce" && r.caller === "OWNER" && r.layer === "route").map(keyOf);
    const admin = results.filter((r) => r.mode === "enforce" && r.caller === "ADMIN" && r.layer === "route" && !declaredPerms(r).every((p) => ownerOnly.has(p))).map(keyOf);
    expect(owner).toEqual([]);
    expect(admin).toEqual([]);
  });

  it("no session is still 401 everywhere; another organization's Owner still 403/404", () => {
    expect(results.filter((r) => r.mode === "enforce" && r.caller === "NONE" && r.status !== 401).map(keyOf)).toEqual([]);
    expect(results.filter((r) => r.mode === "enforce" && r.caller === "FOREIGN_OWNER" && r.variant === "outlet" && ![403, 404].includes(r.status)).map(keyOf)).toEqual([]);
  });
});

// Keep ParsedRoute referenced for readers of the table type.
export type { ParsedRoute };
