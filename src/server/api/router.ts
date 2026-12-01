/**
 * Tiny table-driven router for thin API route handlers.
 *
 * Each domain exposes one optional catch-all route (`/api/<domain>/[[...path]]`)
 * whose handlers only: authenticate, validate input with Zod, call a service
 * (which enforces RBAC + org/outlet scope), and shape the response. No business
 * logic lives here.
 *
 * - Auth: the session cookie is validated through the same path as everywhere
 *   else (resolveFromToken -> DB-built AccessContext).
 * - Idle timeout: a request flagged as a background poll (x-aharos-background)
 *   is authenticated but does not count as user activity.
 * - Step-up: routes marked `reauth` need a fresh, scoped password confirmation.
 * - CSRF defence-in-depth: state-changing requests with a cross-origin Origin
 *   header are rejected (the cookie is also SameSite=Lax).
 * - Errors are mapped by `fail` (typed domain errors -> status; Zod -> 422;
 *   internals never leak).
 */
import { assertDemoAllows } from "@/server/services/demo";
import { featureKey, recordUsage } from "@/server/ops/usage";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { BACKGROUND_HEADER, SESSION_COOKIE, type ReauthScope } from "@/constants/auth";
import { isKitchenDisplayUser, resolveFromToken, type CurrentUser } from "@/server/auth/current-user";
import { recordSessionActivity } from "@/server/auth/session";
import { requireFreshAuth } from "@/server/auth/reauth";
import { prisma } from "@/server/db/client";
import { type AccessContext, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "@/server/db/scope";
import { ok, fail } from "@/server/api/respond";
import { assertJsonBounds } from "@/server/api/jsonBounds";
import { clientIp, enforceRateLimit, type RatePolicy } from "@/server/api/rateLimit";
import { desktopHostAllowed, missingOriginDecision, trustedForwardedHosts } from "@/server/api/originPolicy";
import { applyTimingHeaders, logSlowRequest, newRequestId } from "@/server/observability/timing";
import { withRequestContext, currentRequestContext, log } from "@/server/observability/log";
import { inc } from "@/server/observability/metrics";
import { recordServerError } from "@/server/observability/alerts";
import { beginRequest } from "@/server/ops/lifecycle";
import { isFeatureEnabled } from "@/server/config/edition";
import type { Feature } from "@/lib/edition";
import { can, explainRefusal, PERMISSIONS, PERMISSION_SCOPE, type Permission } from "@/server/auth/rbac";

type Method = "GET" | "POST" | "PATCH" | "DELETE";
export type HandlerArgs = { ctx: AccessContext; user: CurrentUser; params: Record<string, string>; query: Record<string, string>; body: unknown; req: NextRequest; deviceId?: string };
/**
 * `reauth`: the route is a sensitive action and needs a fresh password
 * confirmation for that scope on the calling session (see server/auth/reauth.ts).
 *
 * Authorization declaration (Stage A4) — every route states exactly one of:
 *  - `permission`: the permission a caller must hold (an array means any one of them). The router checks it with
 *    rbac.can() at the outlet the request names, before the handler runs. Services keep their own assertCan checks:
 *    this is a second, deny-by-default layer, never a replacement.
 *  - `access: "signed-in"`: any signed-in user; the service authorizes per record or for the caller's own data
 *    (own notifications, own PIN, reports whose permission depends on the report, ...).
 *  - `public: true`: no session (pairing redemption, device enrolment).
 * A route with none of them is refused.
 *
 * `device: true` (AUTH-01, docs/security/AUTHENTICATION_SECURITY_AUDIT.md): a linked desktop's device credential
 * (`Authorization: Bearer`, server/sync/device.ts) is accepted on this route. Only the Cloud Sync feed / operations and
 * the forwarded counter payment carry it; on every other route a device credential is not a sign-in (401). It never
 * replaces the route's permission check, and step-up routes stay refused to devices.
 */
export type Route = { method: Method; path: string; handler: (a: HandlerArgs) => Promise<unknown>; rateLimit?: RatePolicy; reauth?: ReauthScope; /** Unauthenticated (pairing redemption / device enroll). */ public?: true; /** Rate-limit public routes by client IP instead of user id. */ rateLimitByIp?: true; /** Kitchen-display poll: counts as activity only for kitchen-only accounts (isKitchenDisplayUser), whatever the headers say. */ kdsIdleExempt?: true; /** Deferred-feature route: 404 in an edition that does not serve it (server/config/edition.ts). */ feature?: Feature; /** Required permission (array: any one of them). */ permission?: Permission | readonly Permission[]; /** Any signed-in user; the service authorizes. */ access?: "signed-in"; /** A linked desktop's device credential is accepted here (AUTH-01); everywhere else it is refused. */ device?: true };

/**
 * Route gate mode. "enforce" refuses with 403 before the handler; "report" evaluates every declaration and records
 * would-be refusals without changing any response.
 *
 * Production (NODE_ENV=production: the hosted server and the packaged desktop, whose server is started with
 * NODE_ENV=production and an allow-listed environment that never carries ROUTE_AUTHZ_MODE) ALWAYS enforces.
 * ROUTE_AUTHZ_MODE=report is honoured only in development and test, for rollout analysis.
 */
export type RouteAuthzMode = "report" | "enforce";
export function routeAuthzMode(env: NodeJS.ProcessEnv = process.env): RouteAuthzMode {
  if (env.NODE_ENV === "production") return "enforce";
  return env.ROUTE_AUTHZ_MODE === "report" ? "report" : "enforce";
}

/** The outlet a request names, by the same fields assertNamedOutletsInOrg reads (path parameter first; a transfer is checked at its sending outlet). */
function requestOutlet(params: Record<string, string>, query: Record<string, string>, body: unknown): string | undefined {
  const b = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  for (const v of [params.outletId, query.outletId, b.outletId, query.fromOutletId, b.fromOutletId]) if (typeof v === "string" && v) return v;
  return undefined;
}

export type RouteGateDecision = { method: Method; route: string; declared: string; outletId?: string; allowed: boolean; mode: RouteAuthzMode };
let routeGateProbe: ((d: RouteGateDecision) => void) | null = null;
/** Test hook: observe every route-gate decision. Never set in production code. */
export function __setRouteGateProbe(probe: ((d: RouteGateDecision) => void) | null): void { routeGateProbe = probe; }

/** Evaluate a route's declaration for the signed-in caller. */
function routeGate(r: Pick<Route, "permission" | "access">, ctx: AccessContext, outletId: string | undefined): { declared: string; allowed: boolean; missing?: string; reason?: string } {
  if (r.access === "signed-in") return { declared: "signed-in", allowed: true };
  if (!r.permission) return { declared: "undeclared", allowed: false, missing: "an authorization declaration" };
  const perms = (Array.isArray(r.permission) ? r.permission : [r.permission]) as Permission[];
  // Catalogue permissions (materials, units, suppliers, recipes) govern the organization's shared catalogue, and
  // their services check them at organization level: the gate does the same, whatever outlet the request names.
  const at = (p: Permission) => (PERMISSION_SCOPE[p] === "catalogue" ? undefined : outletId);
  const allowed = perms.some((p) => can(ctx, p, at(p)));
  // One declared permission: explain the refusal as the service would (Stage A6), e.g. the shared-catalogue rule.
  const reason = !allowed && perms.length === 1 ? explainRefusal(ctx, perms[0], at(perms[0])) : undefined;
  return { declared: perms.join("|"), allowed, missing: perms.join(" or "), reason };
}

const MAX_BODY = 1_000_000;

// ---------------- shared input schemas ----------------

export const listQuery = z.object({
  outletId: z.string().optional(),
  take: z.coerce.number().int().positive().max(200).optional(),
  cursor: z.string().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
});
export const outletQuery = z.object({ outletId: z.string().min(1) });

function match(segs: string[], pattern: string[]): Record<string, string> | null {
  if (segs.length !== pattern.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i].startsWith(":")) params[pattern[i].slice(1)] = decodeURIComponent(segs[i]);
    else if (pattern[i] !== segs[i]) return null;
  }
  return params;
}

