/**
 * RESTORA Desktop's print agent (desktop/main/printAgent.ts) — the only caller. The Electron main process prints the
 * Windows-printer jobs this server queued (services/printing.ts) and reports each outcome here.
 *
 * Authentication: `Authorization: Bearer <token>`, where the token is the random value the desktop app generated at
 * launch and passed to this server process only (AHAROS_PRINT_AGENT_TOKEN). The app window never has it. Without
 * RESTORA Desktop or the token the endpoint does not exist (404).
 *
 *   { action: "recover" }  the agent started: jobs a previous run had taken are failed as "outcome unknown"
 *   { action: "claim" }    → { jobs: [{ id, kind, printerName, html }] } (each job handed out once)
 *   { action: "result", jobId, ok, ... }  what Windows said (SPOOLED, never PRINTED) or why nothing was sent
 */
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { claimWindowsJobs, failInterruptedWindowsJobs, finishWindowsJob, windowsResultSchema } from "@/server/services/printing";
import { prisma } from "@/server/db/client";
import { log } from "@/server/observability/log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
const notFound = () => Response.json({ ok: false, error: { code: "NotFoundError", message: "Unknown endpoint" } }, { status: 404, headers });

/** The per-launch agent token, when this server runs inside RESTORA Desktop (null otherwise: endpoint disabled). */
function agentToken(): string | null {
  const t = process.env.AHAROS_PRINT_AGENT_TOKEN;
  return process.env.AHAROS_DESKTOP === "1" && typeof t === "string" && t.length >= 32 ? t : null;
}

function agentAuthorized(header: string | null, token: string): boolean {
  const m = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
  if (!m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

const bodySchema = z.union([
  z.object({ action: z.enum(["recover", "claim"]) }).strict(),
  z.object({ action: z.literal("result"), result: windowsResultSchema }).strict(),
]);

export async function POST(req: Request): Promise<Response> {
  const token = agentToken();
  if (!token) return notFound();
  if (!agentAuthorized(req.headers.get("authorization"), token)) {
    return Response.json({ ok: false, error: { code: "UnauthorizedError", message: "Authentication required" } }, { status: 401, headers });
  }
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return Response.json({ ok: false, error: { code: "ValidationError", message: "Invalid request" } }, { status: 400, headers });
  const body = parsed.data;
  try {
    if (!("result" in body)) {
      if (body.action === "recover") return Response.json({ ok: true, data: { interrupted: await failInterruptedWindowsJobs() } }, { headers });
      return Response.json({ ok: true, data: { jobs: await claimWindowsJobs() } }, { headers });
    }
    const { jobId, ...result } = body.result;
    return Response.json({ ok: true, data: await finishWindowsJob(prisma, jobId, result) }, { headers });
  } catch (e) {
    log.error("print agent request failed", { event: "print_agent_failed", action: body.action, error: e });
    return Response.json({ ok: false, error: { code: "Busy", message: "Print queue unavailable" } }, { status: 503, headers });
  }
}
