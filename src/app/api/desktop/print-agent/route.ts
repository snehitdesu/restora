/**
 * RESTORA Desktop's print agent (desktop/main/printAgent.ts) — the only caller. The Electron main process prints the
 * Windows-printer jobs this server queued (services/printing.ts) and reports each outcome here.
 *
 * Authentication: `Authorization: Bearer <token>`, where the token is either
 *  - the random value the desktop app generated at launch and passed to this server process only
 *    (AHAROS_PRINT_AGENT_TOKEN): the local restaurant. The app window never has it; or
 *  - a print-station token (services/printStations.ts), accepted ONLY when the server runs with
 *    PRINT_STATIONS_ENABLED=1 (cloud-hosted restaurants). A station sees and reports only its own outlet's jobs.
 * Without either the endpoint does not exist (404).
 *
 *   { action: "recover" }  the agent started: jobs a previous run had taken are failed as "outcome unknown"
 *   { action: "claim" }    → { jobs: [{ id, kind, printerName, html }] } (each job handed out once)
 *   { action: "result", jobId, ok, ... }  what Windows said (SPOOLED, never PRINTED) or why nothing was sent
 */
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { claimWindowsJobs, failInterruptedWindowsJobs, finishWindowsJob, windowsResultSchema } from "@/server/services/printing";
import { prisma } from "@/server/db/client";
import { authenticatePrintStation, printStationsEnabled, touchPrintStation } from "@/server/services/printStations";
import { log } from "@/server/observability/log";
import { assertJsonBounds } from "@/server/api/jsonBounds";
import { clientIp, enforceRateLimit, RATE_POLICIES, RateLimitError } from "@/server/api/rateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
/** A request is at most a job id, a flag and a 300-character error (windowsResultSchema). */
const MAX_BODY = 16_000;
const notFound = () => Response.json({ ok: false, error: { code: "NotFoundError", message: "Unknown endpoint" } }, { status: 404, headers });

/** The per-launch agent token, when this server runs inside RESTORA Desktop (null otherwise). */
function agentToken(): string | null {
  const t = process.env.AHAROS_PRINT_AGENT_TOKEN;
  return process.env.AHAROS_DESKTOP === "1" && typeof t === "string" && t.length >= 32 ? t : null;
}

function sameSecret(presented: string, expected: string): boolean {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function bearer(header: string | null): string | null {
  const m = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
  return m ? m[1] : null;
}

type Caller = { kind: "desktop" } | { kind: "station"; stationId: string; outletId: string };

/** Who is calling: the local desktop, a print station, or nobody (null). Station tokens need the feature flag. */
async function authorize(header: string | null): Promise<Caller | null> {
  const presented = bearer(header);
  if (!presented) return null;
  const desktop = agentToken();
  if (desktop && sameSecret(presented, desktop)) return { kind: "desktop" };
  if (!printStationsEnabled()) return null;
  const station = await authenticatePrintStation(presented);
  return station ? { kind: "station", stationId: station.stationId, outletId: station.outletId } : null;
}

const bodySchema = z.union([
  z.object({ action: z.enum(["recover", "claim"]) }).strict(),
  z.object({ action: z.literal("result"), result: windowsResultSchema }).strict(),
]);

export async function POST(req: Request): Promise<Response> {
  // Without the desktop token and without the station feature the endpoint does not exist.
  if (!agentToken() && !printStationsEnabled()) return notFound();
  const tooMany = (e: RateLimitError) => Response.json({ ok: false, error: { code: "RateLimited", message: "Too many requests" } }, { status: 429, headers: { ...headers, "Retry-After": String(e.retryAfterSeconds) } });
  // Stations only (the local desktop's own token is never limited): per IP before the token is checked.
  const presented = bearer(req.headers.get("authorization"));
  const desktop = agentToken();
  const isDesktopCaller = Boolean(presented && desktop && sameSecret(presented, desktop));
  if (!isDesktopCaller && printStationsEnabled()) {
    try {
      await enforceRateLimit(RATE_POLICIES.printAgentIp, clientIp(req));
    } catch (e) {
      if (e instanceof RateLimitError) return tooMany(e);
      throw e;
    }
  }
  const caller = await authorize(req.headers.get("authorization"));
  if (!caller) {
    return Response.json({ ok: false, error: { code: "UnauthorizedError", message: "Authentication required" } }, { status: 401, headers });
  }
  const scope = caller.kind === "station" ? { outletId: caller.outletId } : undefined;
  if (caller.kind === "station") {
    try {
      await enforceRateLimit(RATE_POLICIES.printStation, caller.stationId);
    } catch (e) {
      if (e instanceof RateLimitError) return tooMany(e);
      throw e;
    }
  }
  const invalid = () => Response.json({ ok: false, error: { code: "ValidationError", message: "Invalid request" } }, { status: 400, headers });
  // Same order as the routed API (router.ts): size cap, JSON, shape bounds, then Zod (GHSA-mrhx-c7xc-m3w5 mitigation).
  const text = await req.text();
  if (text.length > MAX_BODY) return Response.json({ ok: false, error: { code: "PayloadTooLarge", message: "Payload too large" } }, { status: 413, headers });
  let raw: unknown;
  try {
    raw = JSON.parse(text);
    assertJsonBounds(raw);
  } catch {
    return invalid();
  }
  const parsed = bodySchema.safeParse(raw);
  if (!parsed.success) return invalid();
  const body = parsed.data;
  try {
    if (!("result" in body)) {
      if (body.action === "recover") {
        if (caller.kind === "station") return notFound();
        return Response.json({ ok: true, data: { interrupted: await failInterruptedWindowsJobs() } }, { headers });
      }
      if (caller.kind === "station") await touchPrintStation(caller.stationId);
      return Response.json({ ok: true, data: { jobs: await claimWindowsJobs(prisma, new Date(), 5, scope) } }, { headers });
    }
    const { jobId, ...result } = body.result;
    return Response.json({ ok: true, data: await finishWindowsJob(prisma, jobId, result, new Date(), scope) }, { headers });
  } catch (e) {
    log.error("print agent request failed", { event: "print_agent_failed", action: body.action, error: e });
    return Response.json({ ok: false, error: { code: "Busy", message: "Print queue unavailable" } }, { status: 503, headers });
  }
}