/** Origin (scheme://host[:port]) of a configured public URL, or null when unset/invalid. */
function configuredOrigin(v: string | undefined): string | null {
  if (!v?.trim()) return null;
  try {
    return new URL(v.trim()).origin;
  } catch {
    return null;
  }
}

/**
 * Reject state-changing requests that a browser did not send from this deployment (CSRF defence-in-depth). Called by
 * every unsafe method of createRouter / createGuestRouter and by the session / auth routes.
 *
 *  1. Desktop Host (AUTH-05, originPolicy.ts): the desktop server answers only "localhost" / "127.0.0.1", so a
 *     DNS-rebinding page — which is same-origin with itself — is refused before its Origin is even considered.
 *  2. Missing Origin (AUTH-07, missingOriginDecision): allowed only for a non-browser client (no Sec-Fetch-Site) or a
 *     browser that states Sec-Fetch-Site: same-origin. A browser request that omits Origin is no longer a bypass.
 *  3. "null" or malformed Origin: refused (sandboxed frames, data: URLs, privacy redirects — none is a RESTORA page).
 *  4. Same-origin means the Origin's host is the Host the request was addressed to, or one of the X-Forwarded-Host
 *     entries written by a TRUSTED proxy (the last TRUSTED_PROXY_HOPS entries; never on the desktop), or the Origin is
 *     exactly the configured public origin (PUBLIC_BASE_URL / NEXT_PUBLIC_SITE_URL) — a proxy that rewrites Host to
 *     the upstream address and sends no X-Forwarded-Host would otherwise make every sign-in a 403. A cross-site page
 *     cannot forge any of these: its browser sends the attacker's Origin, and it cannot set X-Forwarded-Host without
 *     a CORS preflight that this app never grants. The Referer header is never consulted.
 */
