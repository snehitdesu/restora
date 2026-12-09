/**
 * rc.10 offline billing: a cloud-mode counter sends the bills it made while the internet was down, one per request,
 * oldest first (services/offlineOrders.ts has the rules). Authentication: `Authorization: Bearer <print-station token>`,
 * accepted only when the server runs with PRINT_STATIONS_ENABLED=1 (cloud-hosted restaurants); otherwise 404.
 *
 *   POST <one OfflineOrderInput>  →  { ok: true, data: { outcome: "APPLIED" | "ALREADY", orderId, invoiceNumber, reviewItems } }
 *   409 CONFLICT: the bill cannot be taken as sent (invoice number out of order, counter revoked before the bill, ...):
 *       the counter keeps it and shows it; resending the same bill gives the same answer.
 *   422: the bill is malformed or does not add up.
 */
import { prisma } from "@/server/db/client";
import { printStationsEnabled } from "@/server/services/printStations";
import { authenticateCounter, receiveOfflineOrder } from "@/server/services/offlineOrders";
import { assertJsonBounds } from "@/server/api/jsonBounds";
import { clientIp, enforceRateLimit, RATE_POLICIES, RateLimitError } from "@/server/api/rateLimit";
import { fail, ok } from "@/server/api/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
/** One bill: up to 300 lines with modifiers. */
const MAX_BODY = 256_000;

function bearer(header: string | null): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
  return m ? m[1] : null;
}

export async function POST(req: Request): Promise<Response> {
  if (!printStationsEnabled()) return Response.json({ ok: false, error: { code: "NotFoundError", message: "Unknown endpoint" } }, { status: 404, headers });
  const tooMany = (e: RateLimitError) => Response.json({ ok: false, error: { code: "RateLimited", message: "Too many requests" } }, { status: 429, headers: { ...headers, "Retry-After": String(e.retryAfterSeconds) } });
  try {
    await enforceRateLimit(RATE_POLICIES.printAgentIp, clientIp(req));
  } catch (e) {
    if (e instanceof RateLimitError) return tooMany(e);
    throw e;
  }
  const token = bearer(req.headers.get("authorization"));
  const counter = token ? await authenticateCounter(token) : null;
  if (!counter) return Response.json({ ok: false, error: { code: "UnauthorizedError", message: "Authentication required" } }, { status: 401, headers });
  try {
    await enforceRateLimit(RATE_POLICIES.printStation, counter.stationId);
  } catch (e) {
    if (e instanceof RateLimitError) return tooMany(e);
    throw e;
  }
  const text = await req.text();
  if (text.length > MAX_BODY) return Response.json({ ok: false, error: { code: "PayloadTooLarge", message: "Payload too large" } }, { status: 413, headers });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
    assertJsonBounds(raw);
  } catch {
    return Response.json({ ok: false, error: { code: "ValidationError", message: "Invalid request" } }, { status: 400, headers });
  }
  try {
    const r = ok(await receiveOfflineOrder(counter, raw, prisma));
    r.headers.set("Cache-Control", "no-store");
    return r;
  } catch (e) {
    return fail(e);
  }
}
