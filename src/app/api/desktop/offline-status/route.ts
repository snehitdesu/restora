/**
 * rc.10 offline billing: a cloud-mode counter reports how many offline bills it still holds and since when it was
 * offline (services/offlineOrders.ts reportCounterStatus). The day close reads it (services/moneyDesk.ts).
 * `Authorization: Bearer <print-station token>`; only with PRINT_STATIONS_ENABLED=1, otherwise 404.
 */
import { prisma } from "@/server/db/client";
import { printStationsEnabled } from "@/server/services/printStations";
import { authenticateCounter, reportCounterStatus } from "@/server/services/offlineOrders";
import { assertJsonBounds } from "@/server/api/jsonBounds";
import { clientIp, enforceRateLimit, RATE_POLICIES, RateLimitError } from "@/server/api/rateLimit";
import { fail, ok } from "@/server/api/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function POST(req: Request): Promise<Response> {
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
  const text = await req.text();
  if (text.length > 2_000) return Response.json({ ok: false, error: { code: "PayloadTooLarge", message: "Payload too large" } }, { status: 413, headers });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
    assertJsonBounds(raw);
  } catch {
    return Response.json({ ok: false, error: { code: "ValidationError", message: "Invalid request" } }, { status: 400, headers });
  }
  try {
    const r = ok(await reportCounterStatus(counter, raw, prisma));
    r.headers.set("Cache-Control", "no-store");
    return r;
  } catch (e) {
    return fail(e);
  }
}