export function assertSameOrigin(req: NextRequest) {
  if (!desktopHostAllowed(req.headers.get("host"))) throw new ForbiddenError("Untrusted host");
  const origin = req.headers.get("origin");
  if (origin === null) {
    if (missingOriginDecision(req.headers.get("sec-fetch-site")) === "allow") return;
    throw new ForbiddenError("Cross-origin request rejected");
  }
  if (origin.trim().toLowerCase() === "null") throw new ForbiddenError("Cross-origin request rejected");
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    throw new ForbiddenError("Invalid Origin header");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new ForbiddenError("Invalid Origin header");
  const hosts = [req.headers.get("host"), ...trustedForwardedHosts(req.headers.get("x-forwarded-host"))]
    .map((h) => h?.trim().toLowerCase())
    .filter(Boolean);
  if (hosts.includes(parsed.host.toLowerCase())) return;
  const trusted = [configuredOrigin(process.env.PUBLIC_BASE_URL), configuredOrigin(process.env.NEXT_PUBLIC_SITE_URL)];
  if (trusted.includes(parsed.origin)) return;
  throw new ForbiddenError("Cross-origin request rejected");
}

/** Request fields that name an outlet (query and JSON body). */
const OUTLET_FIELDS = ["outletId", "fromOutletId", "toOutletId"] as const;

/**
 * Every outlet a request names must belong to the caller's organization:
 * 404 otherwise (a foreign outlet id is not confirmed to exist). Services
 * check outlet MEMBERSHIP (assertOutletAccess), but an org-wide role passes
 * that check for any id, so without this an owner of organization X could
 * create X-owned rows pointing at organization Y's outlet. Ownership only:
 * a transfer may name a sister outlet the sender is not a member of.
 */
