/**
 * rc.10 offline billing: the counter's own engine, driven by the desktop main process only (services/offlineEngine.ts).
 * Exists only when this server runs as a cloud-mode counter's offline engine (AHAROS_OFFLINE_COUNTER=1, inside RESTORA
 * Desktop); otherwise 404. `Authorization: Bearer <per-launch desktop token>` (AHAROS_PRINT_AGENT_TOKEN), which the
 * app window never has.
 *
 *   { action: "import", snapshot }      → { rows, invoiceLastNumber }
 *   { action: "session", userId }       → { token, expiresAt }   (the main process sets it as the window's cookie)
 *   { action: "outbox" }                → { items, halted, pending }
 *   { action: "result", opId, outcome, cloudOrderId?, error? }
 *   { action: "dismiss", opId }         the Owner recorded that invoice number as cancelled in the cloud
 *   { action: "pending" }               → { pending }
 */
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { prisma } from "@/server/db/client";
import { buildOutbox, dismissOutboxItem, importSnapshot, isOfflineCounter, nextOutbox, openOfflineSession, outboxPending, recordOutboxResult } from "@/server/services/offlineEngine";
import type { OfflineSnapshot } from "@/server/services/offlineSnapshot";
import { fail, ok } from "@/server/api/respond";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };
/** A snapshot of a large menu. */
const MAX_BODY = 20_000_000;

function desktopToken(): string | null {
  const t = process.env.AHAROS_PRINT_AGENT_TOKEN;
  return process.env.AHAROS_DESKTOP === "1" && typeof t === "string" && t.length >= 32 ? t : null;
}

function authorized(header: string | null): boolean {
  const expected = desktopToken();
  const m = /^Bearer\s+(\S+)$/i.exec(header?.trim() ?? "");
  if (!expected || !m) return false;
  const a = Buffer.from(m[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const bodySchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("import"), snapshot: z.record(z.string(), z.unknown()) }).strict(),
  z.object({ action: z.literal("session"), userId: z.string().min(1).max(64) }).strict(),
  z.object({ action: z.literal("outbox") }).strict(),
  z.object({ action: z.literal("result"), opId: z.string().uuid(), outcome: z.enum(["APPLIED", "ALREADY", "CONFLICT", "RETRY"]), cloudOrderId: z.string().max(64).optional(), error: z.string().max(1000).optional() }).strict(),
  z.object({ action: z.literal("dismiss"), opId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("pending") }).strict(),
]);

export async function POST(req: Request): Promise<Response> {
  if (!isOfflineCounter() || !desktopToken()) return Response.json({ ok: false, error: { code: "NotFoundError", message: "Unknown endpoint" } }, { status: 404, headers });
  if (!authorized(req.headers.get("authorization"))) return Response.json({ ok: false, error: { code: "UnauthorizedError", message: "Authentication required" } }, { status: 401, headers });
  const text = await req.text();
  if (text.length > MAX_BODY) return Response.json({ ok: false, error: { code: "PayloadTooLarge", message: "Payload too large" } }, { status: 413, headers });
  let body: z.infer<typeof bodySchema>;
  try {
    body = bodySchema.parse(JSON.parse(text));
  } catch {
    return Response.json({ ok: false, error: { code: "ValidationError", message: "Invalid request" } }, { status: 400, headers });
  }
  try {
    // The counter's engine database holds exactly one restaurant (its own snapshot); every query below is scoped to it.
    const organizationId = (await prisma.organization.findFirst({ select: { id: true }, orderBy: { createdAt: "asc" } }))?.id ?? null;
    if (!organizationId && body.action !== "import") return Response.json({ ok: false, error: { code: "ConflictError", message: "No snapshot has been imported yet" } }, { status: 409, headers });
    switch (body.action) {
      case "import":
        return ok(await importSnapshot(body.snapshot as unknown as OfflineSnapshot, prisma));
      case "session": {
        const s = await openOfflineSession(organizationId!, body.userId, prisma);
        return ok({ token: s.token, expiresAt: s.expiresAt.toISOString() });
      }
      case "outbox":
        await buildOutbox(organizationId!, prisma);
        return ok(await nextOutbox(organizationId!, prisma));
      case "result":
        return ok(await recordOutboxResult(organizationId!, body.opId, { outcome: body.outcome, cloudOrderId: body.cloudOrderId, error: body.error }, prisma));
      case "dismiss":
        return ok(await dismissOutboxItem(organizationId!, body.opId, prisma));
      case "pending":
        return ok({ pending: await outboxPending(organizationId!, prisma) });
    }
  } catch (e) {
    return fail(e);
  }
}
