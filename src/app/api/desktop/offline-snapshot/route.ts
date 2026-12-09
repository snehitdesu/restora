/**
 * rc.10 offline billing: a cloud-mode counter downloads what it needs to bill offline for its outlet
 * (services/offlineSnapshot.ts). `Authorization: Bearer <print-station token>`; only with PRINT_STATIONS_ENABLED=1.
 */
import { prisma } from "@/server/db/client";
import { printStationsEnabled } from "@/server/services/printStations";
import { authenticateCounter } from "@/server/services/offlineOrders";
import { buildOfflineSnapshot } from "@/server/services/offlineSnapshot";
import { clientIp, enforceRateLimit, RATE_POLICIES, RateLimitError } from "@/server/api/rateLimit";
import { fail, ok } from "@/server/api/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET(req: Request): Promise<Response> {
  if (!printStationsEnabled()) return Response.json({ ok: false, error: { code: "NotFoundError", message: "Unknown endpoint" } }, { status: 404, headers });
  const tooMany = (e: RateLimitError) => Response.json({ ok: false, error: { code: "RateLimited", message: "Too many requests" } }, { status: 429, headers: { ...headers, "Retry-After": String(e.retryAfterSeconds) } });
  try {
    await enforceRateLimit(RATE_POLICIES.printAgentIp, clientIp(req));
  } catch (e) {
    if (e instanceof RateLimitError) return tooMany(e);
    throw e;
  }
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization")?.trim() ?? "");
  const counter = m ? await authenticateCounter(m[1]) : null;
  if (!counter) return Response.json({ ok: false, error: { code: "UnauthorizedError", message: "Authentication required" } }, { status: 401, headers });
  try {
    await enforceRateLimit(RATE_POLICIES.printStation, counter.stationId);
  } catch (e) {
    if (e instanceof RateLimitError) return tooMany(e);
    throw e;
  }
  try {
    const r = ok(await buildOfflineSnapshot(counter, prisma));
    r.headers.set("Cache-Control", "no-store");
    return r;
  } catch (e) {
    return fail(e);
  }
}