export async function assertNamedOutletsInOrg(ctx: AccessContext, query: Record<string, string>, body: unknown) {
  const ids = new Set<string>();
  const take = (src: unknown) => {
    if (!src || typeof src !== "object" || Array.isArray(src)) return;
    for (const f of OUTLET_FIELDS) {
      const v = (src as Record<string, unknown>)[f];
      if (typeof v === "string" && v) ids.add(v);
    }
  };
  take(query);
  take(body);
  if (!ids.size) return;
  const found = await prisma.outlet.findMany({ where: { id: { in: [...ids] }, organizationId: ctx.organizationId }, select: { id: true } });
  if (found.length !== ids.size) throw new NotFoundError("Outlet not found");
}

/** Could some concrete path match both patterns? (Same length; each segment equal or a parameter.) */
function overlaps(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i] || s.startsWith(":") || b[i].startsWith(":"));
}

/**
 * Dispatch takes the FIRST route matching method + path, so a duplicate (or a
 * parameterised pattern placed earlier) would silently shadow a later route —
 * e.g. an unprotected copy of an endpoint that is meant to require step-up
 * re-authentication. Refuse such tables at module load: identical method+path
 * pairs, and overlapping same-method patterns whose protection differs.
 */
export function assertUnambiguousRoutes(routes: Array<Pick<Route, "method" | "path" | "reauth" | "rateLimit" | "public">>): void {
  const segs = routes.map((r) => r.path.split("/").filter(Boolean));
  for (let i = 0; i < routes.length; i++) {
    for (let j = i + 1; j < routes.length; j++) {
      const a = routes[i], b = routes[j];
      if (a.method !== b.method || !overlaps(segs[i], segs[j])) continue;
      const same = segs[i].join("/") === segs[j].join("/");
      if (same || a.reauth !== b.reauth || a.rateLimit !== b.rateLimit || Boolean(a.public) !== Boolean(b.public)) {
        throw new Error(`Ambiguous API routes: ${a.method} "${a.path}" and ${b.method} "${b.path}" can match the same request${same ? "" : " with different protection"}`);
      }
    }
  }
}

/**
 * `opts.feature`: the whole mount belongs to a deferred feature. It (and any route marked `feature`) answers
 * 404 "Unknown endpoint" in an edition that does not serve it, before authentication, as if it did not exist.
 */
/**
 * Refuse a route table, at module load, unless every route states exactly one authorization declaration (Stage A4):
 * a `permission` from the registry (a non-empty list for any-of), `access: "signed-in"`, or `public: true`. A
 * public route may not also carry a permission or signed-in declaration (it never has a session to check).
 */
export function assertDeclaredRoutes(routes: Array<Pick<Route, "method" | "path" | "public" | "permission" | "access">>): void {
  const known = new Set<string>(PERMISSIONS);
  for (const r of routes) {
    const where = `${r.method} "${r.path}"`;
    const kinds = [r.public ? "public" : null, r.access !== undefined ? "access" : null, r.permission !== undefined ? "permission" : null].filter(Boolean);
    if (kinds.length !== 1) throw new Error(`API route ${where} must declare exactly one of permission, access: "signed-in" or public (found ${kinds.length ? kinds.join(" and ") : "none"})`);
    if (r.access !== undefined && r.access !== "signed-in") throw new Error(`API route ${where} has an unknown access declaration "${String(r.access)}"`);
    if (r.permission !== undefined) {
      const perms: readonly unknown[] = Array.isArray(r.permission) ? r.permission : [r.permission];
      if (!perms.length) throw new Error(`API route ${where} declares an empty permission list`);
      for (const p of perms) if (typeof p !== "string" || !known.has(p)) throw new Error(`API route ${where} declares unknown permission "${String(p)}"`);
    }
  }
}

export function createRouter(routes: Route[], opts: { resource?: string; feature?: Feature } = {}) {
  assertUnambiguousRoutes(routes);
  assertDeclaredRoutes(routes);
  const compiled = routes.map((r) => ({ ...r, segs: r.path.split("/").filter(Boolean) }));
  const dispatch = (method: Method) => (req: NextRequest, context: { params: Promise<{ path?: string[] }> }) => {
    const requestId = newRequestId(req.headers.get("x-request-id"));
    return withRequestContext({ requestId, method, path: req.nextUrl.pathname }, () => handle(method, req, context, requestId));
  };
  const handle = async (method: Method, req: NextRequest, context: { params: Promise<{ path?: string[] }> }, requestId: string) => {
    const started = performance.now();
    const path = req.nextUrl.pathname;
    let userId: string | undefined;
    let status = 500;
    // Graceful shutdown: once draining, new requests are refused (the load balancer retries elsewhere).
    const release = beginRequest();
    if (!release) {
      const res = NextResponse.json({ ok: false, error: { code: "ServiceUnavailable", message: "Server is restarting, please retry" } }, { status: 503, headers: { "Retry-After": "5" } });
      applyTimingHeaders(res.headers, requestId, performance.now() - started);
      return res;
    }
    try {
      if (opts.feature && !isFeatureEnabled(opts.feature)) throw new NotFoundError("Unknown endpoint");
      const segs = (await context.params).path ?? [];
      const candidates = compiled.filter((r) => !r.feature || isFeatureEnabled(r.feature)).map((r) => ({ r, params: match(segs, r.segs) })).filter((c) => c.params);
      if (!candidates.length) throw new NotFoundError("Unknown endpoint");
      const hit = candidates.find((c) => c.r.method === method);
      if (!hit) {
        status = 405;
        const res = NextResponse.json({ ok: false, error: { code: "MethodNotAllowed", message: `${method} not allowed` } }, { status: 405, headers: { Allow: [...new Set(candidates.map((c) => c.r.method))].join(", ") } });
        applyTimingHeaders(res.headers, requestId, performance.now() - started);
        return res;
      }

      const background = req.headers.get(BACKGROUND_HEADER) === "1";
      let current = hit.r.public ? null : await resolveFromToken(req.cookies.get(SESSION_COOKIE)?.value, { activity: !background && !hit.r.kdsIdleExempt });
      if (current && hit.r.kdsIdleExempt && isKitchenDisplayUser(current.ctx)) await recordSessionActivity(prisma, current.session);
      // Linked-desktop device tokens exist only where Cloud Sync is served (never on RESTORA Desktop itself), and are a
      // sign-in only on the routes that declare `device: true` (AUTH-01): elsewhere the request stays unauthenticated (401).
      if (!hit.r.public && !current && hit.r.device && isFeatureEnabled("cloudSync")) {
        // Loaded on demand: RESTORA Desktop never loads the Cloud Sync device code (lib/edition.ts).
        const { resolveFromDeviceToken } = await import("@/server/sync/device");
        current = await resolveFromDeviceToken(prisma, req.headers.get("authorization"), { touch: true });
      }
      if (!hit.r.public && !current) throw new UnauthorizedError();
      if (current?.session.authMethod === "DEMO") assertDemoAllows(method, path);
      if (current) {
        userId = current.user.id;
        const rc = currentRequestContext();
        if (rc) rc.userId = userId;
      }
      if (hit.r.rateLimit) await enforceRateLimit(hit.r.rateLimit, hit.r.public || hit.r.rateLimitByIp ? clientIp(req) : current!.user.id);

      let body: unknown = undefined;
      if (method !== "GET") {
        assertSameOrigin(req);
        const text = await req.text();
        if (text.length > MAX_BODY) {
          status = 413;
          const res = NextResponse.json({ ok: false, error: { code: "PayloadTooLarge", message: "Payload too large" } }, { status: 413 });
          applyTimingHeaders(res.headers, requestId, performance.now() - started);
          return res;
        }
        if (text) {
          try {
            body = JSON.parse(text);
          } catch {
            throw new ValidationError("Request body must be valid JSON");
          }
          assertJsonBounds(body);
        }
      }
      const query = Object.fromEntries(req.nextUrl.searchParams.entries());
      if (current) await assertNamedOutletsInOrg(current.ctx, query, body);
      // Route authorization gate (Stage A4): after authentication and outlet ownership, before step-up and the handler,
      // so a caller without the permission is told 403, never asked for a password. Services still assert their own.
      if (current && !hit.r.public) {
        const outletId = requestOutlet(hit.params!, query, body);
        const gate = routeGate(hit.r, current.ctx, outletId);
        const mode = routeAuthzMode();
        routeGateProbe?.({ method, route: hit.r.path, declared: gate.declared, outletId, allowed: gate.allowed, mode });
        if (!gate.allowed) {
          if (mode === "enforce") {
            const denied = new ForbiddenError(gate.reason ?? `Missing permission ${gate.missing}${outletId ? ` for outlet ${outletId}` : ""}`);
            (denied as ForbiddenError & { details?: unknown }).details = { layer: "route" };
            throw denied;
          }
          // Report-only: record the would-be refusal (route pattern and declaration only; no body, query values or tokens).
          inc("restora_route_authz_would_deny_total", { declared: gate.declared });
          log.warn("route authorization would deny", { event: "route_authz_would_deny", method, route: `${opts.resource ?? ""} ${hit.r.path}`.trim(), declared: gate.declared, outletNamed: Boolean(outletId), userId: current.user.id });
        }
      }
      // Desktop only: an action on a mirrored cloud order is routed to the cloud (or refused) instead of changing the local cache.
      // The guard (and the Cloud Sync client behind it) is loaded on demand, so the hosted edition and reads never pull it in.
      const mirrored = current && process.env.AHAROS_DESKTOP === "1" && method !== "GET" ? await (await import("@/server/sync/mirrorGuard")).guardMirroredRequest(prisma, { ctx: current.ctx, method, segs, body, resource: opts.resource, pathname: req.nextUrl.pathname, idempotencyKey: req.headers.get("idempotency-key") ?? undefined }) : null;
      // Step-up gate last, immediately before the handler: a request rejected for
      // origin/size/JSON/tenant never records a REAUTH_USED for an action that did not run.
      if (!mirrored && hit.r.reauth) {
        if (current?.deviceId) throw new ForbiddenError("This action cannot be done from a linked desktop");
        await requireFreshAuth(prisma, { session: current!.session, organizationId: current!.user.organizationId }, hit.r.reauth, { method, path, ip: clientIp(req), userAgent: req.headers.get("user-agent") ?? undefined });
      }
      const emptyCtx: AccessContext = { userId: "", organizationId: "", outletIds: [], roles: [], outletRoles: {}, orgRoles: [], isOrgWide: false, isSuperAdmin: false };
      const emptyUser: CurrentUser = { id: "", name: "", email: "", organizationId: "", isSuperAdmin: false };
      const result = mirrored ? mirrored.value : await hit.r.handler({ ctx: current?.ctx ?? emptyCtx, user: current?.user ?? emptyUser, params: hit.params!, query, body: body ?? {}, req, deviceId: current?.deviceId });
      const durationMs = performance.now() - started;
      if (result instanceof Response) {
        status = result.status;
        applyTimingHeaders(result.headers, requestId, durationMs);
        logSlowRequest({ requestId, method, path, status, durationMs, userId });
        return result;
      }
      status = 200;
      if (current && !background) recordUsage(current.ctx.organizationId, featureKey(method, path, hit.r.path), new Date(), () => prisma);
      const res = ok(result);
      applyTimingHeaders(res.headers, requestId, durationMs);
      logSlowRequest({ requestId, method, path, status, durationMs, userId });
      return res;
    } catch (e) {
      const res = fail(e);
      status = res.status;
      const durationMs = performance.now() - started;
      applyTimingHeaders(res.headers, requestId, durationMs);
      logSlowRequest({ requestId, method, path, status, durationMs, userId });
      return res;
    } finally {
      release();
      inc("restora_http_requests_total", { class: `${Math.floor(status / 100)}xx` });
      if (status >= 500) {
        inc("restora_http_5xx_total");
        recordServerError();
      }
    }
  };
  return { GET: dispatch("GET"), POST: dispatch("POST"), PATCH: dispatch("PATCH"), DELETE: dispatch("DELETE") };
}
